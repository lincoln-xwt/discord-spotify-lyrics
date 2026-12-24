// The lyrics card: the line you're hearing on Spotify, with the next one under it.
// The lyrics come from LRCLIB, a free lyrics library.
import { planChange } from "./plan.mjs";

const LEAD_MS = 400; // sent slightly early, so the line arrives on time
const AFTER_END_MS = 3_000; // Spotify takes a moment to say what the next song is
const LOADING_MS = 6_000; // how long the last song's card may stay while lyrics load
const RETRY_MS = 30_000;
const KEEP_SONGS = 50;
const NO_WORDS = "♪ ♪ ♪";

// "[00:12.50]Some words" becomes { at: 12500, text: "Some words" }
export function parseLrc(lrc) {
  const lines = [];
  const offset = Number(/^\[offset:\s*([+-]?\d+)\s*\]/im.exec(lrc)?.[1]) || 0;
  for (const row of String(lrc).split(/\r?\n/)) {
    const times = /^\s*((?:\[\d+:\d+(?:[.:]\d+)?\]\s*)+)(.*)$/.exec(row);
    if (!times) continue;
    const text = times[2].replace(/<\d+:\d+(?:\.\d+)?>/g, "").replace(/\s+/g, " ").trim();
    for (const [, min, sec, part = "0"] of times[1].matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)) {
      lines.push({ at: Math.max(0, (min * 60 + +sec) * 1000 + Math.round(`0.${part}` * 1000) - offset), text });
    }
  }
  return lines.sort((a, b) => a.at - b.at);
}

// The line being sung `ms` into the song, and the next one with words.
export function lineAt(lines, ms) {
  const i = Math.max(0, lines.findLastIndex((l) => l.at <= ms));
  return { i, line: lines[i].text, next: lines.slice(i + 1).find((l) => l.text)?.text || "" };
}

const songKey = (s) => s.id || `${s.title}\n${s.artist}`;

// Notes which line a card is on, for lineIsDue.
export const whichLine = ({ song, i }) => ({ key: songKey(song), start: song.start, i });

// Whether to change the card now. `shown` is what it's on, and `sends` is when it changed.
export function lineIsDue({ song, lines, i }, { now, shown, sends }) {
  const zero = song.start - LEAD_MS; // skipping around in the song moves its start
  const same = shown?.key === songKey(song) && Math.abs(shown.start - song.start) < 1_500;
  const at = planChange({ lines, i, now: now - zero, shown: same ? shown.i : null, sends: sends.map((t) => t - zero), end: song.end - zero });
  return at !== null && now - zero >= at;
}

// Discord wants 2 to 128 characters.
function fit(text) {
  const chars = [...text];
  if (text.length > 128) {
    while (chars.join("").length > 127) chars.pop();
    return `${chars.join("").trimEnd()}…`;
  }
  return text.length < 2 ? `${text}…` : text;
}

// The card people see on your profile. Change it here to make it yours.
export function buildCard({ line, next, song }, { appId }) {
  return {
    type: 2, // "Listening to", which Discord sorts next to Spotify with the newest on top
    name: "Lyrics",
    details: fit(line || NO_WORDS),
    ...(next ? { state: fit(next) } : {}),
    status_display_type: 2, // the member list shows the line instead of "Lyrics"
    timestamps: { start: song.start, end: song.end },
    ...(song.art ? { assets: { large_image: song.art, large_text: fit(`${song.title} · ${song.artist}`) } } : {}),
    platform: "desktop",
    application_id: appId,
  };
}

// "Song (feat. Someone) - Remastered 2011" is usually filed as just "Song".
const plainTitle = (t) => t.replace(/\s*[([](?:feat|ft|with)\b[^)\]]*[)\]]/gi, "").replace(/\s+-\s+.*$/, "").trim() || t;

export function lyricsFinder({ api = process.env.LYRICS_API || "https://lrclib.net/api", fetch = globalThis.fetch } = {}) {
  async function get(path, query) {
    const res = await fetch(`${api}${path}?${new URLSearchParams(query)}`, {
      headers: { "User-Agent": "discord-spotify-lyrics/1.0 (https://github.com/lincoln-xwt/discord-spotify-lyrics)" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`lyrics: ${res.status}`);
    return res.json();
  }
  // Gives the timed lines, or null when nobody has added timed lyrics for this song.
  return async function find(song) {
    const seconds = (song.end - song.start) / 1000, artist = song.artist.split(/;\s*/)[0];
    const exact = await get("/get", {
      track_name: song.title, artist_name: artist, duration: Math.round(seconds), ...(song.album ? { album_name: song.album } : {}),
    });
    let lrc = exact?.syncedLyrics;
    if (!lrc && !exact?.instrumental) {
      const found = await get("/search", { track_name: plainTitle(song.title), artist_name: artist });
      // Another version of the song would be out of time, so the length has to match.
      const off = (r) => Math.abs(r.duration - seconds);
      lrc = (found || []).filter((r) => r.syncedLyrics && off(r) <= 3).sort((a, b) => off(a) - off(b))[0]?.syncedLyrics;
    }
    const lines = lrc ? parseLrc(lrc) : [];
    if (!lines.some((l) => l.text)) return null;
    return lines[0].at > 0 ? [{ at: 0, text: "" }, ...lines] : lines; // the part before the first line
  };
}

// Says what the card should show now, or null for no card.
export function createLyrics({ song, find = lyricsFinder(), log = console.log }) {
  const songs = new Map(); // song -> { lines, since, retryAt }
  let last = null;

  function load(key, s, now) {
    const entry = { since: songs.get(key)?.since ?? now, lines: undefined, retryAt: Infinity };
    songs.delete(key);
    songs.set(key, entry);
    if (songs.size > KEEP_SONGS) songs.delete(songs.keys().next().value);
    find(s).then((lines) => { entry.lines = lines; }, (e) => { entry.retryAt = now + RETRY_MS; log(`${e.message} (trying again in 30s)`); });
    return entry;
  }

  return function activity(now) {
    const s = song(now);
    if (!s || now >= s.end + AFTER_END_MS) return (last = null);
    const key = songKey(s);
    let entry = songs.get(key);
    if (!entry || now >= entry.retryAt) entry = load(key, s, now);
    if (entry.lines === undefined) return now - entry.since < LOADING_MS ? last : (last = null);
    return (last = entry.lines && { ...lineAt(entry.lines, now + LEAD_MS - s.start), lines: entry.lines, song: s });
  };
}
