// Pieces reused by several views and widgets.
import { h, FILE_KIND, subjectName, htmlToText, formatTime, formatDay, classTitle, subjectColor, looksLikeTest, sameDay, homeworkList, homeworkKey } from "./lib.js";
import { setHomeworkDone, savePersonalNote, data as currentData, store } from "./state.js";

// ---- Personal notes ----
//
// A few words of one's own on a homework item or a lesson. Kept on this device
// (src/store/personal-notes.ts). Keys follow the content, not Pronote's ids.

export const homeworkNoteKey = (a) => `hw:${homeworkKey(a)}`;
export const lessonNoteKey = (c) => `cl:${c.subject?.name ?? classTitle(c)}|${new Date(c.startDate).toISOString()}`;
export const personalNote = (key) => store.state?.personalNotes?.[key] ?? null;

const editingNotes = new Set();

/** The note, or a discreet « ajouter » link; it edits in place (the page around it isn't rebuilt). */
export function noteBox(key, label) {
  const box = h("div", { class: "pnote" });
  const id = `pnote-${[...key].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36)}`;
  const draw = (opening = false) => {
    const note = personalNote(key);
    if (editingNotes.has(key)) {
      const area = h("textarea", { id, rows: 2, maxlength: "2000", class: "pnote-input", placeholder: "Votre note (seulement sur cet appareil)",
        "aria-label": `Note perso : ${label}`, oninput: (e) => savePersonalNote(key, e.target.value, label) }, note?.text ?? "");
      box.replaceChildren(area, h("button", { type: "button", class: "link-btn small", onclick: () => (editingNotes.delete(key), draw()) }, "Fermer"));
      // Opened by a click: focus now, so the very first key typed lands in it.
      if (box.isConnected && opening) area.focus({ preventScroll: true });
    } else if (note) {
      box.replaceChildren(h("button", { type: "button", class: "pnote-text", title: "Modifier ma note", onclick: () => (editingNotes.add(key), draw(true)) }, `📝 ${note.text}`));
    } else {
      box.replaceChildren(h("button", { type: "button", class: "link-btn small pnote-add", onclick: () => (editingNotes.add(key), draw(true)) }, "＋ Note perso"));
    }
  };
  draw();
  return box;
}

/**
 * Link to a Pronote file through the local server, which renews the link
 * with the live session and keeps a copy for offline use. Web links (kind 0)
 * open directly.
 */
const decodeEntities = (t) => new DOMParser().parseFromString(String(t ?? ""), "text/html").documentElement.textContent;

export function fileLink(f, label = `📎 ${decodeEntities(f.name)}`) {
  if (f.kind === FILE_KIND.LINK) return h("a", { href: f.url, target: "_blank", rel: "noreferrer" }, `🔗 ${decodeEntities(f.name)}`);
  const href = `/api/file?id=${encodeURIComponent(f.id)}&n=${encodeURIComponent(f.name)}&u=${encodeURIComponent(f.url ?? "")}`;
  return h("a", { href, target: "_blank", rel: "noreferrer" }, label);
}

/** One homework with its checkbox. */
export function homeworkItem(a, { showDate = false } = {}) {
  const text = htmlToText(a.description);
  const box = h("input", {
    type: "checkbox",
    checked: Boolean(a.done),
    "aria-label": `Marquer « ${subjectName(a.subject?.name)} » comme fait`,
    onchange: (e) => setHomeworkDone(a.id, e.target.checked),
  });
  return h("li", { class: `hw ${a.done ? "done" : ""}`, style: { "--subject": subjectColor(a) } },
    h("label", { class: "hw-check" }, box),
    h("div", { class: "hw-body" },
      h("div", { class: "hw-head" },
        h("span", { class: "subject" }, subjectName(a.subject?.name)),
        looksLikeTest(a) ? h("span", { class: "tag test" }, "Évaluation") : null,
        a.pending || a.saving ? h("span", { class: "tag" }, a.saving ? "Envoi…" : "En attente") : null,
        showDate ? h("span", { class: "muted small" }, a.deadline.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" })) : null,
      ),
      text ? h("div", { class: "desc" }, text) : null,
      noteBox(homeworkNoteKey(a), `Devoir de ${subjectName(a.subject?.name)} pour le ${a.deadline.toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}`),
      a.attachments?.length
        ? h("div", { class: "files" },
            a.attachments.map((f) => fileLink(f)),
          )
        : null,
    ),
  );
}

/** One class: time, subject, room/teacher, status. */
export function classItem(c, { now = new Date(), compact = false } = {}) {
  const past = c.endDate <= now;
  const current = c.startDate <= now && now < c.endDate;
  const where = [...(c.classrooms ?? []), ...(c.teacherNames ?? [])].filter(Boolean).join(" · ");
  return h("li", {
    class: `class clickable ${c.canceled ? "canceled" : ""} ${past ? "past" : ""} ${current ? "current" : ""} ${compact ? "compact" : ""}`,
    style: { "--subject": subjectColor(c) },
    tabindex: "0",
    role: "button",
    onclick: () => openClassDetails(c),
    onkeydown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), openClassDetails(c)),
  },
    h("div", { class: "class-time" }, formatTime(c.startDate), h("span", { class: "muted" }, formatTime(c.endDate))),
    h("div", { class: "class-body" },
      h("div", { class: "class-title" }, classTitle(c)),
      where ? h("div", { class: "muted small" }, where) : null,
      h("div", { class: "tags" },
        c.canceled ? h("span", { class: "tag warn" }, c.status ?? "Annulé") : c.status ? h("span", { class: "tag" }, c.status) : null,
        c.test ? h("span", { class: "tag test" }, "Évaluation") : null,
        c.exempted ? h("span", { class: "tag" }, "Dispensé") : null,
      ),
    ),
  );
}

/**
 * Opens a modal dialog over the page (wherever you are scrolled).
 * `content` is a node or a function (close) => node. Returns close().
 */
export function openModal(title, content, { wide = false } = {}) {
  const dialog = h("dialog", { class: `modal ${wide ? "wide" : ""}`, "aria-label": title });
  const close = () => {
    dialog.close();
    dialog.remove();
  };
  dialog.append(
    h("div", { class: "modal-head" },
      h("h2", {}, title),
      h("button", { type: "button", class: "icon-btn", "aria-label": "Fermer", onclick: close }, "✕"),
    ),
    h("div", { class: "modal-body" }, typeof content === "function" ? content(close) : content),
  );
  // Click on the backdrop closes it.
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) close();
  });
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  document.body.append(dialog);
  dialog.showModal();
  return close;
}

/** Lesson content and homework linked to a class. */
function lessonExtras(c, data) {
  const subject = c.subject?.name;
  const resources = (data.resources ?? []).map((r) => ({ ...r, startDate: new Date(r.startDate) }));
  const resource =
    resources.find((r) => r.id === c.lessonResourceID) ??
    resources.find((r) => r.subject?.name === subject && Math.abs(r.startDate - c.startDate) < 60 * 60_000);
  const homework = homeworkList(data).filter((a) => a.subject?.name === subject);
  return {
    resource,
    dueThatDay: homework.filter((a) => sameDay(a.deadline, c.startDate)),
    givenThatDay: resource ? homework.filter((a) => a.resourceID === resource.id || (resource.haveAssignment && a.deadline > c.startDate && sameDay(new Date(resource.assignmentDeadline ?? 0), a.deadline))) : [],
  };
}

/** Details dialog for a class of the timetable. */
export function openClassDetails(c) {
  const data = currentData();
  const { resource, dueThatDay, givenThatDay } = lessonExtras(c, data);
  const rooms = (c.classrooms ?? []).join(", ");
  const row = (label, value) => (value ? h("div", { class: "detail-row" }, h("span", { class: "muted" }, label), h("span", {}, value)) : null);

  openModal(classTitle(c), [
    h("div", { class: "class-detail-head", style: { "--subject": subjectColor(c) } },
      h("div", { class: "detail-when" }, `${formatDay(c.startDate)} · ${formatTime(c.startDate)} – ${formatTime(c.endDate)}`),
      h("div", { class: "detail-room" }, h("span", { class: "muted small" }, "Salle"), h("strong", {}, rooms || "non précisée")),
      h("div", { class: "tags" },
        c.canceled ? h("span", { class: "tag warn" }, c.status ?? "Annulé") : c.status ? h("span", { class: "tag" }, c.status) : null,
        c.test ? h("span", { class: "tag test" }, "Évaluation") : null,
        c.exempted ? h("span", { class: "tag" }, "Dispensé") : null,
      ),
    ),
    h("section", { class: "detail-section" }, h("h3", {}, "Ma note"),
      noteBox(lessonNoteKey(c), `Cours de ${classTitle(c)} du ${c.startDate.toLocaleDateString("fr-FR", { day: "numeric", month: "long" })} à ${formatTime(c.startDate)}`)),
    h("div", { class: "detail-grid" },
      row("Professeur", (c.teacherNames ?? []).join(", ")),
      row("Personnel", (c.personalNames ?? []).join(", ")),
      row("Groupe", (c.groupNames ?? []).join(", ")),
      row("Remarque", c.notes),
      c.virtualClassrooms?.length
        ? row("Classe virtuelle", h("span", {}, c.virtualClassrooms.map((u) => h("a", { href: u, target: "_blank", rel: "noreferrer" }, "Rejoindre "))))
        : null,
    ),
    resource?.contents?.length
      ? h("section", { class: "detail-section" },
          h("h3", {}, "Contenu du cours"),
          resource.contents.map((ct) =>
            h("div", { class: "content-block" },
              h("div", { class: "subject" }, ct.title || ct.categoryText || "Contenu"),
              ct.description ? h("div", { class: "desc" }, htmlToText(ct.description)) : null,
              ct.files?.length ? h("div", { class: "files" }, ct.files.map((f) => fileLink(f))) : null,
            ),
          ),
        )
      : null,
    dueThatDay.length
      ? h("section", { class: "detail-section" }, h("h3", {}, "Devoirs pour ce cours"), h("ul", { class: "list" }, dueThatDay.map((a) => homeworkItem(a))))
      : null,
    givenThatDay.length
      ? h("section", { class: "detail-section" }, h("h3", {}, "Devoirs donnés pendant ce cours"), h("ul", { class: "list" }, givenThatDay.map((a) => homeworkItem(a, { showDate: true }))))
      : null,
  ]);
}

/** "Open in Pronote" button: the student space on the school's Pronote (ENT login there). */
export function pronoteButton(label = "Ouvrir dans Pronote ↗", cls = "secondary small-btn") {
  const base = store.state?.pronoteURL;
  if (!base) return null;
  return h("a", { class: `button ${cls}`, href: `${base}/eleve.html`, target: "_blank", rel: "noreferrer" }, label);
}
