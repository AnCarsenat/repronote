import { createWriteStream, mkdirSync, renameSync, statSync, type WriteStream } from "node:fs";
import { format } from "node:util";
import { DATA_DIR } from "./config.ts";

/**
 * Keeps what the server prints (console.log/warn/error) in
 * DATA_DIR/logs/repronote.log as well, so a login or sync problem can be
 * understood afterwards: the desktop app, Android and a server started in the
 * background have no terminal. Local only (never sent anywhere), mode 0600,
 * capped: past 1 MB the file becomes repronote.1.log (the previous one is dropped).
 *
 * What gets logged must stay free of secrets (passwords, cookies, tokens) and
 * of personal data beyond what's needed (see AGENTS.md).
 */
const DIR = `${DATA_DIR}logs/`;
const FILE = `${DIR}repronote.log`;
const MAX_BYTES = 1024 * 1024;

let stream: WriteStream | null = null;
let size = 0;

function open(): WriteStream | null {
  try {
    mkdirSync(DIR, { recursive: true, mode: 0o700 });
    try {
      size = statSync(FILE).size;
    } catch {
      size = 0;
    }
    const s = createWriteStream(FILE, { flags: "a", mode: 0o600 });
    s.on("error", () => (stream = null)); // disk full, folder removed…: stop logging to file, keep running
    return s;
  } catch {
    return null;
  }
}

function write(level: string, args: unknown[]): void {
  if (!stream) return;
  const line = `${new Date().toISOString()} ${level} ${format(...args)}\n`;
  if (size + line.length > MAX_BYTES) {
    stream.end();
    try {
      renameSync(FILE, `${DIR}repronote.1.log`);
    } catch {}
    stream = open();
    if (!stream) return;
  }
  size += Buffer.byteLength(line);
  stream.write(line);
}

let installed = false;
/** Copies console output to the log file from now on (idempotent). */
export function logToFile(): void {
  if (installed) return;
  installed = true;
  stream = open();
  for (const [name, level] of [["log", "info"], ["warn", "warn"], ["error", "error"]] as const) {
    const original = console[name].bind(console);
    console[name] = (...args: unknown[]) => {
      original(...args);
      write(level, args);
    };
  }
  console.log(`[log] repronote started, log file: ${FILE}`);
}
