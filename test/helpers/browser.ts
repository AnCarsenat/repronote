// Chromium for UI tests: CHROMIUM_PATH, or the usual places (Linux, CI runners).
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";

const CANDIDATES = [process.env.CHROMIUM_PATH, "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"];

export function launch() {
  const executablePath = CANDIDATES.find((p) => p && existsSync(p));
  if (!executablePath) throw new Error("No Chromium found: set CHROMIUM_PATH.");
  return chromium.launch({ executablePath });
}

/**
 * Text that can't be read: its colour against what is really behind it (the
 * first opaque background up the tree, blended) is under `min` (WCAG contrast
 * ratio). Runs in the page. Skips text over images or gradients.
 */
export const lowContrast = (min: number) => {
  // "rgb(1, 2, 3)", "rgba(…, 0.5)", or "color(srgb 0.1 0.2 0.3 / 0.5)" (color-mix results): 0–1 channels there.
  const rgba = (s: string) => {
    const n = (s.match(/[\d.]+/g) ?? []).map(Number);
    const c = s.startsWith("color(") ? n.slice(0, 3).map((v) => v * 255).concat(n.slice(3)) : n;
    return c.concat([1]).slice(0, 4);
  };
  const blend = (top: number[], bottom: number[]) => [0, 1, 2].map((i) => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1);
  const lum = (c: number[]) => {
    const [r, g, b] = c.slice(0, 3).map((v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: number[], b: number[]) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const background = (el: Element | null): number[] | null => {
    const layers: number[][] = [];
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.backgroundImage !== "none") return null; // image or gradient: can't tell
      const c = rgba(cs.backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] >= 1) break;
    }
    let out = [255, 255, 255, 1];
    if (layers.at(-1)?.[3] !== 1) out = rgba(getComputedStyle(document.body).backgroundColor);
    for (const l of layers.reverse()) out = blend(l, out);
    return out;
  };
  const bad: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set<Element>();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || seen.has(el) || !n.textContent?.trim()) continue;
    seen.add(el);
    const cs = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height || cs.visibility === "hidden" || Number(cs.opacity) < 0.3 || el.closest("[disabled], [aria-hidden=true], option, .md-mark, svg")) continue;
    const bg = background(el);
    if (!bg) continue;
    const fg = rgba(cs.color);
    if (fg[3] < 0.1) continue; // transparent on purpose (a marker drawn another way, e.g. the editor's list dash)
    const r = ratio(blend(fg, bg), bg);
    if (r < min) bad.push(`${r.toFixed(2)} « ${n.textContent.trim().slice(0, 40)} » <${el.tagName.toLowerCase()} class="${el.className}">`);
  }
  return bad;
};
