// Decides when to show, change or take down the card.
import { buildCard } from "./lyrics.mjs";

const MIN_GAP_MS = 5_000; // Discord allows 5 changes in 20 seconds, so this leaves one spare
const KEEPALIVE_MS = 10 * 60_000; // Discord drops a card after 20 minutes without an update
const EARLY_MS = 60 * 60_000; // renew the sign-in this long before it runs out
const MAX_WAIT_MS = 5 * 60_000;

export function createUpdater({ discord, store, activity, log = console.log }) {
  let session = store.load("card"); // { token, sentAt, card }, kept so a restart reuses the same card
  let waitUntil = 0, failures = 0, deadSignIn = null, saidUnlinked = false;

  const remember = (s) => { session = s; s ? store.save("card", s) : store.remove("card"); };

  async function freshSignIn(auth, now, force) {
    if (!force && auth.expiresAt - now > EARLY_MS) return auth;
    const next = { appId: auth.appId, ...(await discord.refresh(auth.appId, auth.refreshToken)) };
    // Unlinked or linked again while we waited: leave that alone.
    if (store.load("auth")?.refreshToken !== auth.refreshToken) return null;
    store.save("auth", next);
    return next;
  }

  async function hide(auth) {
    try { await discord.hide(auth.accessToken, session.token); }
    catch (e) { if (e.status !== 400 && e.status !== 404) throw e; } // already gone
    remember(null);
    log("Card taken down");
  }

  async function show(auth, now, seen) {
    const card = buildCard(seen, { appId: auth.appId });
    const key = JSON.stringify(card), age = now - (session?.sentAt ?? 0);
    if (session && age < (session.card === key ? KEEPALIVE_MS : MIN_GAP_MS)) return;
    let token;
    try { token = await discord.show(auth.accessToken, card, session?.token); }
    catch (e) {
      if (e.status !== 400 || !session?.token) throw e;
      token = await discord.show(auth.accessToken, card); // the old card expired, so start a new one
    }
    if (!token) throw new Error("Discord did not confirm the card");
    if (!session) log("Card is showing");
    remember({ token, sentAt: now, card: key });
  }

  async function tick(now = Date.now(), stopping = false) {
    let auth = store.load("auth");
    if (!auth) {
      if (!saidUnlinked) log("Not linked to Discord yet. Run: node src/cli.mjs link [application id]");
      saidUnlinked = true;
      if (session) remember(null);
      return;
    }
    saidUnlinked = false;
    if (auth.refreshToken === deadSignIn || (now < waitUntil && !stopping)) return;
    const seen = stopping ? null : activity(now);
    if (!seen && !session) return;
    try {
      auth = await freshSignIn(auth, now);
      if (!auth) return;
      const act = (a) => (seen ? show(a, now, seen) : hide(a));
      try { await act(auth); }
      catch (e) {
        if (e.status !== 401) throw e;
        auth = await freshSignIn(auth, now, true);
        if (auth) await act(auth);
      }
      failures = 0;
    } catch (e) {
      if (e.code === "invalid_grant") {
        deadSignIn = auth.refreshToken;
        remember(null);
        log("Discord ended the sign-in. Link again with: node src/cli.mjs link [application id]");
        return;
      }
      const wait = e.retryMs ?? Math.min(MAX_WAIT_MS, 5_000 * 2 ** failures++);
      waitUntil = now + wait;
      log(`${e.message} (trying again in ${Math.ceil(wait / 1000)}s)`);
    }
  }

  return { tick, stop: (now) => tick(now, true) };
}
