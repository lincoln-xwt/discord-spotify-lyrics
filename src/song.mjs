// Finds out what you're playing. Discord already knows, because Spotify is connected to your
// profile, so this asks Lanyard (lanyard.rest), a free service that passes your status on.
// Your own bot can do that job instead: see NOW_PLAYING_FILE in the README.
import fs from "node:fs";

const RETRY_MS = 5_000, MAX_RETRY_MS = 5 * 60_000;
const JOIN = "Lanyard can't see you yet. Join its Discord server: https://discord.gg/lanyard";

export function fromLanyard(presence) {
  const s = presence?.spotify;
  if (!s?.song || !s.artist || !(s.timestamps?.end > s.timestamps?.start)) return null;
  return { id: s.track_id || null, title: s.song, artist: s.artist, album: s.album || "", art: s.album_art_url || null, start: s.timestamps.start, end: s.timestamps.end };
}

export function readSong(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, "utf8"));
    return s?.title && s.artist && s.start > 0 && s.end > s.start ? s : null;
  } catch { return null; }
}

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
  const song = fromLanyard(body.data);
  return song ? `${song.title} by ${song.artist}` : "nothing playing, or Spotify isn't showing on your profile";
}
