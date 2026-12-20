// Every page on demo data, desktop and phone, light and dark: no errors, nothing
// wider than the screen, and text readable on what is behind it. This last one
// catches what CSS mistakes do (0.11: unread news became purple, unreadable).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startInstance, type Instance } from "./helpers/instances.ts";
import { launch, lowContrast } from "./helpers/browser.ts";

const ROUTES = ["home", "edt", "devoirs", "notes", "stats", "amis", "plugins", "plugins/edt-partage", "plugins/calculateurs", "contenus", "carnet", "infos", "documents", "donnees", "settings", "recherche"];
/** WCAG: 4.5 for body text, 3 for large text and UI. 3 here: below it, text really can't be read. */
const MIN_CONTRAST = 3;

let app: Instance;
let browser: Awaited<ReturnType<typeof launch>>;
before(async () => {
  app = await startInstance();
  browser = await launch();
});
after(async () => {
  await browser?.close();
  app?.stop();
});

test("search: the box is ready to type in, every time the page opens", async () => {
  const page = await browser.newPage();
  await page.addInitScript(() => localStorage.setItem("repronote:update-window-seen", "9.9.9"));
  for (const from of ["notes", "devoirs"]) {
    await page.goto(`${app.base}/#/${from}`);
    await page.waitForTimeout(400);
    await page.keyboard.press("/");
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.activeElement?.id), "search-q", `from ${from}`);
    await page.keyboard.type("reunion parents", { delay: 20 });
    await page.waitForTimeout(200);
    assert.equal(await page.inputValue("#search-q"), "reunion parents"); // every letter, not just the first
    assert.ok((await page.locator(".search-kind").count()) > 0);
  }
  await page.close();
});

for (const theme of ["light", "dark"]) {
  for (const [width, mobile] of [[1360, false], [390, true]] as const) {
    test(`all pages, ${width}px, ${theme}`, async () => {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, isMobile: mobile, hasTouch: mobile });
      await ctx.route(/^https?:\/\/(?!localhost)/, (r) => r.abort()); // offline: no GitHub, no extension sites
      await ctx.addInitScript((t) => {
        localStorage.setItem("repronote:update-window-seen", "9.9.9");
        localStorage.setItem("repronote:settings", JSON.stringify({ theme: t }));
      }, theme);
      const page = await ctx.newPage();
      const problems: string[] = [];
      page.on("pageerror", (e) => problems.push(`error: ${e.message}`));
      for (const route of ROUTES) {
        await page.goto(`${app.base}/#/${route}`);
        await page.waitForTimeout(500);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        if (overflow > 2) problems.push(`${route}: ${overflow}px wider than the screen`);
        for (const b of await page.evaluate(lowContrast, MIN_CONTRAST)) problems.push(`${route}: low contrast ${b}`);
        // Touch screens can't hover: nothing may stay invisible until hovered (« ＋ Note perso » once did).
        if (mobile) {
          const hidden = await page.$$eval(".pnote-add, .chat-more", (l) => l.filter((e) => e.getBoundingClientRect().width && Number(getComputedStyle(e).opacity) < 0.3).length);
          if (hidden) problems.push(`${route}: ${hidden} control(s) invisible on a touch screen`);
        }
      }
      await ctx.close();
      assert.deepEqual(problems, []);
    });
  }
}
