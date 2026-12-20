// « Recherche »: one search box over everything synced: homework, news,
// lessons, lesson contents, grades, documents and the student's own notes.
// Opened from 🔎 in the top bar, or the « / » key. Not a tab.
import { h, emptyState, htmlToText, homeworkList, classList, classTitle, subjectName, formatDay, formatTime, gradeText, fmtNum, homeworkKey as homeworkKeyOf } from "../lib.js";
import { homeworkItem, openClassDetails, lessonNoteKey, personalNote } from "../components.js";
import { store, data as currentData } from "../state.js";

const MAX_PER_KIND = 8;
let query = "";
const expanded = new Set(); // kinds showing all their results

/** Lower case, no accents: « élève » finds « Eleve ». */
const fold = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Every word must appear somewhere in the text. */
const matches = (words, text) => {
  const t = fold(text);
  return words.every((w) => t.includes(w));
};

/** A piece of text around the first hit, with the words highlighted. */
function snippet(text, words, size = 160) {
  const plain = String(text ?? "").replace(/\s+/g, " ").trim();
  const folded = fold(plain);
  const first = Math.min(...words.map((w) => folded.indexOf(w)).filter((i) => i >= 0), plain.length);
  const start = Math.max(0, first - 40);
  const part = (start ? "…" : "") + plain.slice(start, start + size) + (start + size < plain.length ? "…" : "");
  // Same length folded (accents removed one for one), so positions line up.
  const f = fold(part);
  const marks = [];
  for (const w of words) for (let i = f.indexOf(w); i >= 0; i = f.indexOf(w, i + 1)) marks.push([i, i + w.length]);
  marks.sort((a, b) => a[0] - b[0]);
  const out = [];
  let at = 0;
  for (const [s, e] of marks) {
    if (s < at) continue;
    out.push(part.slice(at, s), h("mark", {}, part.slice(s, e)));
    at = e;
  }
  out.push(part.slice(at));
  return out;
}

const link = (href, title, text, words, meta) =>
  h("li", {}, h("a", { class: "search-hit", href },
    h("strong", {}, snippet(title, words, 90)),
    meta ? h("span", { class: "muted small" }, meta) : null,
    text ? h("span", { class: "small" }, snippet(text, words)) : null));

/** Each kind: its title and the results for these words. */
function results(data, words) {
  const notes = store.state?.personalNotes ?? {};
  const kinds = [];

  kinds.push(["Devoirs", homeworkList(data)
    .filter((a) => matches(words, `${a.subject?.name} ${htmlToText(a.description)} ${notes[`hw:${homeworkKeyOf(a)}`]?.text ?? ""}`))
    .sort((a, b) => Math.abs(a.deadline - Date.now()) - Math.abs(b.deadline - Date.now()))
    .map((a) => homeworkItem(a, { showDate: true }))]);

  kinds.push(["Mes notes perso", Object.entries(notes)
    .filter(([, n]) => matches(words, `${n.text} ${n.label}`))
    .sort((a, b) => b[1].at - a[1].at)
    .map(([, n]) => h("li", {}, h("div", { class: "search-hit" }, h("strong", {}, snippet(n.text, words, 120)), h("span", { class: "muted small" }, n.label))))]);

  const news = data.news?.items ?? [];
  kinds.push(["Informations", news
    .filter((i) => matches(words, `${i.title} ${i.author} ${i.category} ${htmlToText(i.content ?? "")}`))
    .map((i) => link(`#/infos/${encodeURIComponent(i.key)}`, i.title || "Information", htmlToText(i.content ?? ""), words, [i.category, i.author].filter(Boolean).join(" · ")))]);

  kinds.push(["Cours", classList(data)
    .filter((c) => matches(words, `${classTitle(c)} ${(c.classrooms ?? []).join(" ")} ${(c.teacherNames ?? []).join(" ")} ${c.status ?? ""} ${c.notes ?? ""} ${personalNote(lessonNoteKey(c))?.text ?? ""}`))
    .sort((a, b) => Math.abs(a.startDate - Date.now()) - Math.abs(b.startDate - Date.now()))
    .map((c) => h("li", {}, h("button", { type: "button", class: "search-hit", onclick: () => openClassDetails(c) },
      h("strong", {}, snippet(classTitle(c), words, 90)),
      h("span", { class: "muted small" }, `${formatDay(c.startDate)} · ${formatTime(c.startDate)} · ${[...(c.classrooms ?? []), ...(c.teacherNames ?? [])].join(" · ")}`))))]);

  kinds.push(["Contenus de cours", (data.resources ?? []).flatMap((r) => (r.contents ?? []).map((ct) => ({ r, ct })))
    .filter(({ r, ct }) => matches(words, `${r.subject?.name} ${ct.title} ${ct.categoryText} ${htmlToText(ct.description)}`))
    .map(({ r, ct }) => link("#/contenus", ct.title || ct.categoryText || "Contenu", htmlToText(ct.description), words, `${subjectName(r.subject?.name)} · ${new Date(r.startDate).toLocaleDateString("fr-FR")}`))]);

  kinds.push(["Notes", Object.values(data.grades?.byPeriod ?? {}).flatMap((p) => p.grades ?? [])
    .filter((g) => matches(words, `${g.subject?.name} ${g.comment ?? ""}`))
    .map((g) => link("#/notes", `${subjectName(g.subject?.name)} : ${gradeText(g.value)}${g.outOf?.points ? `/${fmtNum(g.outOf.points)}` : ""}`, g.comment, words, new Date(g.date).toLocaleDateString("fr-FR")))]);

  const docs = data.documents;
  kinds.push(["Documents", [...(docs?.bulletins ?? []), ...(docs?.files ?? []), ...(docs?.generated ?? [])]
    .filter((f) => matches(words, `${f.name} ${f.category ?? ""}`))
    .map((f) => link("#/documents", f.name, "", words, f.category))]);

  return kinds.filter(([, list]) => list.length);
}

/** The results part alone: typing redraws only this, never the box being typed in. */
function resultNodes(data) {
  const words = fold(query).split(/\s+/).filter((w) => w.length >= 2);
  if (!words.length) return [emptyState("Tapez au moins 2 lettres. Astuce : la touche « / » ouvre la recherche depuis n'importe quelle page.")];
  const found = results(data, words);
  const total = found.reduce((n, [, list]) => n + list.length, 0);
  return [
    h("p", { class: "muted small", role: "status" }, total ? `${total} résultat${total > 1 ? "s" : ""}` : "Aucun résultat."),
    found.map(([kind, list]) => h("section", { class: "card wide search-kind" },
      h("h2", {}, kind, h("span", { class: "muted small" }, ` ${list.length}`)),
      h("ul", { class: "list" }, expanded.has(kind) ? list : list.slice(0, MAX_PER_KIND)),
      list.length > MAX_PER_KIND && !expanded.has(kind)
        ? h("button", { type: "button", class: "secondary small-btn", onclick: () => (expanded.add(kind), redraw()) }, `Voir les ${list.length}`)
        : null)),
  ];
}

function redraw() {
  document.getElementById("search-results")?.replaceChildren(...resultNodes(currentData()).flat());
}

export default {
  id: "recherche",
  title: "Recherche",
  noTab: true,

  render(data) {
    // Arriving on the page (the box isn't on screen yet): cursor in it, last search selected (typing replaces it).
    if (!document.getElementById("search-q")) {
      requestAnimationFrame(() => {
        const box = document.getElementById("search-q");
        box?.focus();
        box?.select();
      });
    }
    return [
      h("div", { class: "search-box" },
        h("input", { id: "search-q", type: "search", value: query, placeholder: "Rechercher dans les devoirs, informations, cours, notes, documents…", "aria-label": "Rechercher", autocomplete: "off",
          oninput: (e) => ((query = e.target.value), expanded.clear(), redraw()) })),
      h("div", { id: "search-results" }, resultNodes(data)),
    ];
  },
};
