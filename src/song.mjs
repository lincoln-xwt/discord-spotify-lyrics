// Finds out what you're playing. Discord already knows, because Spotify is connected to your
// profile, but it only tells bots that are in a server with you. So one of these passes it on:
// the Zentro bot (with your key from /lyrics), Lanyard (lanyard.rest), or your own bot
// (NOW_PLAYING_FILE in the README).
import fs from "node:fs";

const RETRY_MS = 5_000, MAX_RETRY_MS = 5 * 60_000;
const SILENT_MS = 70_000; // the Zentro bot says something every 25 seconds
const SERVER = process.env.SONG_SERVER || "https://zentrohub.online/hooks/lyrics";
export const KEY = /^zl_[\w-]{43}$/;
const BAD_KEY = "Your key doesn't work any more. Type /lyrics in the Zentro Discord for a new one, then run: node src/cli.mjs key";
const JOIN = "Lanyard can't see you yet. Join its Discord server: https://discord.gg/lanyard";

export function fromLanyard(presence) {
  const s = presence?.spotify;
  if (!s?.song || !s.artist || !(s.timestamps?.end > s.timestamps?.start)) return null;
  return { id: s.track_id || null, title: s.song, artist: s.artist, album: s.album || "", art: s.album_art_url || null, start: s.timestamps.start, end: s.timestamps.end };
}

export function readSong(file) {
  try {
    return checked(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch { return null; }
}

const checked = (s) => (s?.title && s.artist && s.start > 0 && s.end > s.start ? s : null);

async function askZentro(key, url, fetch, signal) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${key}`, "User-Agent": "discord-spotify-lyrics/1.0" }, signal, redirect: "error" });
  if (res.ok) return res;
  await res.body?.cancel();
  throw Object.assign(new Error(res.status === 401 ? BAD_KEY : `The Zentro bot isn't answering (${res.status})`), { status: res.status });
}

// Each message is a line starting with "data: ". Gives up if it goes quiet.
async function* messages(res, quietMs) {
  const reader = res.body.getReader(), decode = new TextDecoder();
  let text = "", timer;
  try {
    for (;;) {
      const quiet = new Promise((_, no) => { timer = setTimeout(() => no(new Error("The Zentro bot went quiet")), quietMs); });
      const { done, value } = await Promise.race([reader.read(), quiet]).finally(() => clearTimeout(timer));
      if (done) return;
      text += decode.decode(value, { stream: true });
      const lines = text.split("\n");
      text = lines.pop();
      if (text.length > 10_000) throw new Error("The Zentro bot sent something odd");
      for (const line of lines) if (line.startsWith("data: ")) yield checked(JSON.parse(line.slice(6)));
    }
  } finally { reader.cancel().catch(() => {}); }
}

// Keeps a connection open to the Zentro bot, which sends the song whenever it changes.
export function zentroSong(key, { url = SERVER, fetch = globalThis.fetch, retryMs = RETRY_MS, quietMs = SILENT_MS, log = console.log } = {}) {
  let song = null, stopped = false, wake = () => {}, said = "";
  const abort = new AbortController();
  (async () => {
    for (let failures = 0; !stopped;) {
      try {
        const res = await askZentro(key, url, fetch, abort.signal);
        for await (const s of messages(res, quietMs)) { song = s; failures = 0; said = ""; }
      } catch (e) {
        if (stopped) return;
        if (e.status === 401) { song = null; failures = 10; }
        if (e.message !== said) log(said = e.message);
      }
      // Spread out, so everyone doesn't come back at once after the bot restarts.
      const wait = Math.min(MAX_RETRY_MS, retryMs * 2 ** failures++) * (0.5 + Math.random() / 2);
      if (!stopped) await new Promise((r) => { const t = setTimeout(r, wait); wake = () => { clearTimeout(t); r(); }; });
    }
  })();
  return {
    now: () => song, // if the connection drops, the song still ends when it should
    stop() { stopped = true; abort.abort(); wake(); },
  };
}

// For the status and key commands. Throws if the key doesn't work.
export async function checkZentro(key, { url = SERVER, fetch = globalThis.fetch } = {}) {
  const res = await askZentro(key, url, fetch, AbortSignal.timeout(10_000));
  for await (const s of messages(res, 10_000)) return describe(s);
  throw new Error("The Zentro bot isn't answering");
}

const describe = (song) => (song ? `${song.title} by ${song.artist}` : "nothing playing, or Spotify isn't showing on your profile");

// Keeps a connection open, so play, pause and skip arrive right away.
export function lanyardSong(userId, { url = process.env.LANYARD_SOCKET || "wss://api.lanyard.rest/socket", Socket = globalThis.WebSocket, retryMs = RETRY_MS, log = console.log } = {}) {
  let song = null, finish, failures = 0, stopped = false, retry, saidJoin = false;

  function connect() {
    const ws = new Socket(url);
    let beat, ended = false;
    const send = (message) => ws.send(JSON.stringify(message));
    function end(wait) {
      if (ended) return;
      ended = true;
      clearTimeout(quiet);
      clearInterval(beat);
      ws.close();
      if (!stopped) retry = setTimeout(connect, wait ?? Math.min(MAX_RETRY_MS, retryMs * 2 ** failures++));
    }
    // If it never answers at all, start over.
    const quiet = setTimeout(end, 30_000);
    ws.onmessage = ({ data }) => {
      let m; try { m = JSON.parse(data); } catch { return; }
      if (ended) return;
      if (m.op === 1) {
        clearTimeout(quiet);
        send({ op: 2, d: { subscribe_to_id: userId } });
        beat = setInterval(() => send({ op: 3 }), m.d.heartbeat_interval);
      } else if (m.op === 0) {
        if (!m.d?.discord_user) { // not in the Lanyard server: look again in a minute
          if (!saidJoin) log(JOIN);
          saidJoin = true;
          return end(12 * retryMs);
        }
        saidJoin = false;
        failures = 0;
        song = fromLanyard(m.d);
      }
    };
    ws.onclose = ws.onerror = () => end();
    finish = end;
  }
  connect();
  return {
    now: () => song, // if the connection drops, the song still ends when it should
    stop() { stopped = true; clearTimeout(retry); finish(); },
  };
}

// For the status command.
export async function checkLanyard(userId, { api = process.env.LANYARD_API || "https://api.lanyard.rest/v1", fetch = globalThis.fetch } = {}) {
  const res = await fetch(`${api}/users/${userId}`, { signal: AbortSignal.timeout(10_000) });
  const body = await res.json().catch(() => null);
  if (body?.error?.code === "user_not_monitored") return JOIN;
  if (!res.ok || !body?.success) return `Lanyard isn't answering (${res.status})`;
  return describe(fromLanyard(body.data));
}
