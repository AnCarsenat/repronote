import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { app } from "electron";
import type { Autostart } from "../core/autostart.ts";

/**
 * « Démarrer avec la session » for the desktop app.
 * Windows and macOS: Electron's login items. Linux: an entry in
 * ~/.config/autostart (the freedesktop way every desktop reads), pointing at
 * the AppImage if that's how it runs, else at the executable.
 */
const linuxEntry = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "autostart", "repronote.desktop");
/** Exec= quoting from the Desktop Entry spec. */
const execArg = (path: string) => `"${path.replace(/["`$\\]/g, "\\$&").replace(/%/g, "%%")}"`;

export function desktopAutostart(): Autostart | null {
  const label = "Ouvre repronote quand vous ouvrez votre session (notifications même sans y penser).";
  if (process.platform === "win32" || process.platform === "darwin") {
    return {
      label,
      enabled: () => app.getLoginItemSettings().openAtLogin,
      async set(on) {
        app.setLoginItemSettings({ openAtLogin: on });
      },
    };
  }
  if (process.platform !== "linux") return null;
  return {
    label,
    enabled: () => existsSync(linuxEntry()),
    async set(on) {
      if (!on) return void (await rm(linuxEntry(), { force: true }));
      const target = process.env.APPIMAGE || app.getPath("exe");
      await mkdir(join(linuxEntry(), ".."), { recursive: true });
      await writeFile(linuxEntry(), [
        "[Desktop Entry]",
        "Type=Application",
        "Name=repronote",
        "Comment=Une interface alternative pour Pronote",
        `Exec=${execArg(target)}`,
        "Icon=repronote",
        "Terminal=false",
        "X-GNOME-Autostart-enabled=true",
        "",
      ].join("\n"));
    },
  };
}
