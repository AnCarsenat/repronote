// The gauntlet: every automatic check, in order, stopping at the first that
// fails. Part of the contribution loop (CONTRIBUTING.md): run it, fix what
// fails, run it again from the start, until it passes; then review.
//
//   npm run gauntlet              everything (about 2 minutes)
//   npm run gauntlet -- --quick   without the browser and end-to-end tests
//   npm run gauntlet -- --screens also compare every page with main (pictures)
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

const args = new Set(process.argv.slice(2));
const node = process.execPath;
const webFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? webFiles(`${dir}/${e.name}`) : e.name.endsWith(".js") ? [`${dir}/${e.name}`] : []));

const GATES = [
  ["Types (TypeScript)", ["npx", "tsc", "--noEmit"]],
  ["Syntax of the web modules", [node, "--check", ...webFiles("web")], { each: true }],
  ["Server on Node 18 (Android)", [node, "scripts/node18-check.mjs", "build"], { then: [node, "scripts/node18-check.mjs", "run"] }],
  ["Unit tests", [node, "--test", "test/nostr.test.ts", "test/chat.test.ts", "test/payload.test.ts"]],
  ["« Amis » end to end (3 servers, test relay)", [node, "--test", "test/friends.test.ts"], { slow: true }],
  ["Every page: errors, overflow, readable text", [node, "--test", "test/ui.test.ts"], { slow: true }],
  ...(args.has("--screens") ? [["Pages compared with main (informative)", [node, "test/screens.ts", "main"]]] : []),
];

const run = ([cmd, ...rest]) => spawnSync(cmd, rest, { stdio: "inherit" }).status === 0;
const started = Date.now();
for (const [i, [name, command, opts = {}]] of GATES.entries()) {
  if (opts.slow && args.has("--quick")) {
    console.log(`\n— ${i + 1}/${GATES.length} ${name}: skipped (--quick)`);
    continue;
  }
  console.log(`\n▶ ${i + 1}/${GATES.length} ${name}`);
  let ok;
  if (opts.each) ok = command.slice(2).every((f) => run([command[0], command[1], f]));
  else ok = run(command) && (!opts.then || run(opts.then));
  if (!ok) {
    console.error(`\n✖ Failed at « ${name} ». Fix it, then run the gauntlet again from the start.`);
    process.exit(1);
  }
}
console.log(`\n✔ Gauntlet passed in ${Math.round((Date.now() - started) / 1000)} s.${args.has("--quick") ? " (--quick: run it in full before a pull request)" : ""}`);
console.log("Next: the review pass (CONTRIBUTING.md, « 3. Look again »).");
