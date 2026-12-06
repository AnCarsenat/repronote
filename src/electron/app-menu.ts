import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { app } from "electron";

/**
 * Linux AppImage: an AppImage is a single file the user downloads and runs, so
 * nothing puts it in the applications menu. At each start we write (or fix) a
 * per-user menu entry pointing at the AppImage where it is now, with the icon.
 *
 * Left alone: entries written by install-linux.sh (system-wide ones, or a
 * per-user one without our marker), which already point at the right place.
 */
const MARKER = "X-Repronote-AppImage=true";

/** Exec= quoting from the Desktop Entry spec: in double quotes, escape " ` $ \ and double %. */
const execArg = (path: string) => `"${path.replace(/["`$\\]/g, "\\$&").replace(/%/g, "%%")}"`;

export async function addAppImageToMenu(): Promise<void> {
  const appimage = process.env.APPIMAGE;
  if (process.platform !== "linux" || !appimage) return;
  try {
    if (["/usr/local/share/applications/repronote.desktop", "/usr/share/applications/repronote.desktop"].some((f) => existsSync(f))) return;
    const data = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
    const file = join(data, "applications", "repronote.desktop");
    const icon = join(data, "icons", "hicolor", "512x512", "apps", "repronote.png");
    const current = await readFile(file, "utf8").catch(() => null);
    if (current !== null && !current.includes(MARKER)) return; // installed by install-linux.sh

    const entry = [
      "[Desktop Entry]",
      "Type=Application",
      "Name=repronote",
      "Comment=Une interface alternative pour Pronote",
      `Exec=${execArg(appimage)} %U`,
      "Icon=repronote",
      "Terminal=false",
      "Categories=Education;",
      "StartupWMClass=repronote",
      MARKER,
      "",
    ].join("\n");
    if (current === entry && existsSync(icon)) return;

    await mkdir(join(data, "icons", "hicolor", "512x512", "apps"), { recursive: true });
    await copyFile(join(app.getAppPath(), "build", "icon.png"), icon);
    await mkdir(join(data, "applications"), { recursive: true });
    await writeFile(file, entry, { mode: 0o644 });
    // Some menus only notice new entries after this (missing on many systems: fine).
    spawn("update-desktop-database", [join(data, "applications")], { stdio: "ignore" }).on("error", () => {}).unref();
    console.log("[menu] repronote added to the applications menu");
  } catch (err) {
    console.error(`[menu] could not add repronote to the applications menu: ${err instanceof Error ? err.message : err}`);
  }
}
