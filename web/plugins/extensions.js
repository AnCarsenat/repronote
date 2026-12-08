// Extensions: trusted modules from the maintainers' GitHub repositories (see
// TRUSTED_OWNERS in github.js), installed and pinned like community plugins,
// but loaded into repronote itself (no sandbox) so they can use the network
// and the app's own look. Example: the canteen menu, repronote-canthoche.
//
// An extension's entry file is an ES module whose default export is
// `setup(api)`, returning { widgets: [widget types, as in web/widgets/] }.
// Its code is kept on the local server and imported from a blob: URL; a new
// commit (after « Mettre à jour ») is imported again.
import * as lib from "../lib.js";
import * as components from "../components.js";
import { pluginData, savePluginData, subscribe, refresh } from "../state.js";
import { installedList, trustedOwner } from "./github.js";

/** What extensions get. Bump when it changes in a way that breaks them. */
const API_VERSION = 1;

const loaded = new Map(); // installed id -> { sha, widgets, error }
let signature = "";
let loading = null;

function apiFor(meta) {
  return {
    version: API_VERSION,
    lib,
    components,
    /** Its own saved data (on the local server, like plugins' storage). */
    storage: {
      get: () => pluginData(meta.id)?.storage ?? null,
      set: (value) => savePluginData(meta.id, { ...(pluginData(meta.id) ?? {}), storage: value }),
    },
  };
}

async function importCode(code) {
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    return await import(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function loadOne(meta) {
  // Checked at install too; again here, as this code runs with full access.
  if (!trustedOwner(String(meta.repo ?? ""))) return { sha: meta.sha, widgets: [], error: "auteur non autorisé pour une extension" };
  const code = pluginData(meta.id)?.code;
  if (!code) return { sha: meta.sha, widgets: [], error: "code introuvable : réinstallez l'extension" };
  try {
    const mod = await importCode(code);
    const out = await mod.default(apiFor(meta));
    const widgets = (Array.isArray(out?.widgets) ? out.widgets : [])
      .filter((w) => w && /^[a-z0-9-]{1,30}$/.test(String(w.type)) && typeof w.render === "function")
      .map((w) => ({ needs: [], defaults: {}, settings: [], ...w, type: `ext:${meta.extId}:${w.type}`, extension: meta }));
    return { sha: meta.sha, widgets, error: null };
  } catch (err) {
    console.error(`[extension ${meta.extId}]`, err);
    return { sha: meta.sha, widgets: [], error: err.message || String(err) };
  }
}

/** (Re)loads what changed since last time: new, updated or removed extensions. */
function sync() {
  const list = installedList("extension");
  const next = list.map((m) => `${m.id}@${m.sha}`).join(",");
  if (next === signature || loading) return;
  signature = next;
  loading = (async () => {
    for (const id of loaded.keys()) if (!list.some((m) => m.id === id)) loaded.delete(id);
    for (const meta of list) {
      if (loaded.get(meta.id)?.sha === meta.sha) continue;
      loaded.set(meta.id, await loadOne(meta));
    }
  })().finally(() => {
    loading = null;
    // Show the new widgets (and check nothing changed while loading).
    refresh().then(sync);
  });
}
subscribe(sync);

/** Widget types of every loaded extension ("ext:<extension id>:<type>"). */
export const extensionWidgetTypes = () => [...loaded.values()].flatMap((x) => x.widgets);

/** Has the installed-extensions list been loaded once (so a missing widget type really is missing)? */
export const extensionsReady = () => !loading && signature === installedList("extension").map((m) => `${m.id}@${m.sha}`).join(",");

/** Extensions that failed to load: [{ extId, name, error }]. */
export const extensionErrors = () =>
  installedList("extension").filter((m) => loaded.get(m.id)?.error).map((m) => ({ extId: m.extId, name: m.name, error: loaded.get(m.id).error }));

/** Why this installed extension didn't load, or null. */
export const extensionError = (id) => loaded.get(id)?.error ?? null;
