import test from "node:test";
import assert from "node:assert/strict";
import { createUpdater } from "../src/updater.mjs";
import { DiscordError } from "../src/discord.mjs";

const MIN = 60_000, T0 = 1_800_000_000_000;
const SONG = { title: "Song", artist: "Someone", start: T0, end: T0 + 600 * MIN };
const LINES = [{ at: 0, text: "one" }, { at: 500 * MIN, text: "two" }];
const err = (status, body, retry) => new DiscordError("x", status, body, retry);

function setup({ auth = { appId: "1", accessToken: "a1", refreshToken: "r1", expiresAt: T0 + 7 * 24 * 60 * MIN }, session } = {}) {
  const files = { auth, card: session }, calls = [], fail = [];
  const store = {
    load: (n) => (files[n] ? structuredClone(files[n]) : null),
    save: (n, v) => { files[n] = structuredClone(v); },
    remove: (n) => { delete files[n]; },
  };
  const step = (name, reply) => async (...args) => {
    calls.push([name, ...args]);
    if (fail[0]?.[0] === name) throw fail.shift()[1];
    return reply(...args);
  };
  let n = 1;
  const discord = {
    show: step("show", (_t, _c, s) => s || `s${n++}`),
    hide: step("hide", () => null),
    refresh: step("refresh", () => ({ accessToken: "a2", refreshToken: "r2", expiresAt: T0 + 14 * 24 * 60 * MIN })),
  };
  const now = { activity: { i: 0, line: "one", next: "two", lines: LINES, song: SONG } };
  const updater = createUpdater({ discord, store, activity: () => now.activity, log: () => {} });
  return { files, calls, fail, now, updater, names: () => calls.map((c) => c[0]) };
}

test("shows once, then takes the card down when the music stops", async () => {
  const s = setup();
  await s.updater.tick(T0);
  await s.updater.tick(T0 + 5_000);
  assert.deepEqual(s.names(), ["show"]);
  assert.equal(s.calls[0][2].timestamps.start, T0);
  s.now.activity = null;
  await s.updater.tick(T0 + 10_000);
  await s.updater.tick(T0 + 15_000);
  assert.deepEqual(s.names(), ["show", "hide"]);
  assert.equal(s.files.card, undefined);
});

test("a new line reuses the same card, and repeated words aren't sent again", async () => {
  const s = setup();
  await s.updater.tick(T0);
  s.now.activity = { i: 1, line: "two", next: "", lines: LINES, song: SONG };
  await s.updater.tick(T0 + 1_000);
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[1][3], "s1");
  s.now.activity = { ...s.now.activity, i: 2, lines: [...LINES, { at: 501 * MIN, text: "two" }] };
  await s.updater.tick(T0 + 2_000);
  assert.equal(s.calls.length, 2);
  assert.equal(s.files.card.shown.i, 1);
});

test("an unchanged card is resent before Discord drops it", async () => {
  const s = setup();
  s.now.activity = { i: 1, line: "two", next: "", lines: LINES, song: SONG };
  await s.updater.tick(T0);
  await s.updater.tick(T0 + 9 * MIN);
  assert.equal(s.calls.length, 1);
  await s.updater.tick(T0 + 10 * MIN);
  assert.equal(s.calls.length, 2);
});

test("renews the sign-in early and saves the new one", async () => {
  const s = setup({ auth: { appId: "1", accessToken: "a1", refreshToken: "r1", expiresAt: T0 + MIN } });
  await s.updater.tick(T0);
  assert.deepEqual(s.names(), ["refresh", "show"]);
  assert.equal(s.calls[1][1], "a2");
  assert.equal(s.files.auth.refreshToken, "r2");
  assert.equal(s.files.auth.appId, "1");
});

test("a rejected sign-in is renewed once and retried", async () => {
  const s = setup();
  s.fail.push(["show", err(401)]);
  await s.updater.tick(T0);
  assert.deepEqual(s.names(), ["show", "refresh", "show"]);
});

test("stops asking after Discord ends the sign-in, until linked again", async () => {
  const s = setup();
  s.fail.push(["show", err(401)], ["refresh", err(400, { error: "invalid_grant" })]);
  await s.updater.tick(T0);
  await s.updater.tick(T0 + 60 * MIN);
  assert.equal(s.calls.length, 2);
  s.files.auth = { ...s.files.auth, refreshToken: "new" };
  await s.updater.tick(T0 + 61 * MIN);
  assert.equal(s.names().at(-1), "show");
});

test("starts a new card when the old one expired", async () => {
  const s = setup({ session: { token: "old", sentAt: 0, card: "" } });
  s.fail.push(["show", err(400)]);
  await s.updater.tick(T0 + MIN);
  assert.deepEqual(s.calls.map((c) => c[3]), ["old", undefined]);
  assert.equal(s.files.card.token, "s1");
});

test("waits as long as Discord asks", async () => {
  const s = setup();
  s.fail.push(["show", err(429, {}, 30_000)]);
  await s.updater.tick(T0);
  await s.updater.tick(T0 + 29_000);
  assert.equal(s.calls.length, 1);
  await s.updater.tick(T0 + 30_000);
  assert.equal(s.calls.length, 2);
});

test("unlinking during a renewal is not undone", async () => {
  const s = setup({ auth: { appId: "1", accessToken: "a1", refreshToken: "r1", expiresAt: T0 } });
  const p = s.updater.tick(T0);
  delete s.files.auth;
  await p;
  assert.equal(s.files.auth, undefined);
  assert.deepEqual(s.names(), ["refresh"]);
});

test("stopping takes the card down", async () => {
  const s = setup();
  await s.updater.tick(T0);
  await s.updater.stop(T0 + 1_000);
  assert.deepEqual(s.names(), ["show", "hide"]);
});
