// Checks that the server still starts on Node 18, the runtime of the Android app
// (nodejs-mobile). On the phone a startup error is lost (the app just dies), so
// CI runs the same code on a real Node 18 with fake data, where the error shows.
//
//   node scripts/node18-check.mjs build   (any Node ≥ 24: bundle for node18 + demo data)
//   node scripts/node18-check.mjs run     (on Node 18: start it, wait for /api/state)
import { spawn, execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = join(process.env.RUNNER_TEMP || tmpdir(), "repronote-node18");
const bundle = join(dir, "server.mjs");
const data = join(dir, "data");
const PORT = "4199";

if (process.argv[2] === "build") {
  const { build } = await import("esbuild");
  await build({
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node18",
    entryPoints: ["src/serve.ts"],
    outfile: bundle,
    // Same banner and externals as scripts/build.mjs.
    banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
    external: ["playwright-core", "electron"],
    define: { __REPRONOTE_VERSION__: '"0.0.0-check"', __REPRONOTE_CHANNEL__: '"dev"' },
    logLevel: "warning",
  });
  // nodejs-mobile's Node 18 can't load a bundle containing a regex *literal*
  // with a Unicode property escape (\p{…}): the whole file fails to parse on the
  // phone, while desktop Node 18 is fine. Inside strings (new RegExp) it's OK.
  const { readFileSync } = await import("node:fs");
  const literal = /(?<!\\)\\[pP]\{/;
  const bad = readFileSync(bundle, "utf8").split("\n").map((line, i) => [i + 1, line]).filter(([, line]) => literal.test(line));
  if (bad.length) {
    for (const [n, line] of bad) console.error(`server.mjs:${n}: ${line.trim().slice(0, 160)}`);
    console.error("Regex literal with \\p{…}: breaks the Android app. Spell the characters out.");
    process.exit(1);
  }
  execFileSync(process.execPath, ["scripts/demo-data.mjs", data], { stdio: "inherit" });
  console.log(`Bundle and demo data ready in ${dir}`);
} else if (process.argv[2] === "run") {
  console.log(`Node ${process.version}`);
  const child = spawn(process.execPath, [bundle], {
    env: { ...process.env, REPRONOTE_DATA_DIR: data, PORT },
    stdio: "inherit",
  });
  let exited = null;
  child.on("exit", (code) => (exited = code));
  let ok = false;
  for (let i = 0; i < 40 && exited === null && !ok; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/state`);
      ok = res.ok && typeof (await res.json()).version === "object";
    } catch {}
  }
  child.kill();
  if (!ok) {
    console.error(exited === null ? "The server did not answer in 20 s." : `The server exited with code ${exited}.`);
    process.exit(1);
  }
  console.log("The server starts and answers on Node 18.");
} else {
  console.error("Usage: node scripts/node18-check.mjs build|run");
  process.exit(2);
}
