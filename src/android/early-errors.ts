// Imported first by main.ts, so it is in place before any other module runs.
//
// On Android, Node's output reaches logcat through a pipe that a native thread
// copies, and an uncaught error makes Node call exit() at once: the process
// (and the copy thread) die before the message is copied, so a broken start
// left no trace at all. Here the error is written synchronously, and Node
// waits a moment before exiting so logcat gets it.
import { writeSync } from "node:fs";

// First line of our code to run: if logcat never shows it, Node failed while
// loading the bundle (parse or link error), before any of our code.
writeSync(1, `[android] script running on Node ${process.version}\n`);

let exiting = false;

export function fatal(error: unknown): void {
  const text = error instanceof Error ? (error.stack ?? String(error)) : String(error);
  try {
    writeSync(2, `[android] fatal error: ${text}\n`);
  } catch {}
  if (exiting) return;
  exiting = true;
  setTimeout(() => process.exit(1), 3000);
}

process.on("uncaughtException", fatal);
process.on("unhandledRejection", fatal);
