import test from "node:test";
import assert from "node:assert/strict";
import { buildCard, createLyrics, lineAt, lyricsFinder, parseLrc } from "../src/lyrics.mjs";
import { createUpdater } from "../src/updater.mjs";

const T0 = 1_800_000_000_000;
const song = { id: "x1", title: "Made Up Song", artist: "Nobody; Someone", album: "Tests", art: "https://i.scdn.co/image/abc", start: T0, end: T0 + 180_000 };
const LRC = "[ar:Nobody]\n[00:05.00]one apple\n[00:08.5] two pears \n[00:11.00]\n[00:20.250]three plums";
const settle = () => new Promise((r) => setImmediate(r));

test("reads timed lyrics", () => {
  assert.deepEqual(parseLrc(LRC), [
    { at: 5000, text: "one apple" }, { at: 8500, text: "two pears" }, { at: 11000, text: "" }, { at: 20250, text: "three plums" },
  ]);
  assert.deepEqual(parseLrc("[00:09.00][00:01.00]again"), [{ at: 1000, text: "again" }, { at: 9000, text: "again" }]);
  assert.deepEqual(parseLrc("[offset:500]\n[00:01.00]<00:01.00>by <00:01.50>word"), [{ at: 500, text: "by word" }]);
  assert.deepEqual(parseLrc("no times here"), []);
});

test("finds the line being sung and the next one", () => {
  const lines = parseLrc(LRC);
  assert.deepEqual(lineAt([{ at: 0, text: "" }, ...lines], 0), { i: 0, line: "", next: "one apple" });
  assert.deepEqual(lineAt(lines, 8_499), { i: 0, line: "one apple", next: "two pears" });
  assert.deepEqual(lineAt(lines, 9_000), { i: 1, line: "two pears", next: "three plums" });
  assert.deepEqual(lineAt(lines, 12_000), { i: 2, line: "", next: "three plums" });
  assert.deepEqual(lineAt(lines, 99_000), { i: 3, line: "three plums", next: "" });
});

test("the card fits Discord's limits", () => {
  const c = buildCard({ line: "I", next: "😀".repeat(100), song }, { appId: "1" });
  assert.equal(c.type, 2);
  assert.equal(c.details, "I…");
  assert.ok(c.state.length <= 128 && c.state.isWellFormed());
  assert.deepEqual(c.timestamps, { start: song.start, end: song.end });
  const quiet = buildCard({ line: "", next: "", song }, { appId: "1" });
  assert.equal(quiet.details, "♪ ♪ ♪");
  assert.ok(!("state" in quiet));
});

test("looks for the exact song, then for one of the same length", async () => {
  const asked = [];
  const reply = (status, body) => ({ status, ok: status < 300, json: async () => body });
  const find = lyricsFinder({ fetch: async (url) => {
    asked.push(new URL(url));
    return url.includes("/get?") ? reply(404) : reply(200, [
      { duration: 240, syncedLyrics: "[00:01.00]long version" }, { duration: 181, syncedLyrics: "[00:01.00]right one" }, { duration: 180, syncedLyrics: null },
    ]);
  } });
  const lines = await find({ ...song, title: "Made Up Song (feat. Someone) - Remastered 2011" });
  assert.deepEqual(lines.map((l) => l.text), ["", "right one"]);
  assert.equal(asked[0].searchParams.get("artist_name"), "Nobody");
  assert.equal(asked[0].searchParams.get("duration"), "180");
  assert.equal(asked[1].searchParams.get("track_name"), "Made Up Song");
  await assert.rejects(lyricsFinder({ fetch: async () => reply(503) })(song), /503/);
});

test("follows play, pause, skipping back and songs without lyrics", async () => {
  let playing = song, finds = 0;
  const activity = createLyrics({ song: () => playing, log: () => {}, find: async (s) => { finds++; return s.id === "x1" ? parseLrc(LRC) : null; } });
  assert.equal(activity(T0), null); // still loading
  await settle();
  assert.equal(activity(T0 + 5_000).line, "one apple");
  playing = null;
  assert.equal(activity(T0 + 6_000), null);
  playing = { ...song, start: T0 + 1_000, end: song.end + 1_000 };
  assert.equal(activity(T0 + 6_000).line, "one apple");
  assert.equal(finds, 1); // remembered
  playing = { ...song, id: "x2" };
  assert.equal(activity(T0 + 6_500).line, "one apple"); // stays up while the next song loads
  await settle();
  assert.equal(activity(T0 + 6_750), null);
});

test("a failed lookup is tried again after 30 seconds", async () => {
  let finds = 0;
  const activity = createLyrics({ song: () => song, log: () => {}, find: async () => { if (!finds++) throw new Error("lyrics: 503"); return parseLrc(LRC); } });
  activity(T0); await settle();
  activity(T0 + 29_000); await settle();
  assert.equal(finds, 1);
  activity(T0 + 30_000); await settle();
  assert.equal(activity(T0 + 30_250).line, "three plums");
  assert.equal(activity(song.end + 2_999).line, "three plums"); // the next song may be about to start
  assert.equal(activity(song.end + 3_000), null);
});

function fakeDiscord(files) {
  const shows = [], refreshes = [];
  return {
    shows, refreshes,
    store: { load: (n) => (files[n] ? structuredClone(files[n]) : null), save: (n, v) => { files[n] = structuredClone(v); }, remove: (n) => { delete files[n]; } },
    discord: {
      show: async (_t, card, s) => { shows.push({ card, s }); return s || `s${shows.length}`; },
      hide: async () => null,
      refresh: async (_a, r) => { refreshes.push(r); await settle(); return { accessToken: "a2", refreshToken: "r2", expiresAt: T0 + 9e8 }; },
    },
  };
}

test("quick lines: on time, within Discord's limit, and none missing", async () => {
  const files = { auth: { appId: "1", accessToken: "a", refreshToken: "r", expiresAt: T0 + 9e8 } }, f = fakeDiscord(files);
  const lines = Array.from({ length: 40 }, (_, i) => ({ at: i * 2_600, text: `line ${i}` }));
  const activity = createLyrics({ song: () => song, find: async () => lines, log: () => {} });
  activity(T0); await settle();
  const sent = [], updater = createUpdater({ ...f, activity, log: () => {} });
  for (let now = T0; now < T0 + 100_000; now += 100) {
    const n = f.shows.length;
    await updater.tick(now);
    if (f.shows.length > n) sent.push({ now, late: now + 400 - T0 - Number(f.shows.at(-1).card.details.slice(5)) * 2_600 });
  }
  for (const { now } of sent) assert.ok(sent.filter((x) => x.now >= now && x.now < now + 20_000).length <= 5);
  assert.ok(sent.length >= 24, `only ${sent.length} changes`);
  assert.ok(sent.filter((x) => x.late <= 500).length >= sent.length * 0.7);
  const seen = new Set(f.shows.flatMap(({ card }) => [card.details, card.state]));
  for (let i = 0; i < 38; i++) assert.ok(seen.has(`line ${i}`), `line ${i} was never shown`);
});

test("slow lines are always on time, and skipping in the song shows right away", async () => {
  const files = { auth: { appId: "1", accessToken: "a", refreshToken: "r", expiresAt: T0 + 9e8 } }, f = fakeDiscord(files);
  const lines = Array.from({ length: 30 }, (_, i) => ({ at: i * 5_000, text: `line ${i}` }));
  let playing = song;
  const activity = createLyrics({ song: () => playing, find: async () => lines, log: () => {} });
  activity(T0); await settle();
  const updater = createUpdater({ ...f, activity, log: () => {} });
  for (let now = T0; now < T0 + 42_000; now += 100) {
    await updater.tick(now);
    assert.equal(f.shows.at(-1).card.details, `line ${Math.floor((now + 400 - T0) / 5_000)}`);
  }
  playing = { ...song, start: T0 - 60_000, end: song.end - 60_000 };
  await updater.tick(T0 + 42_000);
  assert.equal(f.shows.at(-1).card.details, "line 20");
  assert.equal(f.shows.at(-1).card.timestamps.start, playing.start);
});
