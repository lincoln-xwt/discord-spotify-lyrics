#!/usr/bin/env node
import readline from "node:readline/promises";
import { discordClient } from "./discord.mjs";
import { createLyrics } from "./lyrics.mjs";
import { KEY, checkLanyard, checkZentro, lanyardSong, readSong, zentroSong } from "./song.mjs";
import { fileStore } from "./store.mjs";
import { createUpdater } from "./updater.mjs";

const EVERY_MS = 250;
const FILE = process.env.NOW_PLAYING_FILE; // your own bot writes the song here
const discord = discordClient(), store = fileStore();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function link(appId = process.env.DISCORD_APP_ID || "") {
  if (!/^\d{15,25}$/.test(appId)) throw new Error("Give the Application ID from the Discord Developer Portal: node src/cli.mjs link 123456789012345678");
  let start;
  try { start = await discord.startLink(appId); }
  catch (e) {
    if (e.code === "invalid_scope") throw new Error("Discord says this app can't set a status yet. In the Developer Portal, open the app > Discord Social SDK > Getting Started and submit the form.");
    if (e.status === 401 || e.code === "invalid_client") throw new Error("Discord didn't accept that app. Check the Application ID, and turn on Public Client on the app's OAuth2 page.");
    throw e;
  }
  console.log(`\nOpen this on your phone and approve it:\n\n  ${start.verification_uri_complete || start.verification_uri}\n\nCode: ${start.user_code}\n\nWaiting…`);
  let every = (start.interval || 5) * 1000;
  const until = Date.now() + (start.expires_in || 300) * 1000;
  while (Date.now() < until) {
    await sleep(every);
    try {
      store.remove("user"); // it may be another account this time
      store.save("auth", { appId, ...(await discord.finishLink(appId, start.device_code)) });
      console.log("Linked.");
      return;
    } catch (e) {
      if (e.code === "slow_down") every += 5_000;
      else if (e.code === "access_denied") throw new Error("You declined it on Discord, so nothing was linked.");
      else if (e.code === "expired_token") break;
      else if (e.code !== "authorization_pending" && e.status && e.status !== 429 && e.status < 500) throw e;
    }
  }
  throw new Error("The code ran out. Run the command again for a new one.");
}

async function unlink() {
  const auth = store.load("auth"), card = store.load("card");
  if (!auth) return console.log("Not linked.");
  for (const name of ["auth", "card", "user", "zentro"]) store.remove(name); // first, so the running service stops using it
  if (card) await discord.hide(auth.accessToken, card.token).catch(() => {});
  try { await discord.revoke(auth.appId, auth.refreshToken); console.log("Unlinked."); }
  catch { console.log("Removed from this machine, but Discord didn't confirm. Also remove it in Discord: Settings > Authorized Apps."); }
}

async function setKey(key) {
  if (key === undefined) {
    if (!process.stdin.isTTY) throw new Error("Give your key from /lyrics in the Zentro Discord: node src/cli.mjs key zl_...");
    const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
    key = await ask.question("\nPaste your key from /lyrics in the Zentro Discord, or press Enter to use Lanyard: ");
    ask.close();
  }
  key = key.trim();
  if (!key || key === "off") {
    store.remove("zentro");
    return console.log("Using Lanyard. If you haven't yet, join https://discord.gg/lanyard so it can see your Spotify.");
  }
  if (!KEY.test(key)) throw new Error("That isn't a whole key. It starts with zl_ and is 46 characters long.");
  try { await checkZentro(key); }
  catch (e) { throw e.status === 401 ? new Error("The Zentro bot doesn't know that key. Use /lyrics with the action New key for another one.") : e; }
  store.save("zentro", { key });
  console.log("That key works. Play a song to try it.");
}

// Whose songs to follow on Lanyard: whoever approved it on Discord.
async function whoAmI() {
  const auth = store.load("auth");
  if (!auth) return null;
  const saved = store.load("user");
  if (saved?.appId === auth.appId && saved.id) return saved.id;
  const id = (await discord.me(auth.accessToken))?.user?.id;
  if (id && store.load("auth")) store.save("user", { appId: auth.appId, id });
  return id || null;
}

async function run() {
  let source = null, using = "", lookAt = 0, stopping = false;
  const song = () => (FILE ? readSong(FILE) : source?.now() ?? null);
  // Looked at again now and then, so a new key or sign-in works without a restart.
  async function pickSource() {
    const key = store.load("zentro")?.key, id = key ? null : await whoAmI(), pick = key || id || "";
    if (pick === using) return;
    source?.stop();
    using = pick;
    source = key ? zentroSong(key) : id ? lanyardSong(id) : null;
  }
  const updater = createUpdater({ discord, store, activity: createLyrics({ song }) });
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => { stopping = true; });
  while (!stopping) {
    try {
      if (!FILE && Date.now() >= lookAt) {
        lookAt = Date.now() + 10_000;
        await pickSource();
      }
      await updater.tick();
    } catch (e) { console.error(e.message); }
    await sleep(EVERY_MS);
  }
  source?.stop();
  await updater.stop();
  process.exit(0);
}

async function status() {
  const auth = store.load("auth"), key = store.load("zentro")?.key;
  console.log("Discord:", auth ? "linked" : "not linked");
  console.log("Card:   ", store.load("card") ? "showing" : "not showing");
  if (FILE) { const s = readSong(FILE); console.log("Song:   ", s ? `${s.title} by ${s.artist}` : "nothing playing"); }
  else if (key || auth) {
    console.log("Through:", key ? "the Zentro bot" : "Lanyard");
    console.log("Song:   ", await (key ? checkZentro(key) : whoAmI().then(checkLanyard)).catch((e) => e.message));
  }
}

const [command, arg] = process.argv.slice(2);
const commands = { link: () => link(arg), unlink, run, status, key: () => setKey(arg) };
if (!commands[command]) {
  console.log("Usage: node src/cli.mjs link [application id] | key [zl_... | off] | status | unlink | run");
  process.exit(command ? 1 : 0);
}
try { await commands[command](); } catch (e) { console.error(e.message); process.exit(1); }
