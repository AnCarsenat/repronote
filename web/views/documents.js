// « Documents »: report cards (by school year), the digital locker (casier)
// with a category filter, and the school's documents that only Pronote can
// generate. Each section is built by its own function; render() lists them.
import { h, emptyState, FILE_KIND } from "../lib.js";
import { pronoteButton } from "../components.js";

let category = ""; // locker filter, kept across re-renders ("" = all)

const bulletinLink = (b) =>
  `/api/doc/bulletin?ident=${encodeURIComponent(b.ident)}&n=${encodeURIComponent(b.file)}&period=${encodeURIComponent(b.period ?? "")}&year=${encodeURIComponent(b.year ?? "")}`;
const casierLink = (f) => `/api/doc/casier?id=${encodeURIComponent(f.id)}&n=${encodeURIComponent(f.name)}`;
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }) : "");
const isLink = (f) => f.kind === FILE_KIND.LINK;

/** Report cards grouped by school year, most recent year first. */
function bulletinsByYear(bulletins) {
  const years = new Map();
  for (const b of [...bulletins].sort((a, b) => (b.yearStart ?? 0) - (a.yearStart ?? 0))) {
    if (!years.has(b.year)) years.set(b.year, []);
    years.get(b.year).push(b);
  }
  return years;
}

function toolbar(docs) {
  // Web links aren't files: nothing to put in the ZIP for them.
  const downloadable = docs.bulletins.length + docs.files.filter((f) => !isLink(f)).length;
  return h("div", { class: "view-toolbar" },
    h("a", { class: "button small-btn", href: "/api/documents.zip", download: "", "aria-disabled": downloadable ? false : "true", onclick: (e) => downloadable || e.preventDefault() },
      "Tout télécharger (ZIP)"),
    h("span", { class: "muted small" }, "Bulletins, casier et pièces jointes des devoirs et informations. Peut prendre un moment la première fois."));
}

function bulletinsCard(bulletins) {
  const yearBlock = ([year, list]) =>
    h("div", { class: "doc-year" },
      h("p", { class: "day" }, year ?? "Année inconnue"),
      h("ul", { class: "list" },
        list.map((b) =>
          h("li", { class: "row" },
            h("div", {}, h("div", { class: "subject" }, `${b.label} — ${b.period ?? ""}`), h("div", { class: "muted small" }, b.className ?? "")),
            h("a", { class: "doc-open", href: bulletinLink(b), target: "_blank", rel: "noreferrer" }, "Ouvrir le PDF")))));
  return h("section", { class: "card wide" },
    h("h2", {}, `Bulletins (${bulletins.length})`),
    bulletins.length ? [...bulletinsByYear(bulletins)].map(yearBlock) : emptyState("Aucun bulletin publié."),
    h("p", { class: "muted small" }, "Le PDF est généré par Pronote à la première ouverture, puis gardé sur cet ordinateur (disponible hors ligne)."),
  );
}

function lockerCard(allFiles, rerender) {
  const categories = [...new Set(allFiles.map((f) => f.category?.name).filter(Boolean))].sort();
  const files = allFiles
    .filter((f) => !category || f.category?.name === category)
    .sort((a, b) => new Date(b.date ?? 0) - new Date(a.date ?? 0));
  const filter = categories.length > 1
    ? h("select", { "aria-label": "Catégorie", onchange: (e) => ((category = e.target.value), rerender()) },
        h("option", { value: "" }, "Toutes les catégories"),
        categories.map((c) => h("option", { value: c, selected: c === category }, c)))
    : null;
  return h("section", { class: "card wide" },
    h("div", { class: "row" }, h("h2", {}, `Casier numérique (${allFiles.length})`), filter),
    files.length ? h("ul", { class: "list" }, files.map(lockerItem)) : emptyState("Aucun document."),
  );
}

function lockerItem(f) {
  const open = isLink(f) && f.url
    ? h("a", { class: "doc-open", href: f.url, target: "_blank", rel: "noreferrer" }, "Ouvrir le lien")
    : h("a", { class: "doc-open", href: casierLink(f), target: "_blank", rel: "noreferrer" }, "Ouvrir");
  return h("li", { class: "row" },
    h("div", { class: "doc-main" },
      h("div", { class: "doc-title" }, f.unread ? h("span", { class: "unread-dot", title: "Non lu" }) : null, f.name),
      h("div", { class: "muted small" },
        f.category ? h("span", { class: "dot-subject", style: { "--subject": f.category.color ?? "var(--muted)" } }) : null,
        [f.category?.name, fmtDate(f.date)].filter(Boolean).join(" · "),
      ),
      f.memo ? h("div", { class: "desc" }, f.memo) : null,
    ),
    open,
  );
}

/** Documents Pronote generates on demand (certificates…): only Pronote can download them. */
function schoolDocumentsCard(generated) {
  if (!generated.length) return null;
  return h("section", { class: "card wide" },
    h("h2", {}, "Documents de l'établissement"),
    h("ul", { class: "list" },
      generated.map((d) =>
        h("li", { class: "row" },
          h("div", {},
            h("div", { class: "doc-title" }, d.unread ? h("span", { class: "unread-dot" }) : null, d.name),
            h("div", { class: "muted small" }, [d.category?.name, d.to ? `disponible jusqu'au ${fmtDate(d.to)}` : null].filter(Boolean).join(" · ")),
          ),
          pronoteButton("Télécharger dans Pronote ↗")))),
  );
}

export default {
  id: "documents",
  title: "Documents",

  render(data, rerender) {
    const docs = data.documents;
    if (!docs) return emptyState("Pas encore de documents synchronisés.");
    return [
      toolbar(docs),
      bulletinsCard(docs.bulletins),
      lockerCard(docs.files, rerender),
      schoolDocumentsCard(docs.generated),
    ];
  },
};
