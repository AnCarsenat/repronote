import { h, formatAgo, takeKept } from "./lib.js";
import { store, subscribe, refresh, syncNow, relogin, data } from "./state.js";
import { subscribe as onSettings, orderedViews, isTabHidden, startView } from "./settings.js";
import home from "./views/home.js";
import timetable from "./views/timetable.js";
import homework from "./views/homework.js";
import grades from "./views/grades.js";
import plugins, { currentPlugin } from "./views/plugins.js";
import resources from "./views/resources.js";
import notebook from "./views/notebook.js";
import news from "./views/news.js";
import documents from "./views/documents.js";
import account from "./views/account.js";
import friends from "./views/friends.js";
import search from "./views/search.js";
import stats from "./views/stats.js";
import settings, { setViews } from "./views/settings.js";
import welcome from "./views/welcome.js";
import "./notifications.js";
import { caretOffset, setCaret } from "./md-editor.js";
import { updateBanner, watchUpdate } from "./updates.js";

const views = [home, timetable, homework, grades, stats, friends, plugins, resources, notebook, news, documents, account, settings, search];
setViews(() => views);
const $ = (id) => document.getElementById(id);

// Old links: the calculators moved into Plugins.
if (location.hash === "#/simulateurs") history.replaceState(null, "", "#/plugins/calculateurs");

// Hidden tabs still open from their URL; no hash = the chosen start page.
// "#/plugins/<id>" belongs to the Plugins view.
const currentView = () =>
  views.find((v) => location.hash === `#/${v.id}` || location.hash.startsWith(`#/${v.id}/`)) ??
  (location.hash.length > 2 ? home : startView(views));

function renderHeader() {
  const user = store.state?.data?.user?.data;
  $("who").textContent = user?.name ?? "Pronote";
  $("sub").textContent = user ? [user.className, user.establishment].filter(Boolean).join(" · ") : "";

  const view = currentView();
  // Réglages has its own ⚙ button in the top bar.
  renderNav(orderedViews(views).filter((v) => v !== settings && !v.noTab && (!isTabHidden(v.id) || v === view)), view);

  const s = store.state;
  const syncing = store.busy === "sync" || s?.syncing;
  // On a phone only the ⟳ shows (style.css): the name, ⟳, 🔎 and ⚙ fit on one line.
  const syncBtn = h("button", { type: "button", class: `secondary small-btn sync-btn ${syncing ? "spinning" : ""}`, disabled: Boolean(store.busy), onclick: syncNow,
    "aria-label": syncing ? "Synchronisation en cours" : "Actualiser", title: "Actualiser" },
    h("span", { class: "sync-label" }, syncing ? "Synchronisation…" : "Actualiser"), h("span", { class: "sync-icon", "aria-hidden": "true" }, "⟳"));
  $("status").replaceChildren(...[
    h("span", { class: `dot ${s?.lastSync?.ok === false || store.serverDown ? "bad" : "ok"}` }),
    h("span", { class: "muted small" }, `Synchro ${formatAgo(s?.lastSuccessfulSync)}${s?.pending ? ` · ${s.pending} action(s) en attente` : ""}`),
    syncBtn,
    s?.pronoteURL ? h("a", { class: "button secondary small-btn", href: `${s.pronoteURL}/eleve.html`, target: "_blank", rel: "noreferrer", title: "Ouvrir Pronote dans le navigateur" }, "Pronote ↗") : null,
    h("a", { href: "#/recherche", class: `icon-btn ${view === search ? "active" : ""}`, title: "Rechercher (touche /)", "aria-label": "Rechercher" }, "🔎"),
    h("a", { href: "#/settings", class: `icon-btn settings-link ${view === settings ? "active" : ""}`, title: "Réglages", "aria-label": "Réglages" }, "⚙"),
  ].filter(Boolean));
}

// ---- Tabs: all on one line, never hidden behind a menu ----
//
// A "Plus" menu cost a click for every tab past the first few. Now every tab
// stays in the row: tighter spacing when they almost fit, then the row
// scrolls sideways (swipe on phones, mouse wheel on computers), with a fade on
// the side where more tabs are. The current tab is always scrolled into view.
let lastActive = null;

function renderNav(tabs, active) {
  const nav = $("nav");
  const scroll = nav.scrollLeft;
  nav.replaceChildren(...tabs.map((v) =>
    h("a", { href: `#/${v.id}`, class: v === active ? "active" : "", "aria-current": v === active ? "page" : false, "data-id": v.id }, v.title, v.badge?.() || null)));
  nav.scrollLeft = scroll; // the minute refresh must not jump the row back
  fitNav();
  if (active !== lastActive) {
    lastActive = active;
    showActiveTab();
  }
}

/** Tighter tabs if that's enough to fit them all; then the edge fades. */
function fitNav() {
  const nav = $("nav");
  nav.classList.remove("tight");
  if (nav.scrollWidth > nav.clientWidth + 1) nav.classList.add("tight");
  updateNavFades();
}

function updateNavFades() {
  const nav = $("nav");
  nav.classList.toggle("fade-start", nav.scrollLeft > 2);
  nav.classList.toggle("fade-end", nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 2);
}

/** Scrolls the row (not the page) so the current tab is fully visible, with a bit of the next one. */
function showActiveTab() {
  const nav = $("nav");
  const a = nav.querySelector("a.active");
  if (!a) return;
  const margin = 40;
  if (a.offsetLeft - margin < nav.scrollLeft) nav.scrollLeft = a.offsetLeft - margin;
  else if (a.offsetLeft + a.offsetWidth + margin > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = a.offsetLeft + a.offsetWidth + margin - nav.clientWidth;
  updateNavFades();
}

{
  const nav = document.getElementById("nav");
  new ResizeObserver(() => fitNav()).observe(nav);
  nav.addEventListener("scroll", updateNavFades, { passive: true });
  // A mouse wheel scrolls vertically: turn it into sideways scrolling over the tabs.
  nav.addEventListener("wheel", (e) => {
    if (nav.scrollWidth <= nav.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    nav.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });
}

function renderBanner() {
  const banner = $("banner");
  const last = store.state?.lastSync;
  const since = formatAgo(store.state?.lastSuccessfulSync);
  let kind = null;
  let content = [];

  if (store.serverDown) {
    kind = "error";
    content = ["Serveur local injoignable. Lancez « npm run serve »."];
  } else if (store.busy === "login") {
    kind = "info";
    content = ["Connexion en cours… Connectez-vous dans la fenêtre qui s'est ouverte."];
  } else if (last && !last.ok && !store.busy) {
    if (last.errorKind === "offline") {
      kind = "warn";
      content = [`Hors ligne. Affichage des données ${since}. Les devoirs cochés seront envoyés au retour de la connexion.`];
    } else if (last.errorKind === "login") {
      kind = "warn";
      content = [
        h("span", {}, `Session ENT expirée (données ${since}). La reconnexion ouvre une fenêtre sur cet ordinateur.`),
        h("button", { type: "button", onclick: relogin }, "Se reconnecter"),
      ];
    } else {
      kind = "error";
      content = [
        h("span", {}, `Erreur de synchronisation (données ${since}).`),
        h("details", { id: "banner-details" }, h("summary", {}, "Détails"), last.message ?? ""),
      ];
    }
  }
  watchUpdate(); // reloads the page once the server runs a new version
  // Nothing wrong: tell about a new version, if any.
  if (!kind) {
    const update = updateBanner();
    if (update) {
      kind = "info update";
      content = update;
    }
  }

  banner.hidden = !kind;
  banner.className = `banner ${kind ?? ""}`;
  const wasOpen = banner.querySelector("#banner-details")?.open; // rebuilt every minute: keep it open
  banner.replaceChildren(...content.map((c) => (typeof c === "string" ? h("span", {}, c) : c)));
  if (wasOpen) banner.querySelector("#banner-details")?.setAttribute("open", "");
}

let backgroundRender = false;

function renderView() {
  // First run (no Pronote address yet): the welcome screen instead of the pages.
  const firstRun = store.state && !store.state.pronoteURL && !Object.keys(store.state.data ?? {}).length;
  const view = firstRun ? welcome : currentView();
  const title = view === plugins ? currentPlugin()?.title ?? view.title : view.title;
  document.title = view === home ? "Pronote" : `${title} · Pronote`;
  let nodes;
  try {
    nodes = view.render(data(), renderView);
  } catch (err) {
    console.error(err);
    nodes = h("p", { class: "empty" }, `Erreur d'affichage : ${err.message}`);
  }
  // Keep the scroll position when re-rendering the same view.
  const y = window.scrollY;
  // The background refresh must not eat what is being typed (fields that only
  // save on change would lose the text, and the caret would jump out).
  const a = document.activeElement;
  const typing = backgroundRender && a?.id && $("view").contains(a) &&
    (a.tagName === "TEXTAREA" || a.isContentEditable || (a.tagName === "INPUT" && /^(text|number|search|url|email|tel|password)$/.test(a.type)))
    ? { id: a.id, editable: a.isContentEditable, caret: a.isContentEditable ? caretOffset(a) : null, value: a.value, start: a.selectionStart, end: a.selectionEnd }
    : null;
  backgroundRender = false;
  // Opened <details> sections stay open across the rebuild (every minute, after
  // each action). Only those with an id: views give one to sections worth keeping.
  const openDetails = new Map([...$("view").querySelectorAll("details[id]")].map((d) => [d.id, d.open]));
  const list = [nodes].flat(Infinity).filter(Boolean);
  const current = [...$("view").children];
  // Same nodes as on screen (e.g. a plugin's sandboxed frame): leave them, moving
  // them would reload the frame.
  if (list.length !== current.length || list.some((n, i) => n !== current[i])) replaceView(list);
  for (const d of $("view").querySelectorAll("details[id]")) if (openDetails.has(d.id)) d.open = openDetails.get(d.id);
  if (typing) {
    const el = document.getElementById(typing.id);
    if (el && el !== document.activeElement && typing.editable) {
      // Markdown note: its text was saved as typed; give back focus and caret.
      el.focus({ preventScroll: true });
      setCaret(el, typing.caret);
    } else if (el && el !== document.activeElement) {
      el.value = typing.value;
      el.focus({ preventScroll: true });
      try {
        el.setSelectionRange(typing.start, typing.end);
      } catch {}
    }
  }
  window.scrollTo(0, y);
}

/**
 * Puts the new view on screen. Frames from keepAlive() (lib.js) that are on
 * screen are parked outside the view, then moved into their slot in the new
 * view; moveBefore() moves without reloading them (Chromium 133+). Without it
 * they are simply appended and reload, as before.
 */
let parking = null;
function replaceView(list) {
  const slots = list.flatMap((n) => (n instanceof Element ? [...(n.matches(".keep-slot:empty") ? [n] : []), ...n.querySelectorAll(".keep-slot:empty")] : []));
  const moves = [];
  for (const slot of slots) {
    const node = takeKept(slot.dataset.keep);
    if (!node) continue;
    if (node.isConnected && "moveBefore" in Element.prototype) {
      if (!parking) document.body.append((parking = h("div", { class: "keep-parking", "aria-hidden": "true" })));
      parking.moveBefore(node, null);
      moves.push([slot, node]);
    } else slot.append(node);
  }
  $("view").replaceChildren(...list);
  for (const [slot, node] of moves) {
    if (slot.isConnected) slot.moveBefore(node, null);
    else slot.append(node);
  }
}

function render() {
  renderHeader();
  renderBanner();
  renderView();
}

subscribe(render);
onSettings(render);
// « / » opens the search from anywhere (not while typing).
document.addEventListener("keydown", (e) => {
  if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.("input, textarea, select, [contenteditable]")) return;
  e.preventDefault();
  if (location.hash !== "#/recherche") location.hash = "#/recherche"; // the page focuses its box
  else document.getElementById("search-q")?.focus();
});

window.addEventListener("hashchange", () => {
  if (location.hash === "#/simulateurs") history.replaceState(null, "", "#/plugins/calculateurs");
  render();
  window.scrollTo(0, 0);
});

render();
refresh();
// New data from background syncs, and "now" times.
setInterval(() => {
  backgroundRender = true;
  refresh();
}, 60_000);
