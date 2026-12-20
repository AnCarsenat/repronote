// « Mon agenda »: the timetable in a calendar app (src/core/calendar.ts).
// On a computer: subscribe to a secret link, kept up to date by the calendar
// app itself. Elsewhere (phone, Google Agenda): download the file once.
import { h } from "./lib.js";
import { store, refresh, downloadFile } from "./state.js";
import { openModal } from "./components.js";

const ANDROID = () => store.state?.version?.platform === "android";

async function put(change) {
  await fetch("/api/calendar", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) });
  await refresh();
}

function body(close) {
  const wrap = h("div", { class: "cal" });
  const draw = () => {
    const cal = store.state?.calendar;
    if (!cal) return wrap.replaceChildren(h("p", {}, "Serveur local injoignable."));
    const path = `/api/calendar.ics?k=${cal.token}`;
    const http = `${location.origin}${path}`;
    const webcal = http.replace(/^https?:/, "webcal:");
    const copy = (text) => async (e) => {
      try {
        await navigator.clipboard.writeText(text);
        e.target.textContent = "Copié ✓";
      } catch {
        e.target.textContent = "Sélectionnez et copiez";
      }
    };
    const download = async () => {
      const ics = await (await fetch(path)).text();
      await downloadFile("emploi-du-temps.ics", "text/calendar; charset=utf-8", ics).catch(() => alert("Téléchargement impossible : serveur local injoignable."));
    };
    wrap.replaceChildren(
      h("p", {}, "Vos cours (les annulés marqués « Annulé »), vos évaluations dans l'agenda de votre choix, avec vos notes perso."),
      h("label", { class: "sh-check" },
        h("input", { type: "checkbox", checked: cal.homework, onchange: async (e) => (await put({ homework: e.target.checked }), draw()) }),
        "Ajouter aussi tous les devoirs (sur la journée où ils sont à rendre)"),
      ANDROID() ? null : h("section", { class: "cal-part" },
        h("h3", {}, "Sur cet ordinateur : toujours à jour"),
        h("p", { class: "small" }, "Abonnez votre agenda à ce lien (Thunderbird, Calendrier de macOS, Agenda GNOME, Outlook…) : il se met à jour tout seul, tant que repronote est ouvert."),
        h("div", { class: "copy-row" }, h("pre", { class: "update-cmd" }, webcal),
          h("button", { type: "button", class: "secondary small-btn", onclick: copy(webcal) }, "Copier")),
        h("div", { class: "sh-actions" },
          h("a", { class: "button small-btn", href: webcal }, "Ouvrir dans mon agenda"),
          h("button", { type: "button", class: "secondary small-btn", onclick: copy(http) }, "Copier en http://"))),
      h("section", { class: "cal-part" },
        h("h3", {}, ANDROID() ? "Dans l'agenda du téléphone" : "Sur un téléphone ou Google Agenda"),
        h("p", { class: "small" }, "Ils ne peuvent pas joindre cet appareil : téléchargez le fichier et ouvrez-le avec votre agenda. C'est une copie : recommencez quand l'emploi du temps change."),
        h("button", { type: "button", class: "secondary small-btn", onclick: download }, "Télécharger le fichier (.ics)")),
      h("p", { class: "set-hint" },
        "Le lien contient une clé secrète : ne le partagez pas. ",
        h("button", { type: "button", class: "link-btn", onclick: async () => {
          if (confirm("Créer un nouveau lien ? L'ancien ne marchera plus : il faudra réabonner votre agenda.")) (await put({ newToken: true }), draw());
        } }, "Nouveau lien")),
      h("div", { class: "modal-foot" }, h("span"), h("button", { type: "button", class: "secondary small-btn", onclick: close }, "Fermer")),
    );
  };
  draw();
  return wrap;
}

export const openCalendar = () => openModal("Mon agenda", (close) => body(close));
