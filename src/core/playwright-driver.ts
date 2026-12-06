import { mkdir, writeFile } from "node:fs/promises";
import type { BrowserContext } from "playwright-core";
import type { BrowserDriver, DriverPage } from "./browser-driver.ts";
import { loadSessionCookies, saveSessionCookies } from "./session-cookies.ts";

/**
 * Playwright + the system's Chromium, with a persistent profile.
 *
 * Chromium allows one process per profile folder, so pages opened at the same
 * time (a background login while the e-mail search keeps the webmail open)
 * share one browser. A browser is either hidden or shown: a page asking for the
 * other mode while one is open gets a clear error instead of Chromium's
 * "ProcessSingleton" failure. The browser closes with its last page.
 */
type Shared = { context: Promise<BrowserContext>; interactive: boolean; pages: number };
const shared = new Map<string, Shared>();
/** Browsers still closing: the next one on the same profile waits for them. */
const closing = new Map<string, Promise<void>>();

async function launch(profileDir: string, interactive: boolean): Promise<BrowserContext> {
  const { chromium } = await import("playwright-core");
  await closing.get(profileDir);
  await mkdir(profileDir, { recursive: true, mode: 0o700 });
  const context = await chromium.launchPersistentContext(profileDir, {
    headless: !interactive,
    executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium",
    viewport: interactive ? null : { width: 420, height: 900 },
  });
  // The ENT's session cookies from the last run (a closed browser forgets them).
  const saved = await loadSessionCookies();
  if (saved.length) {
    const present = new Set((await context.cookies()).map((c) => `${c.domain}|${c.path}|${c.name}`));
    await context.addCookies(saved.filter((c) => !present.has(`${c.domain}|${c.path}|${c.name}`))).catch((err) =>
      console.error(`[login] could not restore ENT session cookies: ${err instanceof Error ? err.message : err}`));
  }
  return context;
}

/** Saves the ENT session cookies, then closes the browser. */
async function shutdown(context: BrowserContext): Promise<void> {
  try {
    const session = (await context.cookies()).filter((c) => c.expires === -1);
    await saveSessionCookies(session.map(({ name, value, domain, path, secure, httpOnly, sameSite }) => ({ name, value, domain, path, secure, httpOnly, sameSite })));
  } catch {
    // Browser already gone (window closed by the user): keep the last saved ones.
  }
  await context.close().catch(() => {});
}

export const playwrightDriver: BrowserDriver = {
  async openPage({ interactive, profileDir }) {
    let entry = shared.get(profileDir);
    if (entry && entry.interactive !== interactive) {
      throw new Error("Le navigateur de connexion est déjà ouvert pour autre chose : réessayez dans un instant.");
    }
    const fresh = !entry;
    if (!entry) {
      entry = { context: launch(profileDir, interactive), interactive, pages: 0 };
      shared.set(profileDir, entry);
      entry.context.catch(() => shared.get(profileDir) === entry && shared.delete(profileDir));
    }
    entry.pages++;
    let context: BrowserContext;
    try {
      context = await entry.context;
    } catch (err) {
      entry.pages--;
      throw err;
    }
    const mine = entry;
    // The user closed the window: the next page starts a new browser.
    context.once("close", () => shared.get(profileDir) === mine && shared.delete(profileDir));

    const page = await context.newPage();
    // A restored profile may reopen old tabs: only in a browser we just started.
    if (fresh) for (const other of context.pages()) if (other !== page) await other.close().catch(() => {});
    const submittedOn = new Set<string>();
    let released = false;

    const driverPage: DriverPage = {
      async goto(url) {
        await page.goto(url);
      },
      url: () => page.url(),
      evaluate: (fn, arg) => page.evaluate(fn as any, arg as any),
      onRequest: (cb) => page.on("request", (req) => cb(req.url())),
      onRequestFailed: (cb) => page.on("requestfailed", (req) => cb(req.url(), req.failure()?.errorText ?? "")),
      onResponse: (cb) =>
        page.on("response", (res) =>
          cb({
            url: res.url(),
            isDocument: res.request().resourceType() === "document",
            status: res.status(),
            text: () => res.text(),
          }),
        ),
      onClose: (cb) => page.on("close", cb),
      async clearOriginData(origin) {
        const cdp = await context.newCDPSession(page);
        await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
        await cdp.detach();
      },
      /**
       * On the ENT login page, Chromium fills in the saved username/password but
       * nothing submits. Chromium hides autofilled values from page scripts until a
       * real interaction, so we look for `:-webkit-autofill` and press Enter (once
       * per page URL, so a wrong saved password can't loop).
       */
      async submitAutofilledLogin() {
        const url = page.url();
        if (url.includes("index-education.net") || submittedOn.has(url)) return false;
        const password = page.locator("input[type=password]:-webkit-autofill").first();
        if ((await password.count()) === 0 || !(await password.isVisible())) return false;
        submittedOn.add(url);
        await password.press("Enter");
        return true;
      },
      async screenshot(path) {
        await writeFile(path, await page.screenshot({ fullPage: true }));
      },
      async close() {
        if (released) return;
        released = true;
        await page.close().catch(() => {});
        if (--mine.pages > 0) return;
        if (shared.get(profileDir) === mine) shared.delete(profileDir);
        const done = shutdown(context);
        closing.set(profileDir, done);
        await done;
        if (closing.get(profileDir) === done) closing.delete(profileDir);
      },
    };
    return driverPage;
  },
};
