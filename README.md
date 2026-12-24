# Discord Spotify Lyrics

Shows the lyrics you're hearing on **your own Discord profile**, next to Spotify:

> **Listening to Lyrics**
> *the line you're hearing*
> *the next line*
> 1:12 ━━━━━──────── 3:20

You can set it up entirely from a phone, and it works when you listen on your phone. Most Discord status tools need the Discord desktop app open on a computer. This one runs on a Linux server and talks to Discord directly.

## What you need

- A Linux server that stays on, and an SSH app such as Termius
- [Node.js](https://nodejs.org/en/download) 22 or newer on that server. Check with `node -v`
- Git on that server. Check with `git --version`
- A Discord account with a verified email
- Spotify connected in Discord under **Settings > Connections**, with **Display Spotify as your status** on

## Install it

### Step 1: Let it see your song

Join the [Lanyard Discord server](https://discord.gg/lanyard). Lanyard is a free service that passes on your Discord status, so this project knows what you're playing.

While you're in that server, **anyone who has your Discord user ID can look up your status through Lanyard**, including your Spotify song. If you don't want that, [use your own bot](#use-your-own-bot-instead-of-lanyard) instead.

### Step 2: Make a Discord app

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and sign in.
2. Tap **New Application** and give it any name, such as `My Lyrics`.
3. Open **OAuth2** in the menu, turn on **Public Client** and save.
4. Open the [Social SDK form](https://discord.com/developers/applications/select/social-sdk/getting-started) and pick your app if it asks. This form lets your app set a status. It's written for game makers, so just answer truthfully: `Personal project` is fine as the company name, and you can say it shows lyrics on your own profile.
5. Open **General Information** and copy the **Application ID**.

The Application ID isn't a secret. Never share your Discord password, a token or the client secret. This project doesn't need them.

### Step 3: Install it on your server

Paste these one at a time, with your own Application ID in the last one:

```bash
git clone https://github.com/lincoln-xwt/discord-spotify-lyrics
```

```bash
cd discord-spotify-lyrics
```

```bash
./install.sh YOUR_APPLICATION_ID
```

It may ask for your server password, so it can keep running in the background and after restarts.

### Step 4: Approve it

The installer shows a link and a code. Within 5 minutes, open the link and tap **Authorize**. When the installer says **Running**, play a song.

## Good to know

- **Where it shows:** Discord decides the order. Its web app puts the newest "Listening" card on top, so lyrics should sit above Spotify. Games and other "Playing" cards go above both.
- **Fast songs:** Discord only allows a change about every 5 seconds, so a line may appear as the "next" line first.
- **Missing lyrics:** they come from [LRCLIB](https://lrclib.net), a free library anyone can add to. If it has no timed lyrics for a song, there's no card.
- **Swearing:** lyrics show exactly as written.

## If something goes wrong

Run `node src/cli.mjs status` first. It says whether Discord is linked and which song it can see.

| Problem | What to do |
|---|---|
| "Discord didn't accept that app" | Check the Application ID, and that **Public Client** is on and saved |
| "This app can't set a status yet" | Submit the Social SDK form (step 2, part 4) |
| "The code ran out" | Run `./install.sh YOUR_APPLICATION_ID` again for a new one |
| "Lanyard can't see you yet" | Join the [Lanyard server](https://discord.gg/lanyard), then wait a minute |
| "Nothing playing" while a song is on | Make sure Spotify shows on your Discord profile, and that you aren't Invisible |
| It sees the song, but there's no card | LRCLIB may not have timed lyrics for it. Try a well-known song |

Still stuck? [Open an issue](https://github.com/lincoln-xwt/discord-spotify-lyrics/issues).

## Commands

Run these in the `discord-spotify-lyrics` folder.

| Command | What it does |
|---|---|
| `node src/cli.mjs status` | Shows whether Discord is linked and which song it sees |
| `node src/cli.mjs unlink` | Takes the card down and disconnects Discord |
| `git pull && ./install.sh` | Updates it |
| `./install.sh remove` | Stops it running in the background |
| `sudo journalctl -u discord-spotify-lyrics` | Shows its log |

Without systemd, run `node src/cli.mjs link YOUR_APPLICATION_ID` once, then keep `node src/cli.mjs run` running. Only Linux has been tested.

To change how the card looks, edit `buildCard` in `src/lyrics.mjs`, then run `sudo systemctl restart discord-spotify-lyrics`.

## Use your own bot instead of Lanyard

If you have a Discord bot on the same server, it can pass the song on:

1. Give the bot the **Presence Intent**, and have it in a Discord server you're in.
2. Whenever your Spotify activity changes, have it write the song to a file as JSON, or `null` when nothing is playing. `start` and `end` are the activity's own timestamps, in milliseconds:

```json
{ "id": "track id", "title": "Song", "artist": "Artist", "album": "Album", "art": "https://…", "start": 1800000000000, "end": 1800000180000 }
```

3. Run `sudo systemctl edit discord-spotify-lyrics`, add this with your file's path, then restart it:

```ini
[Service]
Environment=NOW_PLAYING_FILE=/path/to/now-playing.json
```

Lanyard isn't contacted when this is set.

## Privacy

- **LRCLIB** gets each song's title, artist, album and length, to find the words.
- **Lanyard** gets your Discord user ID, to look up your song.
- **Discord** gets the lyric lines and song details on the card.

Your Discord sign-in is stored on your own server in `~/.config/discord-spotify-lyrics`, readable only by you. Discord's approve screen also mentions your friends list, because the permission for setting a status includes it. This project doesn't use it.

## Before you use it

This isn't a self-bot: you approve it on Discord's own screen, and it never touches your account token. But the Discord address it uses to set a status (`headless-sessions`) **isn't in Discord's official documentation**. Discord could change or remove it, or decide that this use isn't allowed under its developer terms. Use it at your own risk.

Not made or endorsed by Discord, Spotify, Lanyard or LRCLIB.
