// « Menu de la cantine »: the canteen menu from a Cant'Hoche site (canthoche.fr
// for the Cité scolaire Hoche; the same app runs for other schools), read from
// its open-data JSON (/api/menus, licence: free reuse citing the source).
//
// Why not a « Page web » embed: canthoche.fr forbids being framed by other
// sites (CSP frame-ancestors). Its JSON is public (Access-Control-Allow-Origin: *),
// so the browser reads it directly: no cookie, no referrer, nothing about the
// student is sent. The last answer is kept in localStorage for offline use.
import { h, emptyState, startOfDay, addDays, formatDay, DAY } from "../lib.js";

const DEFAULT_SITE = "https://canthoche.fr";
const CACHE_KEY = "repronote:canteen";
/** Menus change at most a few times a day: ask the site at most this often. */
const REFRESH_MS = 60 * 60_000;
/** After a failure (offline, site busy), wait this long before asking again: not at every re-render. */
const RETRY_MS = 10 * 60_000;
const TIMEOUT_MS = 10_000;
const HTTP_TOO_MANY_REQUESTS = 429;
/** After this hour, today's lunch is over: show the next day (dinner: later). */
const LUNCH_OVER_HOUR = 14;
const DINNER_OVER_HOUR = 20;

const MEALS = { dejeuner: "Déjeuner", diner: "Dîner" };
const COURSES = [
  ["entrees", "Entrées"],
  ["plats", "Plats"],
  ["accompagnements", "Accompagnements"],
  ["laitages", "Laitages"],
  ["desserts", "Desserts"],
];
/** Labels worth a tag, shortened (the full name is the tooltip). */
const LABEL_TAGS = { vegetarien: "végé", bio: "bio", fait_maison: "maison", qualite: "label", origine: "France" };

// ---- Fetching (one request per site per hour, shared by every card) ----

const loaded = new Map(); // site origin -> { at, data, error }
const inFlight = new Map(); // site origin -> Promise
const redraws = new Map(); // widget id -> draw()

function readCache(origin) {
  try {
    const all = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}");
    return all[origin] ?? null;
  } catch {
    return null;
  }
}
function writeCache(origin, entry) {
  try {
    const all = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}");
    all[origin] = entry;
    localStorage.setItem(CACHE_KEY, JSON.stringify(all));
  } catch {
    // storage full or blocked: it will just be fetched again
  }
}

/** The site's origin, or null if it isn't an https address. */
function siteOrigin(input) {
  const text = String(input ?? "").trim() || DEFAULT_SITE;
  try {
    const url = new URL(/^[a-z][\w+.-]*:/i.test(text) ? text : `https://${text}`);
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

function load(origin) {
  const entry = loaded.get(origin) ?? readCache(origin);
  if (entry) loaded.set(origin, entry);
  const fresh = entry && Date.now() - entry.at < (entry.error ? RETRY_MS : REFRESH_MS);
  if (fresh || inFlight.has(origin)) return;
  const p = fetch(`${origin}/api/menus`, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(TIMEOUT_MS) })
    .then((res) => {
      if (res.status === HTTP_TOO_MANY_REQUESTS) throw new Error("le site est très demandé, nouvel essai dans quelques minutes");
      if (!res.ok) throw new Error(`le site répond ${res.status}`);
      return res.json();
    })
    .then((data) => {
      if (!Array.isArray(data?.semaines)) throw new Error("réponse inattendue");
      const next = { at: Date.now(), data };
      loaded.set(origin, next);
      writeCache(origin, next);
    })
    .catch((err) => {
      // Keep the last menus we had; remember the error to say we're offline.
      const prev = loaded.get(origin);
      loaded.set(origin, { at: Date.now(), data: prev?.data ?? null, error: err.name === "TimeoutError" ? "pas de réponse" : err.message });
    })
    .finally(() => {
      inFlight.delete(origin);
      for (const draw of redraws.values()) draw();
    });
  inFlight.set(origin, p);
}

// ---- Reading the menus ----

/** "2026-12-07" as a local date (not UTC midnight). */
function parseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ""));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/** Days that have the meal(s) asked for: [{ day: Date, meals: { dejeuner?, diner? } }]. */
function menuDays(data, which) {
  const wanted = which === "both" ? ["dejeuner", "diner"] : [which];
  const days = [];
  for (const week of data?.semaines ?? []) {
    if (week?.publiee === false) continue;
    for (const d of week?.jours ?? []) {
      const day = parseDay(d?.date);
      const meals = Object.fromEntries(wanted.filter((m) => d?.[m] && typeof d[m] === "object").map((m) => [m, d[m]]));
      if (day && Object.keys(meals).length) days.push({ day, meals, page: week.page });
    }
  }
  return days.sort((a, b) => a.day - b.day);
}

/** Today until the meal is over, then the next day with a menu. */
function defaultDay(days, which, now) {
  const overHour = which === "dejeuner" ? LUNCH_OVER_HOUR : DINNER_OVER_HOUR;
  const from = now.getHours() >= overHour ? addDays(startOfDay(now), 1) : startOfDay(now);
  return (days.find((d) => d.day >= from) ?? days.at(-1))?.day ?? null;
}

const safeColor = (c) => (/^#[0-9a-f]{6}$/i.test(String(c ?? "")) ? c : null);

function dish(d, showLabels) {
  const color = safeColor(d?.couleur);
  const tags = showLabels
    ? (d?.labels ?? []).filter((l) => LABEL_TAGS[l?.type]).map((l) => h("span", { class: "tag canteen-tag", title: String(l.nom ?? "") }, LABEL_TAGS[l.type]))
    : [];
  return h("li", { class: "canteen-dish" },
    // The colour is the site's nutrition code; the category is in the tooltip (colour-blind mode).
    color ? h("span", { class: "canteen-dot", style: { background: color }, title: String(d?.categorie_nutritionnelle ?? "") }) : null,
    h("span", {}, String(d?.nom ?? "")),
    tags);
}

function mealBlock(key, meal, settings, showTitle) {
  const rows = COURSES.filter(([k]) => Array.isArray(meal?.[k]) && meal[k].length);
  return h("div", { class: "canteen-meal" },
    showTitle ? h("h3", {}, MEALS[key]) : null,
    rows.length
      ? h("dl", { class: "canteen-courses" },
          rows.map(([k, label]) => [
            h("dt", { class: "muted small" }, label),
            h("dd", {}, h("ul", { class: "canteen-dishes" }, meal[k].map((d) => dish(d, settings.showLabels)))),
          ]))
      : emptyState("Pas de menu."));
}

function dayTitle(day, now) {
  const diff = Math.round((startOfDay(day) - startOfDay(now)) / DAY);
  const label = formatDay(day);
  if (diff === 0) return `Aujourd'hui · ${label}`;
  if (diff === 1) return `Demain · ${label}`;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function sourceLine(origin, data, entry) {
  const host = new URL(origin).hostname;
  return h("p", { class: "muted small canteen-source" },
    entry.error ? h("span", { class: "tag warn" }, `Hors ligne (${entry.error})`) : null,
    entry.error ? " " : null,
    "Source : ",
    h("a", { href: origin, target: "_blank", rel: "noreferrer noopener" }, host),
    data?.avertissement ? ` · ${String(data.avertissement)}` : "");
}

const browsed = new Map(); // widget id -> { day: ms, base: ms }

export default {
  type: "canteen",
  title: "Menu de la cantine",
  description: "Le menu du jour de la cantine (sites Cant'Hoche, comme canthoche.fr pour la Cité scolaire Hoche).",
  needs: [],
  defaults: { site: DEFAULT_SITE, meal: "dejeuner", showLabels: true },
  settings: [
    { key: "meal", label: "Repas", type: "select", options: [
      { value: "dejeuner", label: "Déjeuner" },
      { value: "diner", label: "Dîner (internat)" },
      { value: "both", label: "Déjeuner et dîner" },
    ] },
    { key: "showLabels", label: "Afficher les labels (végé, bio, fait maison…)", type: "boolean" },
    { key: "site", label: "Site des menus (Cant'Hoche)", type: "text", max: 200, placeholder: DEFAULT_SITE },
  ],

  render(_data, settings, ctx) {
    const id = ctx?.id ?? "preview";
    const origin = siteOrigin(settings.site);
    if (!origin) return emptyState("L'adresse du site des menus doit commencer par https://.");
    const box = h("div", { class: "canteen" });

    const draw = () => {
      const entry = loaded.get(origin);
      if (!entry?.data) {
        box.replaceChildren(entry?.error ? emptyState(`Menus indisponibles : ${entry.error}.`) : emptyState("Chargement du menu…"));
        return;
      }
      const now = new Date();
      const days = menuDays(entry.data, settings.meal);
      const base = defaultDay(days, settings.meal, now)?.getTime();
      if (base === undefined) {
        box.replaceChildren(emptyState("Pas de menu publié pour l'instant."), sourceLine(origin, entry.data, entry));
        return;
      }
      const picked = browsed.get(id);
      const shown = days.find((d) => d.day.getTime() === (picked?.base === base ? picked.day : base)) ?? days.find((d) => d.day.getTime() === base);
      const i = days.indexOf(shown);
      const go = (d) => {
        if (d.day.getTime() === base) browsed.delete(id);
        else browsed.set(id, { day: d.day.getTime(), base });
        draw();
      };
      const keys = Object.keys(shown.meals);
      box.replaceChildren(
        h("div", { class: "day-nav" },
          h("button", { type: "button", class: "icon-btn", disabled: i <= 0, "aria-label": "Menu précédent", onclick: () => go(days[i - 1]) }, "‹"),
          h("p", { class: "day" }, dayTitle(shown.day, now)),
          h("button", { type: "button", class: "icon-btn", disabled: i >= days.length - 1, "aria-label": "Menu suivant", onclick: () => go(days[i + 1]) }, "›"),
        ),
        // replaceChildren needs nodes, not an array (see AGENTS.md).
        ...keys.map((k) => mealBlock(k, shown.meals[k], settings, keys.length > 1 || settings.meal === "both")),
        sourceLine(origin, entry.data, entry),
      );
    };
    redraws.set(id, () => box.isConnected && draw());
    load(origin);
    draw();
    return box;
  },
};
