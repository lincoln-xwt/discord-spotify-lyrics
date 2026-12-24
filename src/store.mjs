// Keeps the Discord sign-in in ~/.config/discord-spotify-lyrics, readable only by you.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export const CONFIG_DIR = process.env.CONFIG_DIR || path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "discord-spotify-lyrics");

export function fileStore(dir = CONFIG_DIR) {
  const file = (name) => path.join(dir, `${name}.json`);
  return {
    load(name) { try { return JSON.parse(fs.readFileSync(file(name), "utf8")); } catch { return null; } },
    save(name, value) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${file(name)}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
      fs.renameSync(tmp, file(name));
    },
    remove(name) { fs.rmSync(file(name), { force: true }); },
  };
}
