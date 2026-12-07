import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { app } from "electron";
import type { Autostart } from "../core/autostart.ts";

/**
 * « Lancement automatique » for the desktop app: at login only (a window app
 * can't run before someone logs in). Optionally with the window minimized,
 * so it doesn't pop up in front of everything at each login.
 *
 * Windows: Electron's login item, with `--minimized` in its arguments.
 * macOS: Electron's login item; there are no arguments, so the choice is kept
 * in a file and applied when macOS says the app was opened at login.
 * Linux: an entry in ~/.config/autostart (the freedesktop way every desktop
 * reads), pointing at the AppImage if that's how it runs, else at the executable.
 */
export const MINIMIZED_ARG = "--minimized";

const linuxEntry = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "autostart", "repronote.desktop");
/** Exec= quoting from the Desktop Entry spec. */
const execArg = (path: string) => `"${path.replace(/["`$\\]/g, "\\$&").replace(/%/g, "%%")}"`;
/** The « réduite » choice, for macOS (and to remember it while autostart is off). */
const prefFile = () => join(app.getPath("userData"), "autostart.json");

function savedMinimized(): boolean {
  try {
    return JSON.parse(readFileSync(prefFile(), "utf8")).minimized === true;
  } catch {
    return false;
  }
}
async function saveMinimized(minimized: boolean): Promise<void> {
  await mkdir(app.getPath("userData"), { recursive: true });
  await writeFile(prefFile(), JSON.stringify({ minimized }));
}

/** Should this launch open the window minimized? (started automatically with « réduite » on) */
export function startedMinimized(): boolean {
  if (process.argv.includes(MINIMIZED_ARG)) return true;
  return process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin && savedMinimized();
}

export function desktopAutostart(): Autostart | null {
  const label = "Ouvre repronote quand vous ouvrez votre session : notifications même sans y penser.";
  const loginItemArgs = (minimized: boolean) => (process.platform === "win32" && minimized ? [MINIMIZED_ARG] : []);

  if (process.platform === "win32" || process.platform === "darwin") {
    // Windows matches login items by their arguments: ask with the ones we registered.
    const on = () => app.getLoginItemSettings({ args: loginItemArgs(savedMinimized()) }).openAtLogin;
    return {
      label,
      modes: ["login"],
      mode: () => (on() ? "login" : "off"),
      minimized: savedMinimized,
      async set(mode, options) {
        const minimized = options?.minimized ?? savedMinimized();
        // Remove the old entry first: its arguments may differ from the new one's.
        app.setLoginItemSettings({ openAtLogin: false, args: loginItemArgs(savedMinimized()) });
        await saveMinimized(minimized);
        if (mode !== "off") app.setLoginItemSettings({ openAtLogin: true, args: loginItemArgs(minimized) });
      },
    };
  }
  if (process.platform !== "linux") return null;
  return {
    label,
    modes: ["login"],
    mode: () => (existsSync(linuxEntry()) ? "login" : "off"),
    minimized: savedMinimized,
    async set(mode, options) {
      const minimized = options?.minimized ?? savedMinimized();
      await saveMinimized(minimized);
      if (mode === "off") return void (await rm(linuxEntry(), { force: true }));
      const target = process.env.APPIMAGE || app.getPath("exe");
      await mkdir(join(linuxEntry(), ".."), { recursive: true });
      await writeFile(linuxEntry(), [
        "[Desktop Entry]",
        "Type=Application",
        "Name=repronote",
        "Comment=Une interface alternative pour Pronote",
        `Exec=${execArg(target)}${minimized ? ` ${MINIMIZED_ARG}` : ""}`,
        "Icon=repronote",
        "Terminal=false",
        "X-GNOME-Autostart-enabled=true",
        "",
      ].join("\n"));
    },
  };
}
