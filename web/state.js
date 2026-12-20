// Client state: the server's /api/state plus actions. Views subscribe to changes.

const listeners = new Set();

export const store = {
  state: null,
  serverDown: false,
  busy: null, // "sync" | "login" | null
};

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) fn(store);
}

async function call(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: options.body ? { "Content-Type": "application/json" } : undefined,
  });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json();
}

// Changes shown on screen but not yet saved on the server (debounced): a
// refresh arriving in between must not bring back the old values.
const unsaved = { layout: undefined, subjectSettings: undefined, plugins: new Map(), notes: new Map() };
function keepUnsaved(state) {
  if (!state) return state;
  if (unsaved.layout !== undefined) state.layout = unsaved.layout;
  if (unsaved.subjectSettings !== undefined) state.subjectSettings = unsaved.subjectSettings;
  if (unsaved.notes.size) {
    state.personalNotes = { ...(state.personalNotes ?? {}) };
    for (const [key, note] of unsaved.notes) {
      if (note) state.personalNotes[key] = note;
      else delete state.personalNotes[key];
    }
  }
  if (unsaved.plugins.size) state.plugins = { ...(state.plugins ?? {}), ...Object.fromEntries(unsaved.plugins) };
  return state;
}

// Bumped whenever a server answer to an action replaces the state: a refresh
// that started before it carries older data and is dropped (a tick would flip back).
let stateVersion = 0;

export async function refresh() {
  try {
    const started = stateVersion;
    const state = await call("/api/state");
    if (started !== stateVersion) return;
    store.state = keepUnsaved(state);
    store.serverDown = false;
  } catch {
    store.serverDown = true;
  }
  emit();
}

async function runAction(kind, path) {
  if (store.busy) return;
  store.busy = kind;
  emit();
  try {
    store.state = keepUnsaved(await call(path, { method: "POST" }));
    stateVersion++;
    store.serverDown = false;
  } catch {
    store.serverDown = true;
  } finally {
    store.busy = null;
    emit();
  }
}

export const syncNow = () => runAction("sync", "/api/sync");
export const relogin = () => runAction("login", "/api/login");

/** Ticks homework: updates the screen at once, then tells the server. */
export async function setHomeworkDone(id, done) {
  // In the synced list, or only in the archive (loaded by scrolling).
  const item =
    store.state?.data?.homework?.data?.find((a) => a.id === id) ??
    Object.values(store.state?.data?.homeworkArchive?.data ?? {}).find((a) => a.id === id);
  // Homework loaded by scrolling may not be in this copy of the archive yet: the
  // server knows it (it archived it when serving the range), so send it anyway.
  const previous = item?.done;
  if (item) {
    item.done = done;
    item.saving = true;
    emit();
  }
  try {
    const result = await call(`/api/homework/${encodeURIComponent(id)}/done`, {
      method: "POST",
      body: JSON.stringify({ done }),
    });
    store.state = keepUnsaved(result);
    stateVersion++;
  } catch {
    if (item) {
      item.done = previous;
      item.saving = false;
    }
    store.serverDown = true;
  }
  emit();
}

/** Data as { kind: snapshotData }. */
export const data = () =>
  Object.fromEntries(Object.entries(store.state?.data ?? {}).map(([k, v]) => [k, v.data]));

export const fetchedAt = (kind) => store.state?.data?.[kind]?.fetchedAt ?? null;

// ---- Home layout (saved on the server, shared by every browser) ----
let saveTimer = null;

/** Updates the layout on screen at once; saves it shortly after (debounced). */
export function saveLayout(layout) {
  if (!store.state) return;
  store.state.layout = layout;
  emit();
  queueLayoutSave(layout, 300);
}

function queueLayoutSave(layout, delay) {
  unsaved.layout = layout;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    call("/api/layout", { method: "PUT", body: JSON.stringify(layout) })
      .then(() => unsaved.layout === layout && (unsaved.layout = undefined))
      .catch(() => {
        store.serverDown = true;
        emit();
      });
  }, delay);
}

/** Same, without re-rendering: for widgets saving as the user types. */
export function saveLayoutQuietly(layout) {
  if (!store.state) return;
  store.state.layout = layout;
  queueLayoutSave(layout, 600);
}

// ---- Personal notes on homework and lessons ----
const noteTimers = new Map();

/** Saves a personal note (empty text deletes it), half a second after the last keystroke. */
export function savePersonalNote(key, text, label) {
  if (!store.state) return;
  const note = text.trim() ? { text, label, at: Date.now() } : null;
  unsaved.notes.set(key, note);
  keepUnsaved(store.state);
  clearTimeout(noteTimers.get(key));
  noteTimers.set(key, setTimeout(() => {
    call("/api/personal-notes", { method: "PUT", body: JSON.stringify({ key, text, label }) })
      .then(() => unsaved.notes.get(key) === note && unsaved.notes.delete(key))
      .catch(() => {
        store.serverDown = true;
        emit();
      });
  }, 500));
}

// ---- Subject coefficients for the overall average ----
let subjectTimer = null;

export function saveSubjectSettings(value) {
  if (!store.state) return;
  store.state.subjectSettings = value;
  unsaved.subjectSettings = value;
  emit();
  clearTimeout(subjectTimer);
  subjectTimer = setTimeout(() => {
    call("/api/subject-settings", { method: "PUT", body: JSON.stringify(value) }).then(() => unsaved.subjectSettings === value && (unsaved.subjectSettings = undefined)).catch(() => {
      store.serverDown = true;
      emit();
    });
  }, 300);
}

// ---- Informations: read state ----
/** Marks news as read/unread: on screen at once, then in Pronote. */
export async function setNewsRead(keys, read) {
  const items = store.state?.data?.news?.data?.items ?? [];
  const changed = items.filter((i) => keys.includes(i.key) && i.read !== read);
  for (const i of changed) i.read = read;
  emit();
  for (const i of changed) {
    try {
      const r = await call("/api/news/read", { method: "POST", body: JSON.stringify({ key: i.key, read }) });
      if (r?.ok === false) throw new Error(r.error);
    } catch {
      i.read = !read; // revert this one
      emit();
    }
  }
}

// ---- Homework beyond the synced window (infinite scroll) ----
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Homework due between two dates, fetched live by the server (or its archive offline). */
export async function fetchHomeworkRange(from, to) {
  const r = await call(`/api/homework/range?from=${iso(from)}&to=${iso(to)}`);
  return { items: r.items ?? [], offline: Boolean(r.offline) };
}

/** First run: log in with the given Pronote address (opens the login window on the server side). */
export async function firstLogin(url) {
  if (store.busy) return;
  store.busy = "login";
  emit();
  try {
    store.state = await call("/api/login", { method: "POST", body: JSON.stringify({ url }) });
    stateVersion++;
    store.serverDown = false;
  } catch {
    // keep the welcome screen; the caller shows an error
  } finally {
    store.busy = null;
    emit();
  }
}

// ---- Notifications and webhooks (settings on the server) ----

/** Saves what to notify and where. Returns an error message, or null. */
export async function saveNotifications(settings) {
  const res = await fetch("/api/notifications", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) return body.error ?? `Erreur ${res.status}`;
  store.state = keepUnsaved(body);
  stateVersion++;
  emit();
  return null;
}

/** Sends a test notification everywhere: { ok, errors, system }. */
export const testNotifications = () => call("/api/notifications/test", { method: "POST" });

// ---- Plugins: their data lives on the server (shared by every browser) ----
const pluginTimers = new Map();

export const pluginData = (id) => store.state?.plugins?.[id] ?? null;

/** Updates a plugin's data on screen at once; saves it shortly after (debounced). */
export function savePluginData(id, value) {
  if (!store.state) return;
  store.state.plugins = { ...(store.state.plugins ?? {}), [id]: value };
  unsaved.plugins.set(id, value);
  emit();
  clearTimeout(pluginTimers.get(id));
  pluginTimers.set(id, setTimeout(() => {
    call(`/api/plugins/${id}`, { method: "PUT", body: JSON.stringify(value) }).then(() => unsaved.plugins.get(id) === value && unsaved.plugins.delete(id)).catch(() => {
      store.serverDown = true;
      emit();
    });
  }, 300));
}

/**
 * Saves generated content as a file. Goes through the local server so it also
 * works where blob: downloads don't (the Android app's WebView).
 */
export async function downloadFile(name, type, content, { base64 = false } = {}) {
  const { url } = await call("/api/download", { method: "POST", body: JSON.stringify({ name, type, content, encoding: base64 ? "base64" : undefined }) });
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
}

// ---- Updates ----
/** Asks the server to check GitHub now; returns the result. */
export async function checkUpdates() {
  const info = await call("/api/update/check", { method: "POST" });
  if (store.state) store.state.update = info;
  emit();
  return info;
}

/** Downloads and installs the newer version (in the background on the server); then repronote restarts. */
export async function installUpdate() {
  store.state = keepUnsaved(await call("/api/update/install", { method: "POST" }));
  stateVersion++;
  emit();
}

/** « Lancement automatique »: { mode: "off" | "login" | "boot", minimized? }. Throws the server's message (e.g. systemctl's) when it fails. */
export async function saveAutostart(change) {
  const res = await fetch("/api/autostart", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  store.state = keepUnsaved(body);
  stateVersion++;
  emit();
}

export async function saveUpdateSettings(settings) {
  store.state = keepUnsaved(await call("/api/update/settings", { method: "PUT", body: JSON.stringify(settings) }));
  stateVersion++;
  emit();
}

// ---- « Amis » (src/friends/) ----
/**
 * Calls a /api/friends/… route and reloads the state. Returns the route's
 * answer; throws the server's French message when it refuses.
 */
export async function friendsCall(path, method = "POST", body, { quiet = false } = {}) {
  const res = await fetch(`/api/friends/${path}`, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(answer.error ?? `HTTP ${res.status}`);
  if (!quiet) await refresh(); // quiet: the discussion redraws itself, not the whole page
  return answer;
}
