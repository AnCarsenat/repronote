import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { DATA_DIR } from "./config.ts";

/**
 * « Lancement automatique » (Réglages → Démarrage): start repronote by itself,
 * so notifications and webhooks keep working without opening it by hand.
 *
 * Modes:
 * - "login": when the user opens their session (every shell that supports it);
 * - "boot": when the computer starts, even before anyone logs in (standalone
 *   server on Linux only: systemd user service + `loginctl enable-linger`).
 *
 * Each shell registers how it does it (setAutostart): the desktop app uses
 * Electron's login items or a ~/.config/autostart entry (src/electron/autostart.ts);
 * the standalone server on Linux uses a systemd user service (below), the same
 * one install-linux.sh --autostart creates. Elsewhere the setting says it isn't available.
 */
export type AutostartMode = "off" | "login" | "boot";
export const AUTOSTART_MODES: readonly AutostartMode[] = ["off", "login", "boot"];

export type Autostart = {
  /** The modes this shell can do, besides "off". */
  modes: AutostartMode[];
  /** The mode now (cheap: called for every /api/state). */
  mode(): AutostartMode;
  /** minimized: open the window minimized when started automatically (desktop app only). */
  set(mode: AutostartMode, options?: { minimized?: boolean }): Promise<void>;
  /** Desktop app: is the window opened minimized? null where there is no window. */
  minimized(): boolean | null;
  /** What starts, in words, for the settings page. */
  label: string;
};

let current: Autostart | null = null;
export const setAutostart = (a: Autostart | null) => (current = a);
export const autostart = () => current;

// ---- Standalone server, Linux: systemd user service ----

const UNIT_NAME = "repronote.service";
const configHome = () => process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
const unitPath = () => join(configHome(), "systemd", "user", UNIT_NAME);
/** `systemctl --user enable` links the unit here (default.target, see [Install]). */
const enabledLink = () => join(configHome(), "systemd", "user", "default.target.wants", UNIT_NAME);
/** Marks a unit we wrote ourselves (install-linux.sh writes its own). */
const MARKER = "# Written by repronote (Réglages → Démarrer avec la session).";

/** systemd quoting for ExecStart: each argument in double quotes, " \ escaped, % doubled, $ doubled. */
const systemdArg = (a: string) => `"${a.replace(/[\\"]/g, "\\$&").replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;

/** The unit for this server, when install-linux.sh didn't write one: same command, data folder and port. */
function unitText(): string {
  // install-linux.sh's launcher sets REPRONOTE_LAUNCHER: let it set up everything (env, Chromium path…).
  const exec = process.env.REPRONOTE_LAUNCHER
    ? [process.env.REPRONOTE_LAUNCHER, "--foreground"]
    : [process.execPath, ...process.execArgv, ...process.argv.slice(1)];
  const keep = ["REPRONOTE_DATA_DIR", "PORT", "HOST", "CHROMIUM_PATH", "REPRONOTE_PLATFORM", "REPRONOTE_CHANNEL"]
    .filter((k) => process.env[k])
    .map((k) => `Environment=${systemdArg(`${k}=${process.env[k]}`)}`);
  return [
    MARKER,
    "[Unit]",
    "Description=repronote (serveur local Pronote)",
    "After=network-online.target",
    "",
    "[Service]",
    `ExecStart=${exec.map(systemdArg).join(" ")}`,
    `WorkingDirectory=${process.cwd()}`,
    ...keep,
    "Restart=on-failure",
    "# Lets the server restart itself through systemd after an automatic update.",
    "Environment=REPRONOTE_SUPERVISED=systemd",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

function systemctl(...args: string[]): void {
  const r = spawnSync("systemctl", ["--user", ...args], { encoding: "utf8", timeout: 15_000 });
  if (r.status !== 0) throw new Error((r.stderr || r.error?.message || `systemctl ${args.join(" ")} a échoué`).trim());
}

/** Linger = the user's systemd starts at boot, without a login (that's what makes "boot" work). */
const lingering = () => existsSync(join("/var/lib/systemd/linger", userInfo().username));
/** We turned linger on ourselves: only then do we turn it off again (the user may need it for something else). */
const lingerFlag = () => join(DATA_DIR, "autostart-linger");

function loginctl(on: boolean): void {
  const r = spawnSync("loginctl", [on ? "enable-linger" : "disable-linger"], { encoding: "utf8", timeout: 15_000 });
  if (r.status !== 0) {
    const why = (r.stderr || r.error?.message || "").trim();
    throw new Error(on ? `Le démarrage avec l'ordinateur n'a pas été autorisé (loginctl enable-linger${why ? ` : ${why}` : ""}).` : why || "loginctl disable-linger a échoué");
  }
}

/** The systemd version for the standalone server, or null where it can't work (no systemd, not Linux). */
export function systemdAutostart(): Autostart | null {
  if (process.platform !== "linux") return null;
  if (spawnSync("systemctl", ["--user", "--version"], { stdio: "ignore", timeout: 5_000 }).status !== 0) return null;
  const enabled = () => existsSync(enabledLink());
  return {
    label: "Démarre le serveur repronote tout seul : notifications et webhooks même navigateur fermé.",
    modes: ["login", "boot"],
    mode() {
      if (!enabled()) return "off";
      return lingering() ? "boot" : "login";
    },
    minimized: () => null,
    async set(mode) {
      if (mode !== "off") {
        const ours = !existsSync(unitPath()) || readFileSync(unitPath(), "utf8").startsWith(MARKER);
        if (ours) {
          await mkdir(join(configHome(), "systemd", "user"), { recursive: true });
          await writeFile(unitPath(), unitText());
          systemctl("daemon-reload");
        }
        // Not --now: this server is already running and holds the port; next login (or boot), systemd starts it.
        systemctl("enable", UNIT_NAME);
      } else {
        // Not --now either: turning it off must not stop the server the user is looking at.
        systemctl("disable", UNIT_NAME);
      }
      if (mode === "boot" && !lingering()) {
        loginctl(true);
        await writeFile(lingerFlag(), "linger enabled by repronote\n");
      } else if (mode !== "boot" && existsSync(lingerFlag())) {
        // Only undo what we did. Linger the user set up themselves stays on (repronote then
        // still starts at boot: that's their system setting, the page shows "boot").
        await rm(lingerFlag(), { force: true });
        if (lingering()) loginctl(false);
      }
    },
  };
}
