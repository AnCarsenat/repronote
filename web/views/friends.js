// « Amis »: groups of friends or of a class who share their timetable,
// homework, tests and grades with each other, updated automatically and
// end-to-end encrypted (src/friends/). Each group card shows what the others
// share; what I share is chosen per group.
import { h, emptyState, formatAgo, formatTime, relativeDay, startOfDay, sameDay, homeworkList, subjectName, fmtNum } from "../lib.js";
import { store, friendsCall, data as currentData } from "../state.js";
import { chatPanel } from "./friends-chat.js";
import { createEditor, markdownView } from "../md-editor.js";

const KIND_LABEL = { friends: "Amis", class: "Classe" };
const SHARE_LABELS = [
  ["timetable", "Emploi du temps", "Vos cours des 3 prochaines semaines (matière, salle, annulations)"],
  ["homework", "Devoirs", "Les devoirs à venir"],
  ["tests", "Évaluations", "Les contrôles annoncés"],
  ["grades", "Notes", "Vos moyennes et vos dernières notes : à réserver à vos amis proches"],
];
const TABS = [
  ["now", "Maintenant"],
  ["homework", "Devoirs"],
  ["tests", "Évaluations"],
  ["grades", "Notes"],
  ["chat", "Discussion"],
];

// Transient UI state (the view is rebuilt every minute).
const ui = {
  tab: new Map(), // group id -> tab
  invite: new Map(), // group id -> invite code shown
  message: null, // { kind: "ok" | "bad", text, where }: shown in the card where the action happened
  busy: false,
  createKind: "friends",
  createName: "",
  joinCode: "",
  about: new Map(), // group id -> { description, readme } being edited (creator)
};

/** Runs an action; its result is shown in the card `where` (on a phone the top of the page is far away). */
async function act(rerender, where, fn, okText) {
  ui.busy = true;
  ui.message = null;
  rerender();
  try {
    const result = await fn();
    if (okText) ui.message = { kind: "ok", text: typeof okText === "function" ? okText(result) : okText, where };
  } catch (err) {
    ui.message = { kind: "bad", text: err.message, where };
  } finally {
    ui.busy = false;
    rerender();
  }
}

const lessonOf = ([start, length, subject, room, canceled, test]) => {
  const s = new Date(start * 60_000);
  return { start: s, end: new Date(s.getTime() + length * 60_000), subject, room, canceled: Boolean(canceled), test: Boolean(test) };
};

// ---- Top: who I am, create / join ----

function introCard(f, rerender) {
  return h("section", { class: "card friends-intro" },
    h("h2", {}, "Amis et classe"),
    h("p", { class: "muted" },
      "Partagez votre emploi du temps, vos devoirs, vos évaluations ou vos notes avec un groupe d'amis ou toute votre classe. ",
      "Tout se met à jour seul, même quand leur repronote est fermé. Les messages sont chiffrés : seuls les membres du groupe peuvent les lire."),
    h("label", { class: "field friends-name" },
      h("span", {}, "Votre nom pour vos groupes"),
      h("input", { id: "friends-name", type: "text", maxlength: 40, value: f.me.customName, placeholder: f.me.name,
        onchange: (e) => act(rerender, "intro", () => friendsCall("profile", "PUT", { name: e.target.value }), "Nom enregistré.") })),
    messageLine("intro"),
  );
}

function messageLine(where) {
  if (!ui.message || ui.message.where !== where) return null;
  return h("p", { class: ui.message.kind === "ok" ? "set-hint" : "error-text", role: "status" }, ui.message.text);
}

function createCard(rerender) {
  return h("section", { class: "card friends-actions" },
    h("div", {},
      h("h3", {}, "Créer un groupe"),
      h("div", { class: "segmented", role: "radiogroup", "aria-label": "Type de groupe" },
        ["friends", "class"].map((k) => h("label", { class: `seg ${ui.createKind === k ? "on" : ""}`, for: `friends-kind-${k}` },
          h("input", { type: "radio", id: `friends-kind-${k}`, name: "friends-kind", checked: ui.createKind === k, onchange: () => ((ui.createKind = k), rerender()) }),
          KIND_LABEL[k]))),
      h("p", { class: "set-hint" }, ui.createKind === "class"
        ? "Pour toute la classe : emploi du temps, devoirs et évaluations partagés par défaut."
        : "Pour quelques amis : seul l'emploi du temps est partagé par défaut."),
      h("div", { class: "friends-row" },
        h("input", { id: "friends-create-name", type: "text", maxlength: 40, value: ui.createName, placeholder: ui.createKind === "class" ? "Nom de la classe" : "Nom du groupe",
          oninput: (e) => (ui.createName = e.target.value) }),
        h("button", { type: "button", disabled: ui.busy, onclick: () => act(rerender, "create", async () => {
          const r = await friendsCall("groups", "POST", { name: ui.createName, kind: ui.createKind });
          ui.createName = "";
          ui.invite.delete(r.id);
          return r;
        }, "Groupe créé. Touchez « Inviter » pour obtenir le code à envoyer.") }, "Créer"))),
    h("div", {},
      h("h3", {}, "Rejoindre un groupe"),
      h("p", { class: "set-hint" }, "Collez le code d'invitation reçu (il commence par RNGRP1:)."),
      h("div", { class: "friends-row" },
        h("input", { id: "friends-join-code", type: "text", value: ui.joinCode, placeholder: "RNGRP1:…", autocomplete: "off", spellcheck: "false",
          oninput: (e) => (ui.joinCode = e.target.value) }),
        h("button", { type: "button", disabled: ui.busy, onclick: () => act(rerender, "create", async () => {
          const r = await friendsCall("join", "POST", { code: ui.joinCode });
          ui.joinCode = "";
          return r;
        }, (r) => `Vous avez rejoint « ${r.name} ».`) }, "Rejoindre"))),
    messageLine("create"),
  );
}

// ---- One group ----

function shareSettings(g, rerender) {
  return h("details", { class: "friends-share", id: `friends-share-${g.id}` },
    h("summary", {}, "Ce que je partage : ", SHARE_LABELS.filter(([k]) => g.share[k]).map(([, l]) => l.toLowerCase()).join(", ") || "rien"),
    h("ul", { class: "list" },
      SHARE_LABELS.map(([key, label, hint]) => {
        const id = `friends-${g.id}-${key}`;
        return h("li", { class: "row" },
          h("span", {}, h("label", { for: id }, label), h("span", { class: "set-hint" }, hint)),
          h("span", { class: "switch" },
            h("input", { type: "checkbox", role: "switch", id, checked: g.share[key], disabled: ui.busy,
              onchange: (e) => act(rerender, g.id, () => friendsCall(`groups/${g.id}`, "PUT", { share: { [key]: e.target.checked } }),
                e.target.checked ? `${label} partagé avec « ${g.name} ».` : `${label} n'est plus partagé avec « ${g.name} ».`) }),
            h("span", { class: "switch-track", "aria-hidden": "true" })));
      })));
}

/** For each member: in class now, free until…, or done for today. */
function nowTab(g) {
  const now = new Date();
  const rows = g.members.filter((m) => m.shared.timetable).map((m) => {
    const today = m.shared.timetable.map(lessonOf).filter((l) => !l.canceled && sameDay(l.start, now)).sort((a, b) => a.start - b.start);
    const current = today.find((l) => l.start <= now && now < l.end);
    const next = today.find((l) => l.start > now);
    return h("li", { class: "row" }, h("strong", {}, m.name), statusText(current, next));
  });
  if (!rows.length) return emptyState("Personne ne partage son emploi du temps dans ce groupe.");
  return h("ul", { class: "list" }, rows);
}

/**
 * This group and the « Emploi du temps partagé » plugin are the same data: say
 * it here, whatever the tab, with who appears there and whether I do for them.
 */
function timetableLink(g) {
  const sharing = g.members.filter((m) => m.shared.timetable).length;
  let who = "personne ne partage encore le sien";
  if (sharing === 1) who = "1 membre y apparaît";
  else if (sharing > 1) who = `${sharing} membres y apparaissent`;
  return h("a", { class: "friends-edt", href: "#/plugins/edt-partage" },
    h("span", {}, h("strong", {}, "Emploi du temps partagé"),
      h("span", { class: "muted small" }, `Relié à ce groupe : ${who}. ${g.share.timetable ? "Le vôtre est partagé." : "Le vôtre n'est pas partagé."}`)),
    h("span", { class: "friends-edt-open" }, "Voir la semaine →"));
}

function statusText(current, next) {
  if (current) return h("span", {}, `En cours : ${current.subject}${current.room ? ` (${current.room})` : ""} · jusqu'à ${formatTime(current.end)}`);
  if (next) return h("span", { class: "friends-free" }, `Libre jusqu'à ${formatTime(next.start)} (${next.subject})`);
  return h("span", { class: "muted" }, "Plus de cours aujourd'hui");
}

/** Same homework shared by several people is shown once, with who shared it; the ones missing from my Pronote are flagged. */
function homeworkTab(g) {
  const mine = new Set(homeworkList(currentData()).map((a) => `${startOfDay(a.deadline).getTime()}|${subjectName(a.subject?.name)}`));
  const merged = new Map();
  for (const m of g.members) {
    for (const a of m.shared.homework ?? []) {
      const day = startOfDay(new Date(a.d));
      const key = `${day.getTime()}|${a.s}|${a.t.slice(0, 80)}`;
      if (!merged.has(key)) merged.set(key, { day, s: a.s, t: a.t, who: [], missing: !mine.has(`${day.getTime()}|${a.s}`) });
      merged.get(key).who.push(m.name);
    }
  }
  const list = [...merged.values()].filter((a) => a.day >= startOfDay(new Date())).sort((a, b) => a.day - b.day);
  if (!list.length) return emptyState("Aucun devoir partagé à venir.");
  return h("ul", { class: "list" }, list.map((a) => h("li", {},
    h("div", { class: "row" }, h("strong", {}, `${relativeDay(a.day)} · ${a.s}`), a.missing ? h("span", { class: "tag warn", title: "Absent de votre Pronote : à vérifier" }, "Pas dans votre Pronote") : null),
    h("div", { class: "friends-text" }, a.t),
    h("div", { class: "muted small" }, `Partagé par ${a.who.join(", ")}`))));
}

function testsTab(g) {
  const merged = new Map();
  for (const m of g.members) {
    for (const t of m.shared.tests ?? []) {
      const day = startOfDay(new Date(t.d));
      const key = `${day.getTime()}|${t.s}`;
      if (!merged.has(key)) merged.set(key, { day, s: t.s, t: t.t, who: [] });
      merged.get(key).who.push(m.name);
    }
  }
  const list = [...merged.values()].filter((t) => t.day >= startOfDay(new Date())).sort((a, b) => a.day - b.day);
  if (!list.length) return emptyState("Aucune évaluation partagée à venir.");
  return h("ul", { class: "list" }, list.map((t) => h("li", {},
    h("div", { class: "row" }, h("strong", {}, `${relativeDay(t.day)} · ${t.s}`), h("span", { class: "tag test" }, "Évaluation")),
    t.t ? h("div", { class: "friends-text muted small" }, t.t) : null,
    h("div", { class: "muted small" }, t.who.join(", ")))));
}

function gradesTab(g) {
  const sharing = g.members.filter((m) => m.shared.grades);
  if (!sharing.length) return emptyState("Personne ne partage ses notes dans ce groupe.");
  return sharing.map((m) => h("div", { class: "friends-grades" },
    h("h4", {}, m.name, h("span", { class: "muted small" }, m.shared.grades.period ? ` · ${m.shared.grades.period}` : "")),
    h("ul", { class: "list" }, m.shared.grades.averages.map((a) => h("li", { class: "row" },
      h("span", {}, a.s),
      h("span", {}, h("strong", {}, fmtNum(a.v)), a.c != null ? h("span", { class: "muted small" }, ` · classe ${fmtNum(a.c)}`) : null)))),
    m.shared.grades.recent.length
      ? h("p", { class: "muted small" }, "Dernières notes : ", m.shared.grades.recent.slice(0, 6).map((r) => `${r.s} ${fmtNum(r.v)}/${fmtNum(r.o)}`).join(" · "))
      : null));
}

const TAB_RENDER = { now: nowTab, homework: homeworkTab, tests: testsTab, grades: gradesTab, chat: chatPanel };
const TAB_DATA = { now: "timetable", homework: "homework", tests: "tests", grades: "grades" };

const unreadBadge = (n) => (n ? h("span", { class: "count-badge", "aria-label": `${n} non lu${n > 1 ? "s" : ""}` }, n > 99 ? "99+" : String(n)) : null);

function groupTabs(g, rerender) {
  if (!g.members.length) return emptyState("Personne d'autre n'a encore rejoint ce groupe. Envoyez-leur le code d'invitation.");
  const available = TABS.filter(([k]) => k === "chat" || g.members.some((m) => m.shared[TAB_DATA[k]]));
  const current = available.some(([k]) => k === ui.tab.get(g.id)) ? ui.tab.get(g.id) : available[0][0];
  return [
    h("div", { class: "view-toolbar friends-tabs", role: "tablist" },
      available.map(([k, label]) => h("button", { type: "button", role: "tab", class: `chip ${k === current ? "active" : ""}`, "aria-selected": String(k === current),
        onclick: () => (ui.tab.set(g.id, k), rerender()) }, label, k === "chat" ? unreadBadge(g.chat.unread) : null))),
    h("div", { role: "tabpanel" }, TAB_RENDER[current](g, rerender)),
  ];
}

function membersList(g, rerender) {
  return h("details", { class: "friends-members", id: `friends-members-${g.id}` },
    h("summary", {}, `${g.members.length + 1} membre${g.members.length ? "s" : ""}`),
    h("ul", { class: "list" },
      h("li", { class: "row" }, h("span", {}, "Vous", g.admin ? h("span", { class: "tag" }, "créateur") : null),
        h("span", { class: "muted small" }, g.publishedAt ? `envoyé ${formatAgo(g.publishedAt)}` : "pas encore envoyé")),
      g.members.map((m) => h("li", { class: "row" },
        h("span", {}, m.name, m.creator ? h("span", { class: "tag" }, "créateur") : null, h("span", { class: "muted small", title: m.id }, ` #${m.id.slice(0, 6)}`)),
        h("span", {},
          h("span", { class: "muted small" }, `mis à jour ${formatAgo(m.at)}`),
          g.admin
            ? h("button", { type: "button", class: "link-btn small danger", disabled: ui.busy, onclick: () => {
                if (confirm(`Retirer ${m.name} du groupe ? Le groupe change de clé : ${m.name} ne verra plus rien de nouveau.`)) {
                  act(rerender, g.id, () => friendsCall(`groups/${g.id}/remove`, "POST", { member: m.id }), `${m.name} a été retiré(e).`);
                }
              } }, "Retirer")
            : null)))));
}

function inviteBox(g, rerender) {
  const code = ui.invite.get(g.id);
  if (!code) return null;
  return h("div", { class: "friends-invite" },
    h("p", { class: "small" }, "Envoyez ce code aux personnes à inviter (message privé). ", h("strong", {}, "Quiconque a ce code peut lire le groupe"), " : ne le publiez pas."),
    h("textarea", { readonly: true, rows: 3, id: `friends-code-${g.id}`, onfocus: (e) => e.target.select() }, code),
    h("div", { class: "friends-row" },
      h("button", { type: "button", class: "small-btn", onclick: async () => {
        try {
          await navigator.clipboard.writeText(code);
          ui.message = { kind: "ok", text: "Code copié.", where: g.id };
        } catch {
          ui.message = { kind: "ok", text: "Sélectionnez le code et copiez-le.", where: g.id };
        }
        rerender();
      } }, "Copier"),
      h("button", { type: "button", class: "secondary small-btn", onclick: () => (ui.invite.delete(g.id), rerender()) }, "Masquer")));
}

/** A group where nothing more can happen: the creator deleted it, or removed me. */
function endedCard(g, rerender) {
  return h("section", { class: "card friends-group" },
      h("h2", {}, g.name),
      h("p", { class: "muted" }, g.closed
        ? "Le créateur a supprimé ce groupe. Vos données partagées y ont été effacées."
        : "Vous avez été retiré(e) de ce groupe : vous ne recevez plus rien de nouveau."),
      h("button", { type: "button", class: "secondary small-btn", onclick: () => act(rerender, "top", () => friendsCall(`groups/${g.id}`, "DELETE"), "Groupe retiré de la liste.") }, "Retirer de la liste"));
}

/** « Quitter » for members; for the creator, leaving deletes the group for everyone, so it says so. */
function leaveButton(g, rerender) {
  if (g.admin) {
    return h("button", { type: "button", class: "secondary small-btn danger", disabled: ui.busy, onclick: () => {
      let others = "";
      if (g.members.length === 1) others = ` ${g.members[0].name} ne verra plus rien de ce groupe.`;
      else if (g.members.length > 1) others = ` Les ${g.members.length} autres membres ne verront plus rien de ce groupe.`;
      if (confirm(`Supprimer « ${g.name} » pour tout le monde ?${others} C'est définitif : il faudra créer un nouveau groupe.`)) {
        act(rerender, "top", () => friendsCall(`groups/${g.id}`, "DELETE"), `« ${g.name} » est supprimé pour tout le monde.`);
      }
    } }, "Supprimer le groupe");
  }
  return h("button", { type: "button", class: "secondary small-btn danger", disabled: ui.busy, onclick: () => {
    if (confirm(`Quitter « ${g.name} » ? Vos données partagées y seront effacées.`)) act(rerender, "top", () => friendsCall(`groups/${g.id}`, "DELETE"), `Vous avez quitté « ${g.name} ».`);
  } }, "Quitter");
}

/** The creator's description and README. The creator edits them here. */
function aboutSection(g, rerender) {
  const draft = ui.about.get(g.id);
  if (draft) return aboutEditor(g, draft, rerender);
  const readme = g.about?.readme;
  return [
    readme
      ? h("details", { class: "friends-about", id: `friends-about-${g.id}` },
          h("summary", {}, "À propos du groupe"),
          markdownView(readme))
      : null,
    g.admin
      ? h("button", { type: "button", class: "link-btn small friends-about-edit", onclick: () => {
          ui.about.set(g.id, { description: g.about?.description ?? "", readme: g.about?.readme ?? "" });
          rerender();
        } }, g.about ? "Modifier la présentation" : "Ajouter une description et une page de présentation")
      : null,
  ];
}

function aboutEditor(g, draft, rerender) {
  const save = () => act(rerender, g.id, async () => {
    await friendsCall(`groups/${g.id}`, "PUT", { about: draft });
    ui.about.delete(g.id);
  }, "Présentation enregistrée et envoyée aux membres.");
  return h("div", { class: "friends-about-form" },
    h("label", { class: "field" }, h("span", {}, "Description (une ligne)"),
      h("input", { type: "text", id: `friends-desc-${g.id}`, maxlength: 200, value: draft.description, placeholder: "Ex. : la TG3, pour les devoirs et les révisions",
        oninput: (e) => (draft.description = e.target.value) })),
    h("div", { class: "field" }, h("span", {}, "Page de présentation (Markdown : # titre, **gras**, - liste, [lien](https://…))"),
      createEditor(draft.readme, (text) => (draft.readme = text), { id: `friends-readme-${g.id}`, placeholder: "Règles du groupe, liens utiles (agenda de la classe, cours…)", className: "friends-readme-editor" })),
    h("p", { class: "set-hint" }, "Tous les membres la voient, chiffrée comme le reste. 8000 caractères au plus."),
    h("div", { class: "friends-row" },
      h("button", { type: "button", class: "small-btn", disabled: ui.busy, onclick: save }, "Enregistrer"),
      h("button", { type: "button", class: "secondary small-btn", onclick: () => (ui.about.delete(g.id), rerender()) }, "Annuler")));
}

function groupCard(g, rerender) {
  if (g.removedMe || g.closed) return endedCard(g, rerender);
  return h("section", { class: "card friends-group" },
    h("div", { class: "friends-head" },
      h("h2", {}, g.name, h("span", { class: `tag ${g.kind === "class" ? "test" : ""}` }, KIND_LABEL[g.kind])),
      h("div", { class: "friends-row" },
        h("button", { type: "button", class: "small-btn", disabled: ui.busy, onclick: () => act(rerender, g.id, async () => {
          const r = await friendsCall(`groups/${g.id}/invite`, "POST");
          ui.invite.set(g.id, r.code);
        }) }, "Inviter"),
        leaveButton(g, rerender))),
    g.about?.description ? h("p", { class: "friends-desc" }, g.about.description) : null,
    h("p", { class: "muted small" }, g.fetchedAt ? `Vérifié ${formatAgo(g.fetchedAt)}` : "Pas encore vérifié"),
    aboutSection(g, rerender),
    g.error ? h("p", { class: "error-text small" }, g.error) : null,
    messageLine(g.id),
    inviteBox(g, rerender),
    shareSettings(g, rerender),
    timetableLink(g),
    groupTabs(g, rerender),
    membersList(g, rerender),
  );
}

// ---- Bottom: relays ----

function relaysCard(f, rerender) {
  return h("details", { class: "card friends-relays", id: "friends-relays-card" },
    h("summary", {}, "Relais et confidentialité"),
    h("p", { class: "small" },
      "Les messages passent par des relais Nostr (des serveurs publics qui transmettent des messages courts). ",
      "Ils voient un contenu chiffré, l'heure, une clé anonyme créée pour repronote et, comme tout site, votre adresse IP : jamais vos données, vos messages ni votre nom. ",
      "La clé du groupe n'existe que dans les codes d'invitation."),
    h("label", { class: "field" }, h("span", {}, "Relais (un par ligne, wss://…)"),
      h("textarea", { id: "friends-relays", rows: 4, spellcheck: "false" }, f.relays.join("\n"))),
    h("div", { class: "friends-row" },
      h("button", { type: "button", class: "small-btn", disabled: ui.busy, onclick: () => act(rerender, "relays",
        () => friendsCall("profile", "PUT", { relays: document.getElementById("friends-relays").value.split(/\s+/).filter(Boolean) }), "Relais enregistrés.") }, "Enregistrer"),
      h("button", { type: "button", class: "secondary small-btn", onclick: () => (document.getElementById("friends-relays").value = f.defaultRelays.join("\n")) }, "Relais par défaut")),
    messageLine("relays"),
    h("p", { class: "set-hint" }, "Chaque groupe utilise aussi les relais de son code d'invitation : changer cette liste ne coupe pas vos groupes."));
}

export default {
  id: "amis",
  title: "Amis",
  /** Unread messages, next to the tab's name. */
  badge: () => unreadBadge((store.state?.friends?.groups ?? []).reduce((n, g) => n + (g.chat?.unread ?? 0), 0)),

  render(_data, rerender) {
    const f = store.state?.friends;
    if (!f) return emptyState("Chargement…");
    return [
      h("div", { class: "view-toolbar" },
        h("button", { type: "button", class: "small-btn", disabled: ui.busy || !f.groups.length,
          onclick: () => act(rerender, "top", () => friendsCall("refresh", "POST"), "À jour.") }, ui.busy ? "…" : "Actualiser les groupes")),
      messageLine("top"),
      introCard(f, rerender),
      f.groups.map((g) => groupCard(g, rerender)),
      createCard(rerender),
      relaysCard(f, rerender),
    ];
  },
};
