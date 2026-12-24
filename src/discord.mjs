// The few Discord calls this needs. Access comes from Discord's own approve screen
// (OAuth2), so it never sees your password or your account token.
const SCOPE = "openid sdk.social_layer_presence";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

export class DiscordError extends Error {
  constructor(what, status, body, retryMs) {
    super(`${what}: ${status} ${body?.error_description || body?.message || body?.error || ""}`.trim());
    Object.assign(this, { status, code: body?.error, retryMs });
  }
}

export function discordClient({ api = process.env.DISCORD_API || "https://discord.com/api/v10", fetch = globalThis.fetch } = {}) {
  async function call(what, path, { token, form, json, method = "POST" }) {
    const res = await fetch(api + path, {
      method,
      headers: {
        "User-Agent": "DiscordBot (discord-spotify-lyrics, 1.0.0)",
        "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: form ? new URLSearchParams(form).toString() : json && JSON.stringify(json),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await res.json().catch(() => null);
    // 202 means Discord is still loading the app's details and nothing was shown yet.
    if (!res.ok || res.status === 202) {
      const wait = Number(body?.retry_after ?? res.headers.get("retry-after"));
      throw new DiscordError(what, res.status, body, wait > 0 ? wait * 1000 : undefined);
    }
    return body;
  }

  const tokens = (t) => {
    if (!t?.access_token || !t.refresh_token || !(t.expires_in > 0)) throw new Error("Discord's sign-in reply was incomplete");
    return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date.now() + t.expires_in * 1000 };
  };

  return {
    startLink: (appId) => call("start link", "/oauth2/device/authorize", { form: { client_id: appId, scope: SCOPE } }),
    finishLink: async (appId, deviceCode) => tokens(await call("finish link", "/oauth2/token", { form: { grant_type: DEVICE_GRANT, device_code: deviceCode, client_id: appId } })),
    refresh: async (appId, refreshToken) => tokens(await call("refresh", "/oauth2/token", { form: { grant_type: "refresh_token", refresh_token: refreshToken, client_id: appId } })),
    revoke: (appId, refreshToken) => call("revoke", "/oauth2/token/revoke", { form: { token: refreshToken, token_type_hint: "refresh_token", client_id: appId } }),
    me: (token) => call("who am I", "/oauth2/@me", { token, method: "GET" }),
    // Sending the previous session token changes that card; without it a second card appears.
    show: async (token, card, session) => (await call("show", "/users/@me/headless-sessions", { token, json: { activities: [card], ...(session ? { token: session } : {}) } }))?.token || session,
    hide: (token, session) => call("hide", "/users/@me/headless-sessions/delete", { token, json: { token: session } }),
  };
}
