import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { checkLanyard, checkZentro, fromLanyard, lanyardSong, readSong, zentroSong } from "../src/song.mjs";

const spotify = { track_id: "x1", song: "Made Up Song", artist: "Nobody; Someone", album: "Tests", album_art_url: "https://i.scdn.co/image/abc", timestamps: { start: 1000, end: 9000 } };
const song = { id: "x1", title: "Made Up Song", artist: "Nobody; Someone", album: "Tests", art: "https://i.scdn.co/image/abc", start: 1000, end: 9000 };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function sockets() {
  const made = [];
  return { made, Socket: class {
    sent = []; closed = false;
    constructor() { made.push(this); }
    send(m) { this.sent.push(JSON.parse(m)); }
    close() { this.closed = true; }
    get(m) { this.onmessage({ data: JSON.stringify(m) }); }
  } };
}

test("reads the song from Lanyard's answer", () => {
  assert.deepEqual(fromLanyard({ spotify }), song);
  assert.equal(fromLanyard({ spotify: null }), null);
  assert.equal(fromLanyard({ spotify: { ...spotify, timestamps: null } }), null);
});

test("follows play and pause, and keeps the connection alive", async () => {
  const s = sockets(), l = lanyardSong("42", { Socket: s.Socket, log: () => {} }), [ws] = s.made;
  ws.get({ op: 1, d: { heartbeat_interval: 10 } });
  assert.deepEqual(ws.sent[0], { op: 2, d: { subscribe_to_id: "42" } });
  ws.get({ op: 0, t: "INIT_STATE", d: { discord_user: { id: "42" }, spotify } });
  assert.deepEqual(l.now(), song);
  await wait(30);
  assert.deepEqual(ws.sent[1], { op: 3 });
  ws.get({ op: 0, t: "PRESENCE_UPDATE", d: { discord_user: { id: "42" }, spotify: null } });
  assert.equal(l.now(), null);
  l.stop();
  assert.ok(ws.closed);
});

test("connects again after a drop, once, and not after stopping", async () => {
  const s = sockets(), l = lanyardSong("42", { Socket: s.Socket, retryMs: 5, log: () => {} });
  s.made[0].onerror(); s.made[0].onclose();
  await wait(30);
  assert.equal(s.made.length, 2);
  l.stop(); s.made[1].onclose();
  await wait(40);
  assert.equal(s.made.length, 2);
});

test("says to join Lanyard once, and keeps looking", async () => {
  const s = sockets(), said = [], l = lanyardSong("42", { Socket: s.Socket, retryMs: 1, log: (m) => said.push(m) });
  for (let i = 0; i < 2; i++) {
    s.made[i].get({ op: 1, d: { heartbeat_interval: 10_000 } });
    s.made[i].get({ op: 0, t: "INIT_STATE", d: {} });
    await wait(40);
  }
  assert.equal(s.made.length, 3);
  assert.equal(said.length, 1);
  assert.match(said[0], /discord\.gg\/lanyard/);
  l.stop();
});

test("the status command explains what Lanyard sees", async () => {
  const check = (status, body) => checkLanyard("42", { fetch: async () => ({ status, ok: status < 300, json: async () => body }) });
  assert.match(await check(404, { error: { code: "user_not_monitored" } }), /Join/);
  assert.match(await check(502, {}), /502/);
  assert.equal(await check(200, { success: true, data: { spotify } }), "Made Up Song by Nobody; Someone");
  assert.match(await check(200, { success: true, data: { spotify: null } }), /nothing playing/);
});

test("reads a song file from your own bot, and ignores a broken one", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lyrics-")), file = path.join(dir, "s.json");
  assert.equal(readSong(file), null);
  for (const bad of ["null", "{oops", '{"title":"x"}']) { fs.writeFileSync(file, bad); assert.equal(readSong(file), null); }
  fs.writeFileSync(file, JSON.stringify(song));
  assert.deepEqual(readSong(file), song);
  fs.rmSync(dir, { recursive: true });
});

test("the Zentro bot: follows songs, comes back after a drop, and explains a bad key", async (t) => {
  const key = `zl_${"a".repeat(43)}`, open = [];
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${key}`) return res.writeHead(401).end("{}");
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`: ping\n\ndata: ${JSON.stringify(song).slice(0, 20)}`); // arrives in two parts
    setTimeout(() => res.write(`${JSON.stringify(song).slice(20)}\n\n`), 10);
    open.push(res);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}`, said = [];
  const until = async (f) => { for (let i = 0; i < 200 && !f(); i++) await wait(10); assert.ok(f()); };

  const z = zentroSong(key, { url, retryMs: 5, quietMs: 300, log: () => {} });
  await until(() => z.now());
  assert.deepEqual(z.now(), song);
  open[0].write("data: null\n\n");
  await until(() => !z.now());
  open[0].end();
  await until(() => open.length === 2 && z.now());
  await until(() => open.length === 3); // went quiet, so it connected again
  z.stop();
  await wait(50);
  const n = open.length;
  await wait(400);
  assert.equal(open.length, n);

  assert.equal(await checkZentro(key, { url }), "Made Up Song by Nobody; Someone");
  await assert.rejects(checkZentro("zl_wrong", { url }), /new one/);
  const bad = zentroSong("zl_wrong", { url, retryMs: 0, log: (m) => said.push(m) });
  await until(() => said.length);
  await wait(30);
  bad.stop();
  assert.equal(said.length, 1);
});
