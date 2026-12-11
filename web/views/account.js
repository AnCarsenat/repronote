// « Mes données »: personal information, the calendar link, the e-mail search,
// the school directory, the AI assistant (MCP) setup and what is stored locally.
// Each card is built by its own function below; render() only lists them.
import { h, emptyState, formatAgo } from "../lib.js";
import { store } from "../state.js";

// The page is re-rendered often (see AGENTS.md): what the user is doing lives here.
let contacts = null; // the directory, loaded on demand
let contactsState = "idle"; // idle | loading | error
let contactsError = "";
let contactsQuery = "";
let emailsState = "idle"; // idle | loading | error ("Rechercher les adresses e-mail")
let emailsError = "";
// "Trouver une adresse e-mail": one search at a time.
const find = { q: "", state: "idle", error: "", results: null, searched: "" }; // state: idle | loading | error

/** Pronote lists these kinds of contacts; only they can be in the webmail directory. */
const SEARCHABLE_CONTACT_TYPES = ["Professeur", "Personnel"];

/** POSTs (or GETs) a JSON route and returns its body; throws the server's error message. */
async function fetchJSON(url, options) {
  const r = await fetch(url, options);
  const body = await r.json();
  if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
  return body;
}

async function searchAddress(rerender) {
  const q = find.q.trim();
  if (!q || find.state === "loading") return;
  find.state = "loading";
  find.error = "";
  rerender();
  try {
    const body = await fetchJSON("/api/email-search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ q }) });
    find.results = body.results;
    find.searched = q;
    find.state = "idle";
  } catch (err) {
    find.state = "error";
    find.error = err.message;
  }
  rerender();
}

/** Prefills the search with a contact from Pronote ("M. DUPONT P." -> "DUPONT P"). */
function searchFor(name, rerender) {
  find.q = name.replace(/\b(M|Mme|Mlle)\.?\s/g, "").replace(/\./g, "").trim();
  document.getElementById("email-find")?.scrollIntoView({ block: "center" });
  searchAddress(rerender);
}

/** Looks up every directory contact's e-mail through the webmail (slow: one request each). */
async function loadContactEmails(rerender) {
  emailsState = "loading";
  emailsError = "";
  rerender();
  try {
    contacts = await fetchJSON("/api/contacts/emails", { method: "POST" });
    emailsState = "idle";
  } catch (err) {
    emailsState = "error";
    emailsError = err.message;
  }
  rerender();
}

async function loadContacts(rerender) {
  contactsState = "loading";
  contactsError = "";
  rerender();
  try {
    contacts = await fetchJSON("/api/contacts");
    contactsState = "idle";
  } catch (err) {
    contactsState = "error";
    contactsError = directoryErrorText(err.message);
  }
  rerender();
}

/** The directory comes live from Pronote: say why it failed, in words. */
function directoryErrorText(message) {
  if (/log in again|login|session/i.test(message)) return "La connexion à Pronote a expiré : utilisez « Se reconnecter » dans le bandeau en haut, puis réessayez.";
  if (/offline|fetch failed|ENOTFOUND|ECONN|ETIMEDOUT|INTERNET|NETWORK/i.test(message)) return "Pas de connexion à Internet : l'annuaire vient directement de Pronote.";
  if (/Unexpected token|JSON/i.test(message)) return "Le serveur local ne répond pas correctement : relancez repronote.";
  return `Pronote n'a pas donné l'annuaire (${message}).`;
}

// ---- Small pieces ----

/** "Label: value" line, left out when there is no value. */
const detailRow = (label, value) => (value ? h("div", { class: "detail-row" }, h("span", { class: "muted" }, label), h("span", {}, value)) : null);

function copyButton(text) {
  return h("button", { type: "button", class: "secondary small-btn", onclick: async (e) => {
    try {
      await navigator.clipboard.writeText(text);
      e.target.textContent = "Copié ✓";
    } catch {
      e.target.textContent = "Copie impossible";
    }
  } }, "Copier");
}

/** Street lines, then "postal code city", then country, on one line. */
function postalAddress(a) {
  const cityLine = [a.postalCode, a.city].filter(Boolean).join(" ");
  return [...(a.address ?? []), cityLine, a.country].filter(Boolean).join(", ");
}

// ---- Cards ----

function personalInfoCard(a) {
  if (!a) return emptyState("Pas encore d'informations personnelles synchronisées.");
  // Pronote sends "+" when the phone number is empty.
  const phone = a.phone && a.phone !== "+" ? a.phone : null;
  return h("section", { class: "card wide" },
    h("h2", {}, "Informations personnelles"),
    h("div", { class: "detail-grid" },
      detailRow("Nom", a.name),
      detailRow("Classe", a.className),
      detailRow("Établissement", a.establishment),
      detailRow("INE", a.INE),
      detailRow("E-mail", a.email),
      detailRow("Téléphone", phone),
      detailRow("Adresse", postalAddress(a)),
    ),
    h("p", { class: "muted small" }, "Pour modifier ces informations, passez par Pronote ou le secrétariat."),
  );
}

function calendarCard(a) {
  if (!a?.iCalURL) return null;
  return h("section", { class: "card wide" },
    h("h2", {}, "Emploi du temps dans votre agenda"),
    h("p", { class: "muted small" }, "Lien iCal fourni par Pronote : ajoutez-le dans Google Agenda, Thunderbird, l'app Calendrier… Il est personnel, ne le partagez pas."),
    h("div", { class: "copy-row" }, h("code", {}, a.iCalURL), copyButton(a.iCalURL)),
  );
}

function emailFinderCard(rerender) {
  const loading = find.state === "loading";
  return h("section", { class: "card wide email-find" },
    h("h2", {}, "Trouver une adresse e-mail"),
    h("p", { class: "muted small" }, "Un professeur, un personnel… Tapez son nom, son prénom, ou les deux (dans n'importe quel ordre). repronote cherche dans l'annuaire du webmail de l'ENT ; la première fois, connectez-vous au webmail dans la fenêtre qui s'ouvre."),
    h("form", { class: "email-find-form", role: "search", onsubmit: (e) => {
      e.preventDefault();
      searchAddress(rerender);
    } },
      h("input", { type: "search", id: "email-find", class: "search", placeholder: "Ex. : Dupont, Marie Durand, Martin J.", value: find.q, autocomplete: "off",
        "aria-label": "Nom à chercher", oninput: (e) => (find.q = e.target.value) }),
      h("button", { type: "submit", class: "small-btn", disabled: loading }, loading ? "Recherche…" : "Chercher")),
    find.state === "error" ? h("p", { class: "error-text small", role: "alert" }, find.error) : null,
    emailSearchResults(),
  );
}

/** The results of the last search: nothing yet, nobody found, or the list (best match first). */
function emailSearchResults() {
  const results = find.results;
  if (!results) return null;
  if (!results.length) {
    return h("p", { class: "muted small", "aria-live": "polite" }, `Aucun résultat pour « ${find.searched} ». Essayez le nom seul, ou une autre orthographe.`);
  }
  // Highlight the first result only when it clearly matches better than the next one.
  const [first, second] = results;
  const clearWinner = first.score > 0 && (!second || first.score > second.score);
  return [
    results.length > 1 ? h("p", { class: "muted small" }, `${results.length} personnes trouvées, la plus proche en premier.`) : null,
    h("ul", { class: "email-results", "aria-live": "polite", "aria-label": `${results.length} résultat(s)` },
      results.map((r, i) => h("li", { class: i === 0 && clearWinner ? "best" : "" },
        h("div", {}, h("strong", {}, r.name), r.type ? h("span", { class: "muted small" }, ` · ${r.type}`) : null),
        h("div", { class: "copy-row" }, h("a", { href: `mailto:${r.email}` }, r.email), copyButton(r.email))))),
  ];
}

function directoryCard(rerender) {
  return h("section", { class: "card wide" },
    h("div", { class: "row" },
      h("h2", {}, "Annuaire de l'établissement"),
      h("div", { class: "contacts-actions" },
        h("button", { type: "button", class: "secondary small-btn", disabled: emailsState === "loading", onclick: () => loadContactEmails(rerender) },
          emailsState === "loading" ? "Connexion au webmail…" : "Rechercher les adresses e-mail"),
        h("a", { class: "button small-btn", href: "/api/contacts.csv", download: "" }, "Exporter (CSV)"),
      ),
    ),
    h("p", { class: "muted small" }, "Toutes les personnes que vous pouvez contacter par la messagerie Pronote : professeurs (avec leurs matières), personnels (avec leur fonction). Pronote ne donne pas les e-mails : « Rechercher les adresses e-mail » ouvre le webmail de l'ENT (connectez-vous dans la fenêtre) et cherche chaque personne de cette liste, une par une, avec l'autocomplétion du webmail."),
    emailsState === "loading" ? h("p", { class: "banner info" }, "Connectez-vous au webmail dans la fenêtre qui s'est ouverte, puis patientez (environ une demi-seconde par personne).") : null,
    emailsState === "error" ? h("p", { class: "error-text" }, `Échec : ${emailsError}`) : null,
    contacts ? contactsTable(rerender) : showDirectoryButton(rerender),
  );
}

function showDirectoryButton(rerender) {
  let label = "Afficher l'annuaire";
  if (contactsState === "loading") label = "Chargement…";
  else if (contactsState === "error") label = "Échec — réessayer";
  return [
    h("button", { type: "button", class: "secondary small-btn", disabled: contactsState === "loading", onclick: () => loadContacts(rerender) }, label),
    contactsState === "error" ? h("p", { class: "error-text small", role: "alert" }, contactsError) : null,
  ];
}

function contactsTable(rerender) {
  const query = contactsQuery.toLowerCase();
  const shown = contacts.filter((c) => !query || `${c.name} ${c.subjects} ${c.function} ${c.type}`.toLowerCase().includes(query));
  return [
    h("input", {
      type: "search", class: "search contacts-search", placeholder: "Rechercher un nom, une matière…", value: contactsQuery,
      oninput: (e) => {
        contactsQuery = e.target.value;
        rerender();
        // The re-render replaced the input: put the focus and caret back.
        requestAnimationFrame(() => {
          const el = document.querySelector(".contacts-search");
          el?.focus();
          el?.setSelectionRange(contactsQuery.length, contactsQuery.length);
        });
      },
    }),
    h("table", { class: "contacts" },
      h("thead", {}, h("tr", {}, h("th", {}, "Nom"), h("th", {}, "Type"), h("th", {}, "Matières / fonction"), h("th", {}, "E-mail"))),
      h("tbody", {},
        shown.map((c) => h("tr", {},
          h("td", {}, c.name, c.principal ? h("span", { class: "tag" }, "prof. principal") : null),
          h("td", { class: "muted small" }, c.type),
          h("td", { class: "small" }, c.subjects || c.function || ""),
          h("td", { class: "small contact-email" }, contactEmail(c, rerender)))),
      ),
    ),
  ];
}

/** The e-mail cell: the address, possible matches to check, a « Chercher » button, or a dash. */
function contactEmail(c, rerender) {
  if (c.email) return h("a", { href: `mailto:${c.email}` }, c.email);
  if (c.emailCandidates?.length) {
    return [
      h("span", { class: "tag warn" }, "à vérifier"),
      c.emailCandidates.map((x) => h("div", { class: "muted" }, `${x.name} — `, h("a", { href: `mailto:${x.email}` }, x.email))),
    ];
  }
  if (SEARCHABLE_CONTACT_TYPES.includes(c.type)) {
    return h("button", { type: "button", class: "link-btn small", onclick: () => searchFor(c.name, rerender) }, "Chercher");
  }
  return h("span", { class: "muted" }, "–");
}

function assistantCard() {
  const mcpURL = `${location.origin}/mcp`;
  const claudeCommand = `claude mcp add --transport http repronote ${mcpURL}`;
  const copyLine = (label, text) => h("div", { class: "detail-row" }, h("span", { class: "muted" }, label), h("span", { class: "copy-row" }, h("code", {}, text), copyButton(text)));
  return h("section", { class: "card wide" },
    h("h2", {}, "Assistant IA (MCP)"),
    h("p", { class: "muted small" }, "Permet à un assistant IA (Claude, ou tout client MCP) de lire vos devoirs, emploi du temps, notes, informations… et de cocher des devoirs. Il se connecte à repronote sur cet ordinateur ; rien ne passe par un autre serveur que celui de l'assistant."),
    h("div", { class: "detail-grid" }, copyLine("Adresse MCP", mcpURL), copyLine("Claude Code", claudeCommand)),
    h("p", { class: "muted small" }, "repronote doit être ouvert pendant que l'assistant l'utilise. Outils : get_today, get_timetable, get_homework, set_homework_done, get_grades, get_news, mark_news_read, get_notebook, get_lesson_contents, list_documents, sync_now."),
  );
}

function storedDataCard(data) {
  const kinds = Object.entries(store.state?.data ?? {}).filter(([k]) => k !== "syncWarnings");
  const warnings = Object.entries(data.syncWarnings ?? {});
  return h("section", { class: "card wide" },
    h("h2", {}, "Données enregistrées sur cet ordinateur"),
    h("p", { class: "muted small" }, `Dernière synchronisation réussie ${formatAgo(store.state?.lastSuccessfulSync)}. Tout est gardé sur cet appareil et reste utilisable hors ligne.`),
    store.state?.dataDir ? h("div", { class: "copy-row" }, h("span", { class: "muted small" }, "Dossier :"), h("code", {}, store.state.dataDir), copyButton(store.state.dataDir)) : null,
    h("table", { class: "kinds" },
      h("tbody", {}, kinds.map(([k, v]) => h("tr", {}, h("td", {}, k), h("td", { class: "muted small" }, `mis à jour ${formatAgo(v.fetchedAt)}`)))),
    ),
    warnings.length
      ? h("details", { id: "account-sync-warnings" }, h("summary", {}, `${warnings.length} donnée(s) non récupérée(s) à la dernière synchro`),
          h("ul", {}, warnings.map(([k, msg]) => h("li", { class: "small" }, `${k} : ${msg}`))))
      : null,
    h("p", {}, h("a", { class: "doc-open", href: "/api/export" }, "Exporter toutes mes données (JSON)")),
  );
}

export default {
  id: "donnees",
  title: "Mes données",

  render(data, rerender) {
    return [
      personalInfoCard(data.account),
      calendarCard(data.account),
      emailFinderCard(rerender),
      directoryCard(rerender),
      assistantCard(),
      storedDataCard(data),
    ];
  },
};
