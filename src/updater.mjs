// Decides when to show, change or take down the card.
import { buildCard, lineIsDue, whichLine } from "./lyrics.mjs";

const KEEPALIVE_MS = 10 * 60_000; // Discord drops a card after 20 minutes without an update
const EARLY_MS = 60 * 60_000; // renew the sign-in this long before it runs out
const MAX_WAIT_MS = 5 * 60_000;

export function createUpdater({ discord, store, activity, log = console.log, due = lineIsDue, note = whichLine }) {
  let session = store.load("card"); // { token, sentAt, card, shown }, kept so a restart reuses the same card
  let waitUntil = 0, failures = 0, deadSignIn = null, saidUnlinked = false, sends = [], clock = 0;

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

  // Notes when each change was made, counted from Discord's answer to be safe.
  async function send(auth, card, token) {
    const started = Date.now(), sent = () => { sends = [...sends, clock + Date.now() - started].slice(-10); };
    try { const reply = await discord.show(auth.accessToken, card, token); sent(); return reply; }
    catch (e) { if (e.status !== 429) sent(); throw e; } // it may have counted
  }

  async function show(auth, now, seen) {
    const card = buildCard(seen, { appId: auth.appId });
    const key = JSON.stringify(card), age = now - (session?.sentAt ?? 0);
    if (session && session.card === key && age < KEEPALIVE_MS) {
      session.shown = note(seen); // the same words again, so there's nothing to send
      return;
    }
    if (!(session && age >= KEEPALIVE_MS) && !due(seen, { now, shown: session?.shown, sentAt: session?.sentAt ?? 0, sends })) return;
    let token;
    try { token = await send(auth, card, session?.token); }
    catch (e) {
      if (e.status !== 400 || !session?.token) throw e;
      token = await send(auth, card); // the old card expired, so start a new one
    }
    if (!token) throw new Error("Discord did not confirm the card");
    if (!session) log("Card is showing");
    remember({ token, sentAt: now, card: key, shown: note(seen) });
  }

  async function tick(now = Date.now(), stopping = false) {
    clock = now;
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
