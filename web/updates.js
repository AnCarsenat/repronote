// Update notice (banner), the « Nouvelle version » window and the "Mises à jour" settings block.
import { h, formatAgo } from "./lib.js";
import { store, checkUpdates, saveUpdateSettings, installUpdate, refresh } from "./state.js";
import { openModal } from "./components.js";

const DISMISS = "repronote:update-dismissed";
const dismissed = () => {
  try {
    return localStorage.getItem(DISMISS);
  } catch {
    return null;
  }
};

const HOW = {
  android: "Téléchargez l'APK puis ouvrez-le : il s'installe par-dessus l'ancienne version, vos données restent.",
  "desktop-windows": "Téléchargez l'installateur et lancez-le : il remplace l'ancienne version, vos données restent.",
  "desktop-mac": "Téléchargez le .dmg, ouvrez-le et glissez repronote dans Applications pour remplacer l'ancienne version : vos données restent.",
  "desktop-appimage": "Lancez cette commande dans un terminal : elle installe la nouvelle version dans un dossier à vous, et les mises à jour suivantes se feront toutes seules.",
  "desktop-deb": "Téléchargez le paquet .deb et installez-le par-dessus l'ancien.",
  "desktop-linux": "Téléchargez l'archive et remplacez l'ancien dossier.",
  "server-installed": "Lancez cette commande dans un terminal (ou « repronote-server --update ») :",
  server: "Téléchargez le serveur (.zip) et remplacez l'ancien dossier, ou faites « git pull » si vous l'utilisez depuis les sources.",
};

/** What the user calls their install (not the internal platform id). */
const PLATFORM_LABEL = {
  android: "Application Android",
  "desktop-windows": "Application Windows",
  "desktop-mac": "Application Mac",
  "desktop-appimage": "Application Linux (AppImage)",
  "desktop-deb": "Application Linux (.deb)",
  "desktop-linux": "Application Linux",
  "server-installed": "Serveur Linux installé",
  server: "Serveur",
};
const platformLabel = (p) => PLATFORM_LABEL[p] ?? p;

const longDate = (d) => new Date(d).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
/** "48 Mo" */
const megabytes = (bytes) => `${Math.max(1, Math.round(bytes / 1_000_000))} Mo`;

// ---- Installing ----

let installError = "";
const busy = (u) => ["downloading", "installing", "waiting"].includes(u?.install?.state) && u.install.version === u.latest;

/** What the install is doing, in words (null when nothing is going on). */
function installText(u) {
  const i = u?.install;
  if (!i || i.version !== u.latest) return null;
  if (i.state === "downloading") return `Téléchargement de ${i.version}… ${Math.round((i.progress ?? 0) * 100)} %`;
  if (i.state === "installing") return `Installation de ${i.version}… repronote va redémarrer.`;
  if (i.state === "waiting") return u.platform === "android" ? "Confirmez l'installation dans la fenêtre d'Android." : "Redémarrage sur la nouvelle version…";
  if (i.state === "error") return `La mise à jour a échoué : ${i.message}. Rien n'a été changé, votre version actuelle fonctionne toujours.`;
  return null;
}

/** Progress bar while downloading (exact) or installing (moving, no value). */
function installProgress(u) {
  const i = u?.install;
  if (!busy(u)) return null;
  if (i.state === "downloading") return h("progress", { class: "update-progress", max: "1", value: String(i.progress ?? 0), "aria-label": "Téléchargement" });
  return h("progress", { class: "update-progress", "aria-label": "Installation" });
}

/** Where to get the file by hand when installing failed. */
const manualDownload = (u) =>
  u?.install?.state === "error" && u.url
    ? h("p", { class: "small" }, "Ou installez-la vous-même : ", h("a", { href: u.url, target: "_blank", rel: "noreferrer" }, `télécharger repronote ${u.latest}`), ".")
    : null;

async function startInstall(rerender) {
  installError = "";
  try {
    await installUpdate();
  } catch {
    installError = "Serveur local injoignable.";
  }
  rerender?.();
  fillUpdateWindow();
}

// ---- The « Nouvelle version » window ----
//
// Opens by itself once per new version (then from the banner's « Nouveautés »):
// what changed since the installed version, and one big button to update.
// The window lives outside the re-rendered page; its content is refreshed in
// place while the update downloads and installs.

const SEEN = "repronote:update-window-seen";
let windowBody = null;

function updateWindow(u) {
  if (windowBody?.isConnected) return fillUpdateWindow();
  let seen = null;
  try {
    seen = localStorage.getItem(SEEN);
  } catch {}
  if (seen === u.latest || busy(u)) return;
  openUpdateWindow();
}

// ---- Right after an update: « repronote X est installé » ----
//
// With automatic install on (the default) the update installs and restarts at
// once, so the window above never shows. The first time the page runs a new
// version, show that version's notes instead (once; never on a first install).

const LAST_VERSION = "repronote:last-version";
let installedShown = false;

/** `pending`: a newer version is out; its own window wins, just remember the version running now. */
function installedWindow(pending) {
  const st = store.state;
  const current = st?.version?.current;
  if (installedShown || !current || windowBody?.isConnected) return;
  let last = null;
  try {
    last = localStorage.getItem(LAST_VERSION);
    // First run (nothing to announce) or an update still to install: remember this version.
    if (!last || pending) localStorage.setItem(LAST_VERSION, current);
  } catch {
    return;
  }
  if (!last || last === current || pending) return;
  // The notes come with the update check; wait for them (next render) if not there yet.
  const notes = st.update?.changes?.find((c) => c.version === current);
  if (!notes) return;
  installedShown = true;
  try {
    localStorage.setItem(LAST_VERSION, current);
  } catch {}
  notesWindow(`repronote ${current} est installé`,
    h("p", { class: "good-text" }, `Mise à jour terminée (vous aviez la version ${last}). Vos données sont conservées.`), notes, "C'est parti");
}

/** A window with one version's notes and a button that closes it. */
function notesWindow(title, intro, change, buttonText) {
  windowBody = h("div", { class: "update-window" });
  const close = openModal(title, windowBody);
  windowBody.replaceChildren(...[
    intro,
    h("div", { class: "update-changes", tabindex: "0", "aria-label": "Ce qui change" },
      h("section", {}, h("h3", {}, `Nouveautés de la version ${change.version}`), renderNotes(change.notes))),
    h("button", { type: "button", class: "big-btn", onclick: close }, buttonText),
  ].filter(Boolean));
}

const RELEASES_PAGE = "https://github.com/AnCarsenat/repronote/releases";

/**
 * Réglages → À propos « Quoi de neuf » : the notes of the version running now.
 * They come with the update check; without them (checks off, or a newer
 * version is out so the check kept that one), the button opens GitHub instead.
 */
function whatsNewButton() {
  const current = store.state?.version?.current;
  const notes = store.state?.update?.changes?.find((c) => c.version === current);
  if (!notes) return h("a", { class: "button secondary small-btn", href: RELEASES_PAGE, target: "_blank", rel: "noreferrer" }, "Quoi de neuf ? ↗");
  return h("button", { type: "button", class: "secondary small-btn", onclick: () => {
    if (!windowBody?.isConnected) notesWindow(`Nouveautés de repronote ${current}`, null, notes, "Fermer");
  } }, "Quoi de neuf ?");
}

export function openUpdateWindow() {
  const u = store.state?.update;
  if (!u?.latest) return;
  try {
    localStorage.setItem(SEEN, u.latest);
  } catch {}
  if (windowBody?.isConnected) return;
  windowBody = h("div", { class: "update-window" });
  const close = openModal(`repronote ${u.latest} est disponible`, windowBody);
  windowBody.closeWindow = close;
  fillUpdateWindow();
}

function fillUpdateWindow() {
  const u = store.state?.update;
  if (!windowBody?.isConnected || !u?.latest) return;
  const close = () => windowBody.closeWindow?.();
  const canInstall = !u.autoUnsupported && u.asset;
  const doing = installText(u);
  let action;
  if (canInstall) {
    action = [
      h("button", { type: "button", class: "big-btn", id: "update-now", disabled: busy(u), onclick: () => startInstall() },
        busy(u) ? "Mise à jour en cours…" : u.install?.state === "error" ? "Réessayer la mise à jour" : "Mettre à jour maintenant"),
      busy(u) ? null : h("p", { class: "set-hint update-hint" },
        `${u.asset.size ? `${megabytes(u.asset.size)} à télécharger · ` : ""}repronote redémarre tout seul, vos données restent.`),
    ];
  } else if (u.command) {
    action = h("div", { class: "update-how" },
      h("p", {}, HOW[u.platform] ?? HOW["server-installed"]),
      h("div", { class: "copy-row" }, h("pre", { class: "update-cmd" }, u.command),
        h("button", { type: "button", class: "big-btn", onclick: async (e) => {
          try {
            await navigator.clipboard.writeText(u.command);
            e.target.textContent = "Commande copiée ✓";
          } catch {
            e.target.textContent = "Copie impossible";
          }
        } }, "Copier la commande")));
  } else if (u.url) {
    action = h("div", { class: "update-how" },
      h("p", {}, HOW[u.platform] ?? HOW.server),
      h("a", { class: "button big-btn", href: u.url, target: "_blank", rel: "noreferrer" }, `Télécharger repronote ${u.latest}`));
  } else {
    action = h("p", {}, HOW[u.platform] ?? HOW.server);
  }
  const changes = u.changes?.length ? u.changes : u.notes ? [{ version: u.latest, notes: u.notes, date: u.publishedAt }] : [];
  // Rebuilt every 1.5 s while installing: keep what was opened and where the notes were scrolled.
  const wasOpen = new Map([...windowBody.querySelectorAll("details.update-version")].map((d) => [d.dataset.version, d.open]));
  const scrolled = windowBody.querySelector(".update-changes")?.scrollTop ?? 0;
  windowBody.replaceChildren(...[
    h("p", { class: "update-versions" },
      h("span", { class: "tag" }, u.current), " → ", h("span", { class: "tag good" }, u.latest),
      changes.length > 1 ? h("span", { class: "muted small" }, ` · ${changes.length} versions depuis la vôtre`) : null),
    h("div", { class: "update-changes", tabindex: "0", "aria-label": "Ce qui change" },
      changes.length
        // The newest open; older ones folded, so the window isn't a wall of text.
        ? changes.map((c, i) => h("details", { class: "update-version", "data-version": c.version, open: wasOpen.get(c.version) ?? i === 0 },
            h("summary", {
              // Opened at the bottom of the list: bring its notes into view (on the click, not on
              // "toggle", which also fires when the rebuild above reopens it).
              onclick: (e) => {
                const d = e.currentTarget.parentElement;
                if (i > 0) requestAnimationFrame(() => d.open && d.scrollIntoView({ block: "start", behavior: "smooth" }));
              },
            }, h("strong", {}, `Version ${c.version}`), c.date ? h("span", { class: "muted small" }, ` · ${longDate(c.date)}`) : null),
            renderNotes(c.notes)))
        : h("p", { class: "set-hint" }, "Pas de détails pour cette version.")),
    doing ? h("p", { class: u.install?.state === "error" ? "error-text" : "good-text", role: "status" }, doing) : null,
    installProgress(u),
    installError ? h("p", { class: "error-text small", role: "status" }, installError) : null,
    action,
    manualDownload(u),
    h("div", { class: "modal-foot" },
      u.page ? h("a", { class: "button secondary small-btn", href: u.page, target: "_blank", rel: "noreferrer" }, "Voir sur GitHub ↗") : h("span"),
      h("button", { type: "button", class: "secondary small-btn", onclick: close }, busy(u) ? "Fermer" : "Plus tard")),
  ].flat().filter(Boolean)); // replaceChildren would print null as text
  const list = windowBody.querySelector(".update-changes");
  if (list) list.scrollTop = scrolled;
}

/**
 * Release notes (Markdown from GitHub) as DOM nodes, never as HTML: titles,
 * lists, paragraphs, **bold**, `code` and https links.
 */
function renderNotes(md) {
  const out = [];
  let list = null;
  let para = [];
  const flush = () => {
    if (para.length) out.push(h("p", {}, inline(para.join(" "))));
    para = [];
  };
  for (const raw of String(md ?? "").replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    const title = /^#{1,6}\s+(.*)$/.exec(line);
    const item = /^[-*+]\s+(.*)$/.exec(line);
    if (item) {
      flush();
      if (!list) out.push((list = h("ul", {})));
      list.append(h("li", {}, inline(item[1])));
      continue;
    }
    list = null;
    if (!line) flush();
    else if (title) {
      flush();
      out.push(h("h4", {}, inline(title[1])));
    } else para.push(line);
  }
  flush();
  return h("div", { class: "notes" }, out);
}

function inline(text) {
  const parts = [];
  const re = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^)\s]+)\)|(https:\/\/[^\s)]+)/g;
  let at = 0;
  for (let m; (m = re.exec(text)); ) {
    if (m.index > at) parts.push(text.slice(at, m.index));
    if (m[1]) parts.push(h("strong", {}, m[1]));
    else if (m[2]) parts.push(h("code", {}, m[2]));
    else {
      const url = m[4] ?? m[5];
      parts.push(h("a", { href: url, target: "_blank", rel: "noreferrer" }, m[3] ?? url.replace(/^https:\/\/(www\.)?/, "")));
    }
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

// While an update installs, refresh often; once the server runs the new
// version, reload the page so the new interface is used too.
const loadedVersion = () => store.state?.version?.current;
let firstVersion = null;
let polling = null;
// The server checks GitHub when it starts, often while the page is already
// open: refresh a few times early (local requests only) instead of waiting
// for the page's minute tick, so the update window shows within seconds.
let earlyRefreshes = false;
function refreshEarly() {
  if (earlyRefreshes || store.state?.updateSettings?.enabled === false) return;
  earlyRefreshes = true;
  for (const ms of [4_000, 10_000, 20_000, 40_000]) {
    setTimeout(() => {
      if (!store.state?.update?.newer) refresh().catch(() => {});
    }, ms);
  }
}

export function watchUpdate() {
  if (store.state) refreshEarly();
  const v = loadedVersion();
  if (v && !firstVersion) firstVersion = v;
  if (v && firstVersion && v !== firstVersion) location.reload();
  // The window opens whatever the banner shows (a sync error must not hide it).
  const u = store.state?.update;
  installedWindow(Boolean(u?.newer && u.latest));
  if (u?.newer && u.latest) updateWindow(u);
  if (busy(store.state?.update) && !polling) {
    polling = setTimeout(async () => {
      polling = null;
      await refresh();
    }, 1500);
  }
}

/** The banner shown at the top when a newer version is out (until dismissed for that version). */
export function updateBanner() {
  const u = store.state?.update;
  watchUpdate();
  if (!u?.newer || !u.latest) return null;
  const doing = installText(u);
  if (busy(u)) return [h("span", { class: "banner-progress" }, doing, installProgress(u))];
  if (dismissed() === u.latest) return null;
  const canInstall = !u.autoUnsupported && u.asset;
  return [
    h("span", {}, u.install?.state === "error" ? doing : `repronote ${u.latest} est disponible (vous avez ${u.current}).`),
    h("span", { class: "banner-actions" },
      canInstall
        ? h("button", { type: "button", class: "small-btn", onclick: () => startInstall() }, u.install?.state === "error" ? "Réessayer" : "Installer")
        // A command to run (Linux): shown with a copy button in Réglages → À propos.
        : u.command ? h("a", { class: "button small-btn", href: "#/settings", onclick: () => (openAbout = true) }, "Mettre à jour")
        : u.url ? h("a", { class: "button small-btn", href: u.url, target: "_blank", rel: "noreferrer" }, "Télécharger") : null,
      h("button", { type: "button", class: "secondary small-btn", onclick: () => openUpdateWindow() }, "Nouveautés"),
      h("button", { type: "button", class: "secondary small-btn", onclick: (e) => {
        try {
          localStorage.setItem(DISMISS, u.latest);
        } catch {}
        e.target.closest(".banner").hidden = true;
      } }, "Plus tard")),
  ];
}

export let openAbout = false;
export const consumeOpenAbout = () => {
  const v = openAbout;
  openAbout = false;
  return v;
};

let checking = false;
let message = "";

/** Réglages → À propos → Mises à jour. */
export function updateSettingsBlock(row, toggle, rerender) {
  const st = store.state;
  const v = st?.version;
  const u = st?.update;
  const s = st?.updateSettings ?? { enabled: true, channel: "stable", auto: true };
  if (!v) return null;
  const set = async (change) => {
    message = "";
    try {
      await saveUpdateSettings({ ...s, ...change });
    } catch {
      message = "Serveur local injoignable.";
    }
    rerender();
  };
  let status = "Pas encore vérifié.";
  if (u?.error) status = `Vérification impossible : ${u.error}`;
  else if (u?.newer) status = `Nouvelle version disponible : ${u.latest}.`;
  else if (u?.latest) status = `À jour (dernière version ${u.channel === "dev" ? "dev" : "stable"} : ${u.latest}).`;

  return h("div", { class: "set-group" },
    h("h3", {}, "Mises à jour"),
    row("Version installée", `${platformLabel(v.platform)}${v.channel === "dev" ? " · version de développement" : ""}`,
      h("span", { class: "sh-actions" }, h("strong", {}, v.current), whatsNewButton())),
    row("Canal", "Stable : les versions publiées. Dev : la version en cours de développement, mise à jour plus souvent, parfois instable.",
      h("div", { class: "segmented", role: "radiogroup", "aria-label": "Canal" },
        [["stable", "Stable"], ["dev", "Dev"]].map(([value, label]) =>
          h("button", { type: "button", class: `seg ${s.channel === value ? "on" : ""}`, "aria-pressed": String(s.channel === value), onclick: () => set({ channel: value }) }, label)))),
    row("Vérifier automatiquement", "Demande à GitHub s'il existe une nouvelle version, au démarrage puis deux fois par jour. Rien n'est envoyé d'autre que la demande.",
      toggle("set-update-check", s.enabled, (on) => set({ enabled: on })), { id: "set-update-check" }),
    row("Installer automatiquement",
      u?.autoUnsupported
        ? `Pas possible ici : ${u.autoUnsupported}`
        : "Quand une version plus récente sort, repronote vous prévient, la télécharge, vérifie qu'elle vient bien de GitHub, l'installe et redémarre. Vos données sont conservées." +
          (v.platform === "android" ? " Android demande une confirmation la première fois." : ""),
      toggle("set-update-install", s.auto !== false && !u?.autoUnsupported, (on) => set({ auto: on }), { disabled: Boolean(u?.autoUnsupported) }), { id: "set-update-install" }),
    h("div", { class: "update-status" },
      h("p", { class: u?.newer ? "good-text" : u?.error ? "error-text" : "set-hint" }, status, u?.checkedAt ? h("span", { class: "muted small" }, ` · vérifié ${formatAgo(u.checkedAt)}`) : null),
      h("button", { type: "button", class: "secondary small-btn", disabled: checking, onclick: async () => {
        checking = true;
        message = "";
        rerender();
        try {
          await checkUpdates();
        } catch {
          message = "Serveur local injoignable.";
        }
        checking = false;
        rerender();
      } }, checking ? "Vérification…" : "Vérifier maintenant")),
    message ? h("p", { class: "error-text small" }, message) : null,
    u?.newer
      ? h("div", { class: "update-how" },
          installText(u) ? h("p", { class: u.install?.state === "error" ? "error-text" : "good-text", role: "status" }, installText(u)) : null,
          installProgress(u),
          installError ? h("p", { class: "error-text small" }, installError) : null,
          !u.autoUnsupported && u.asset
            ? h("div", { class: "sh-actions" },
                h("button", { type: "button", class: "small-btn", disabled: busy(u), onclick: () => startInstall(rerender) },
                  busy(u) ? "Installation…" : `Installer ${u.latest} maintenant`),
                busy(u) || !u.asset.size ? null : h("span", { class: "muted small" }, megabytes(u.asset.size)))
            : h("p", {}, HOW[u.platform] ?? HOW.server),
          u.autoUnsupported && u.command
            ? h("div", { class: "copy-row" }, h("pre", { class: "update-cmd" }, u.command),
                h("button", { type: "button", class: "secondary small-btn", onclick: async (e) => {
                  try {
                    await navigator.clipboard.writeText(u.command);
                    e.target.textContent = "Copié ✓";
                  } catch {
                    e.target.textContent = "Copie impossible";
                  }
                } }, "Copier"))
            : null,
          h("div", { class: "sh-actions" },
            // The notes, formatted, in the same window as the automatic notice (the raw Markdown was shown here before).
            h("button", { type: "button", class: "secondary small-btn", onclick: () => openUpdateWindow() }, "Voir les nouveautés"),
            u.url ? h("a", { class: "button secondary small-btn", href: u.url, target: "_blank", rel: "noreferrer" }, "Télécharger le fichier") : null))
      : null,
  );
}
