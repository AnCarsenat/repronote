// « Discussion » tab of a group (src/friends/chat.ts): opened by the group's
// creator, joined by each member. Messages are read every few seconds while
// the tab is on screen and only the list is redrawn, so typing is never disturbed.
import { h, formatTime, sameDay } from "../lib.js";
import { friendsCall } from "../state.js";

const POLL_MS = 2500;
const LOOK_MS = 30_000; // the server keeps listening to the relays for a bit more than this
const MAX_LENGTH = 1000;

// Per group, kept while the page is rebuilt.
const rooms = new Map(); // group id -> { list, loaded, draft, menu, error, sending, timer, lookedAt }
function room(id) {
  if (!rooms.has(id)) rooms.set(id, { list: [], loaded: false, draft: "", menu: null, error: "", sending: false, timer: null, lookedAt: 0 });
  return rooms.get(id);
}
const path = (g, action = "") => `groups/${g.id}/chat${action}`;

export function chatPanel(g, rerender) {
  if (!g.chat.joined) return invitation(g, rerender);
  const r = room(g.id);
  poll(g);
  return h("div", { class: "chat" },
    h("div", { class: "chat-list", id: `chat-list-${g.id}`, role: "log", "aria-label": `Discussion de ${g.name}`, tabindex: "0" }, messageNodes(g, r)),
    h("p", { class: "error-text small", id: `chat-error-${g.id}`, role: "status" }, r.error),
    composer(g, r),
    options(g, rerender));
}

// ---- Before joining: what it is, and the rules ----

const rules = () => h("ul", { class: "small chat-rules" },
  h("li", {}, "Seuls les membres du groupe lisent vos messages (texte uniquement). Ils s'effacent tout seuls après 30 jours."),
  h("li", {}, "Insulter, menacer, se moquer à plusieurs ou publier des informations sur quelqu'un sans son accord peut être puni par la loi, même dans un groupe privé."),
  h("li", {}, "Personne ne surveille la discussion. Le créateur du groupe peut effacer un message ou retirer un membre."),
  h("li", {}, "Moins de 15 ans ? Demandez l'accord d'un parent."));

const help = () => h("p", { class: "small" }, "Harcèlement, menaces, chantage : parlez-en à un adulte et appelez le ",
  h("a", { href: "tel:3018" }, "3018"), " (gratuit, anonyme et confidentiel). En danger immédiat : ", h("a", { href: "tel:17" }, "17"), ".");

function invitation(g, rerender) {
  if (!g.chat.open && !g.admin) return h("p", { class: "muted" }, "Pas de discussion dans ce groupe : seul son créateur peut en ouvrir une.");
  const r = room(g.id);
  return h("div", { class: "chat-invite" },
    h("p", {}, g.chat.open ? "Ce groupe a une discussion. Vous n'y êtes pas encore." : "Vous pouvez ouvrir une discussion pour ce groupe. Chaque membre choisit ensuite d'y entrer."),
    rules(), help(),
    r.error ? h("p", { class: "error-text small", role: "status" }, r.error) : null,
    h("button", { type: "button", disabled: r.sending, onclick: () => toggle(g, true, rerender) }, g.chat.open ? "Rejoindre la discussion" : "Ouvrir la discussion"));
}

async function toggle(g, on, rerender) {
  const r = room(g.id);
  r.sending = true;
  r.error = "";
  rerender();
  try {
    await friendsCall(path(g), "PUT", { on });
    r.list = [];
    r.loaded = false;
    r.draft = "";
  } catch (err) {
    r.error = err.message;
  }
  r.sending = false;
  rerender();
}

// ---- Messages ----

const dayName = (d) => (sameDay(d, new Date()) ? "Aujourd'hui" : d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" }));

function messageNodes(g, r) {
  if (!r.list.length) return [h("p", { class: "muted small chat-empty" }, r.loaded ? "Aucun message. Écrivez le premier !" : "Chargement…")];
  const out = [];
  let day = null;
  for (const m of r.list) {
    const at = new Date(m.at);
    if (!day || !sameDay(day, at)) out.push(h("p", { class: "chat-day muted small" }, dayName(at)));
    day = at;
    out.push(messageNode(g, r, m, at));
  }
  return out;
}

function messageNode(g, r, m, at) {
  const key = `${m.author}:${m.id}`;
  const open = r.menu === key;
  return h("div", { class: `chat-msg ${m.mine ? "mine" : ""}` },
    h("div", { class: "chat-meta small" },
      h("strong", {}, m.mine ? "Vous" : m.name),
      // Anyone can pick any name: the number tells two « Léo » apart (same as in the members list).
      m.mine ? null : h("span", { class: "muted" }, `#${m.author.slice(0, 6)}`),
      h("time", { class: "muted", datetime: at.toISOString() }, formatTime(at)),
      h("button", { type: "button", class: "chat-more", "aria-label": `Actions sur le message de ${m.mine ? "vous" : m.name}`, "aria-expanded": String(open),
        onclick: () => ((r.menu = open ? null : key), redraw(g)) }, "⋯")),
    h("div", { class: "chat-text" }, m.text),
    open ? messageActions(g, r, m, at) : null);
}

function messageActions(g, r, m, at) {
  const action = (label, fn) => h("button", { type: "button", class: "link-btn small", onclick: fn }, label);
  return h("div", { class: "chat-actions" },
    m.mine || g.admin
      ? action("Effacer pour tous", () => run(g, () => friendsCall(path(g, "/delete"), "POST", { author: m.author, message: m.id }, { quiet: true })))
      : null,
    m.mine ? null : action(`Masquer ${m.name}`, () => {
      if (confirm(`Ne plus voir les messages de ${m.name} ? La personne n'en sera pas informée.`)) run(g, () => friendsCall(path(g, "/mute"), "POST", { member: m.author, muted: true }));
    }),
    // Proof, for a parent, the school, the 3018 or the police: messages disappear, this doesn't.
    action("Copier (preuve)", async () => {
      const text = `[${at.toLocaleString("fr-FR")}] ${m.name} (#${m.author.slice(0, 12)}), groupe « ${g.name} » : ${m.text}`;
      try {
        await navigator.clipboard.writeText(text);
        say(g, "Copié avec la date et l'auteur. Une capture d'écran en plus est une bonne idée.");
      } catch {
        say(g, "Copie impossible ici : faites une capture d'écran.");
      }
      r.menu = null;
      redraw(g);
    }));
}

async function run(g, fn) {
  const r = room(g.id);
  r.menu = null;
  say(g, "");
  try {
    await fn();
  } catch (err) {
    say(g, err.message);
  }
  await load(g);
}

function say(g, text) {
  room(g.id).error = text;
  const el = document.getElementById(`chat-error-${g.id}`);
  if (el) el.textContent = text;
}

/** Redraws the list alone; stays at the bottom unless the reader scrolled up. */
function redraw(g) {
  const el = document.getElementById(`chat-list-${g.id}`);
  if (!el) return;
  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  const top = el.scrollTop;
  el.replaceChildren(...messageNodes(g, room(g.id)));
  el.scrollTop = atBottom ? el.scrollHeight : top;
}

async function load(g) {
  const r = room(g.id);
  try {
    const { messages } = await friendsCall(path(g), "GET", undefined, { quiet: true });
    if (r.loaded && JSON.stringify(messages) === JSON.stringify(r.list)) return;
    const first = !r.loaded;
    r.lookedAt = 0; // new messages on screen: tell the server they are read at the next tick
    r.list = messages;
    r.loaded = true;
    redraw(g);
    if (first) toBottom(g);
  } catch {
    // Left, closed or server down: the page's own refresh will show it.
  }
}

function toBottom(g) {
  const el = document.getElementById(`chat-list-${g.id}`);
  if (el) el.scrollTop = el.scrollHeight;
}

/** Runs while the list is on screen, then stops by itself. */
function poll(g) {
  const r = room(g.id);
  requestAnimationFrame(() => toBottom(g)); // the page was just rebuilt
  if (r.timer) return;
  const tick = async () => {
    if (!document.getElementById(`chat-list-${g.id}`)) {
      r.timer = null;
      r.lookedAt = 0;
      return;
    }
    if (!document.hidden) {
      await load(g);
      if (Date.now() - r.lookedAt > LOOK_MS) {
        r.lookedAt = Date.now();
        await friendsCall(path(g, "/look"), "POST", undefined, { quiet: true }).catch(() => {});
      }
    }
    r.timer = setTimeout(tick, POLL_MS);
  };
  r.timer = setTimeout(tick, 0);
}

// ---- Writing ----

function composer(g, r) {
  const send = async () => {
    const input = document.getElementById(`chat-input-${g.id}`);
    const text = input.value.trim();
    if (!text || r.sending) return;
    r.sending = true;
    say(g, "");
    try {
      await friendsCall(path(g), "POST", { text }, { quiet: true });
      // Only what was sent: more may have been typed while the relays answered.
      const now = document.getElementById(`chat-input-${g.id}`);
      r.draft = now && now.value.trim() !== text ? now.value : "";
      if (now) now.value = r.draft;
      await load(g);
      toBottom(g);
    } catch (err) {
      say(g, err.message);
    }
    r.sending = false;
    document.getElementById(`chat-input-${g.id}`)?.focus({ preventScroll: true });
  };
  return h("form", { class: "chat-form", onsubmit: (e) => (e.preventDefault(), send()) },
    h("textarea", { id: `chat-input-${g.id}`, rows: 2, maxlength: String(MAX_LENGTH), placeholder: "Votre message", "aria-label": "Votre message",
      oninput: (e) => (r.draft = e.target.value),
      // Enter sends, Shift+Enter makes a new line. Not while an accent or a word is being composed.
      onkeydown: (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          send();
        }
      } }, r.draft),
    h("button", { type: "submit" }, "Envoyer"));
}

// ---- Rules, muted people, leaving ----

function options(g, rerender) {
  const muted = g.members.filter((m) => g.chat.muted.includes(m.id));
  return h("details", { class: "chat-options small", id: `chat-options-${g.id}` },
    h("summary", {}, "Règles, aide et options"),
    rules(), help(),
    muted.length
      ? h("ul", { class: "list" }, muted.map((m) => h("li", { class: "row" }, h("span", {}, `${m.name} est masqué(e)`),
          h("button", { type: "button", class: "link-btn small", onclick: () => run(g, () => friendsCall(path(g, "/mute"), "POST", { member: m.id, muted: false })) }, "Afficher à nouveau"))))
      : null,
    h("button", { type: "button", class: "secondary small-btn danger", onclick: () => {
      const question = g.admin
        ? `Fermer la discussion de « ${g.name} » pour tout le monde ? Les messages seront effacés.`
        : "Quitter la discussion ? Vos messages seront effacés. Vous restez dans le groupe.";
      if (confirm(question)) toggle(g, false, rerender);
    } }, g.admin ? "Fermer la discussion" : "Quitter la discussion"));
}
