import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * « Démarrer avec la session »: start repronote when the user logs in, so
 * notifications and webhooks keep working without opening it by hand.
 *
 * Each shell registers how it does it (setAutostart): the desktop app uses
 * Electron's login items or a ~/.config/autostart entry (src/electron/autostart.ts);
 * the standalone server on Linux uses a systemd user service (below), the same
 * one install-linux.sh --autostart creates. Elsewhere the setting is hidden.
 */
export type Autostart = {
  /** Is it on now? (cheap: called for every /api/state) */
  enabled(): boolean;
  set(on: boolean): Promise<void>;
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

/** The systemd version for the standalone server, or null where it can't work (no systemd, not Linux). */
export function systemdAutostart(): Autostart | null {
  if (process.platform !== "linux") return null;
  if (spawnSync("systemctl", ["--user", "--version"], { stdio: "ignore", timeout: 5_000 }).status !== 0) return null;
  return {
    label: "Démarre le serveur repronote quand vous ouvrez votre session (notifications et webhooks même navigateur fermé).",
    enabled: () => existsSync(enabledLink()),
    async set(on) {
      if (on) {
        const ours = !existsSync(unitPath()) || readFileSync(unitPath(), "utf8").startsWith(MARKER);
        if (ours) {
          await mkdir(join(configHome(), "systemd", "user"), { recursive: true });
          await writeFile(unitPath(), unitText());
          systemctl("daemon-reload");
        }
        // Not --now: this server is already running and holds the port; next login, systemd starts it.
        systemctl("enable", UNIT_NAME);
      } else {
        // Not --now either: turning it off must not stop the server the user is looking at.
        systemctl("disable", UNIT_NAME);
      }
    },
  };
}
