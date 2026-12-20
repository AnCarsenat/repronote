// Screenshot comparison: every page of this working copy against another git
// ref (default: main), on the same demo data, at the same fixed time, in the
// same browser. Shows what a change really changes on screen, without stored
// reference images (they would differ between computers anyway).
//
//   node test/screens.ts [ref] [--out folder]
//
// Writes <out>/index.html (changed pages first: before, after, differences in
// red) and prints a summary. Exits 0: it informs a review, it doesn't judge.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startInstance } from "./helpers/instances.ts";
import { launch } from "./helpers/browser.ts";

const ROOT = new URL("../", import.meta.url).pathname;
const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const out = resolve(outAt >= 0 ? args[outAt + 1] : join(tmpdir(), "repronote-screens"));
const ref = args.find((a, i) => !a.startsWith("--") && i !== outAt + 1) ?? "main";
const ROUTES = ["home", "edt", "devoirs", "notes", "stats", "amis", "plugins/edt-partage", "infos", "documents", "donnees", "settings"];
const VIEWS = [["desktop", 1360, false], ["phone", 390, true]] as const;
const FIXED = "2026-12-15T10:30:00+01:00";

// The other version, in a temporary git worktree sharing node_modules.
const other = mkdtempSync(join(tmpdir(), "repronote-ref-"));
execFileSync("git", ["worktree", "add", "--detach", other, ref], { cwd: ROOT, stdio: "ignore" });
symlinkSync(join(ROOT, "node_modules"), join(other, "node_modules"));

// Whatever happens next, the temporary copy goes.
const cleanup = () => {
  try {
    execFileSync("git", ["worktree", "remove", "--force", other], { cwd: ROOT, stdio: "ignore" });
  } catch {
    // Its server may still be exiting: delete the folder, then let git forget it.
    rmSync(other, { recursive: true, force: true });
    execFileSync("git", ["worktree", "prune"], { cwd: ROOT, stdio: "ignore" });
  }
};
process.on("exit", cleanup);

const env = { NODE_OPTIONS: `--import=${join(ROOT, "test/helpers/fixed-clock.mjs")}`, REPRONOTE_FIXED_TIME: FIXED, TZ: "Europe/Paris" };
const [before, after] = await Promise.all([startInstance(env, other), startInstance(env)]);
const browser = await launch();
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

async function shoot(base: string, route: string, theme: string, width: number, mobile: boolean) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: mobile, hasTouch: mobile, timezoneId: "Europe/Paris", locale: "fr-FR" });
  await ctx.route(/^https?:\/\/(?!localhost)/, (r) => r.abort());
  await ctx.addInitScript(({ t, start }) => {
    localStorage.setItem("repronote:update-window-seen", "9.9.9");
    localStorage.setItem("repronote:settings", JSON.stringify({ theme: t, motion: "reduce" }));
    const shift = Date.parse(start) - Date.now();
    const Real = Date;
    // @ts-ignore same fixed clock in the page
    globalThis.Date = class extends Real { constructor(...a: any[]) { super(...(a.length ? a : [Real.now() + shift])); } static now() { return Real.now() + shift; } };
  }, { t: theme, start: FIXED });
  const page = await ctx.newPage();
  await page.goto(`${base}/#/${route}`);
  await page.waitForTimeout(700);
  // Differs on every run, not a change: the test server's port and data folder.
  await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      n.textContent = n.textContent!.replace(/(localhost|127\.0\.0\.1):\d+/g, "$1:4173").replace(/repronote-test-\w+/g, "repronote-test-demo");
    }
  });
  const png = await page.screenshot({ fullPage: true, animations: "disabled", caret: "hide" });
  await ctx.close();
  return png;
}

/** Share of differing pixels, and a picture of them (in red), computed in the browser. */
async function compare(a: Buffer, b: Buffer) {
  const page = await browser.newPage();
  const result = await page.evaluate(async ([x, y]) => {
    const load = async (b64: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const [i, j] = await Promise.all([load(x), load(y)]);
    const w = Math.max(i.width, j.width), h = Math.max(i.height, j.height);
    const read = (img: ImageBitmap) => {
      const c = new OffscreenCanvas(w, h).getContext("2d")!;
      c.drawImage(img, 0, 0);
      return c.getImageData(0, 0, w, h).data;
    };
    const [p, q] = [read(i), read(j)];
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(j, 0, 0);
    const img = ctx.getImageData(0, 0, w, h);
    let changed = 0;
    for (let k = 0; k < p.length; k += 4) {
      const d = Math.abs(p[k] - q[k]) + Math.abs(p[k + 1] - q[k + 1]) + Math.abs(p[k + 2] - q[k + 2]);
      if (d > 30) {
        changed++;
        img.data.set([255, 0, 0, 255], k);
      } else img.data[k + 3] = 60; // unchanged: faded
    }
    ctx.putImageData(img, 0, 0);
    const blob = await canvas.convertToBlob();
    const diff = await new Promise<string>((done) => {
      const reader = new FileReader();
      reader.onload = () => done(String(reader.result).split(",")[1]);
      reader.readAsDataURL(blob);
    });
    return { pixels: changed, share: changed / (w * h), size: i.width !== j.width || i.height !== j.height, diff };
  }, [a.toString("base64"), b.toString("base64")]);
  await page.close();
  return result;
}

const NOISE_PIXELS = 40;
const rows: { name: string; share: number; size: boolean; differs: boolean }[] = [];
for (const route of ROUTES) {
  for (const theme of ["light", "dark"]) {
    for (const [label, width, mobile] of VIEWS) {
      const name = `${route.replace("/", "-")}_${label}_${theme}`;
      const [a, b] = [await shoot(before.base, route, theme, width, mobile), await shoot(after.base, route, theme, width, mobile)];
      const { pixels, share, size, diff } = await compare(a, b);
      // A few stray pixels are font smoothing, not a change (one changed word is hundreds).
      const differs = size || pixels > NOISE_PIXELS;
      if (differs) {
        writeFileSync(join(out, `${name}.before.png`), a);
        writeFileSync(join(out, `${name}.after.png`), b);
        writeFileSync(join(out, `${name}.diff.png`), Buffer.from(diff, "base64"));
      }
      rows.push({ name, share, size, differs });
    }
  }
}
await browser.close();
before.stop();
after.stop();
cleanup();

const changed = rows.filter((r) => r.differs).sort((x, y) => y.share - x.share);
const pct = (r: (typeof rows)[0]) => `${(r.share * 100).toFixed(2)} %${r.size ? ", size changed" : ""}`;
writeFileSync(join(out, "index.html"), `<!doctype html><meta charset="utf-8"><title>Screens vs ${ref}</title>
<style>body{font:14px system-ui;margin:16px}figure{display:inline-block;margin:4px;vertical-align:top}img{max-width:420px;border:1px solid #ccc}</style>
<h1>${changed.length} of ${rows.length} screens differ from ${ref}</h1>
${changed.map((r) => `<h2>${r.name} — ${pct(r)}</h2>${["before", "after", "diff"].map((k) => `<figure><figcaption>${k}</figcaption><a href="${r.name}.${k}.png"><img src="${r.name}.${k}.png"></a></figure>`).join("")}`).join("\n")}`);
console.log(`${changed.length} of ${rows.length} screens differ from ${ref}${changed.length ? ":" : "."}`);
for (const r of changed) console.log(`  ${r.name}: ${pct(r)}`);
console.log(`Report: ${join(out, "index.html")}`);
