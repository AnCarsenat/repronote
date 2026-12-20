// Real repronote servers on demo data (scripts/demo-data.mjs), each in its own
// temporary folder and on a free port, for tests that need several people.
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = new URL("../../", import.meta.url).pathname;

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as any).port;
      s.close(() => resolve(port));
    });
  });

export type Instance = {
  base: string;
  call: (path: string, method?: string, body?: unknown) => Promise<any>;
  stop: () => void;
};

/** `root`: another copy of the code (screens.ts compares two versions). */
export async function startInstance(env: Record<string, string> = {}, root = ROOT): Promise<Instance> {
  const dir = mkdtempSync(join(tmpdir(), "repronote-test-"));
  execFileSync(process.execPath, [join(root, "scripts/demo-data.mjs"), dir], { stdio: "ignore", env: { ...process.env, ...env } });
  const port = await freePort();
  const child: ChildProcess = spawn(process.execPath, [join(root, "src/serve.ts")], {
    env: { ...process.env, ...env, REPRONOTE_DATA_DIR: dir, PORT: String(port) },
    stdio: "ignore",
  });
  const base = `http://localhost:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/state`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    base,
    // Same-origin, as the UI does (the server refuses cross-site writes).
    async call(path, method = "GET", body) {
      const r = await fetch(base + path, { method, headers: { "content-type": "application/json", origin: base }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, ...(await r.json().catch(() => ({}))) };
    },
    stop() {
      child.kill();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
