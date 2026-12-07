// « Cours du jour »: one day of classes, with the breaks between them, a summary
// line and arrows to look at the other days that have classes.
import { h, classList, sameDay, startOfDay, addDays, formatDay, formatTime, inDuration, emptyState, DAY } from "../lib.js";
import { classItem } from "../components.js";

/** A gap shorter than this between two classes is just the change of room: not shown. */
const MIN_BREAK_MS = 15 * 60_000;
/** From this length a break is "big": stronger look (free hour, lunch). */
const LONG_BREAK_MS = 55 * 60_000;
/** Break rows are drawn taller for longer breaks (px per minute, within these bounds), so a big gap is visible at a glance. */
const BREAK_PX_PER_MIN = 0.6;
const BREAK_MIN_PX = 26;
const BREAK_MAX_PX = 130;
const breakHeight = (ms) => Math.round(Math.min(BREAK_MAX_PX, Math.max(BREAK_MIN_PX, (ms / 60_000) * BREAK_PX_PER_MIN)));

/** A break that covers this time of day is the lunch break. */
const LUNCH_HOUR = 12.5;

/** Day picked with the arrows, per widget card (lost on reload, on purpose). */
const browsed = new Map(); // widget id -> { day: ms, base: ms }

/** The day the settings ask for: today, tomorrow, or today then the next day with classes. */
function baseDay(settings, classes, now) {
  if (settings.which === "today") return startOfDay(now);
  if (settings.which === "tomorrow") return addDays(startOfDay(now), 1);
  return startOfDay(classes.find((c) => c.endDate > now)?.startDate ?? now);
}

function dayTitle(day, now) {
  const diff = Math.round((startOfDay(day) - startOfDay(now)) / DAY);
  const label = formatDay(day);
  if (diff === 0) return `Aujourd'hui · ${label}`;
  if (diff === 1) return `Demain · ${label}`;
  if (diff === -1) return `Hier · ${label}`;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** "5 cours · 8:00 – 15:25 · 1 annulé · 1 évaluation" */
function summary(items) {
  const held = items.filter((c) => !c.canceled);
  const parts = [`${held.length} cours`];
  if (held.length) parts.push(`${formatTime(held[0].startDate)} – ${formatTime(held.at(-1).endDate)}`);
  const canceled = items.length - held.length;
  if (canceled) parts.push(`${canceled} annulé${canceled > 1 ? "s" : ""}`);
  const tests = held.filter((c) => c.test).length;
  if (tests) parts.push(`${tests} évaluation${tests > 1 ? "s" : ""}`);
  return parts.join(" · ");
}

function breakLabel(from, to) {
  const hour = (d) => d.getHours() + d.getMinutes() / 60;
  return hour(from) <= LUNCH_HOUR && hour(to) >= LUNCH_HOUR ? "Pause déjeuner" : "Pause";
}

/** Classes of the day with a « Pause » row in each real gap (and « maintenant » if we're in it). */
function dayRows(items, settings, now) {
  const rows = [];
  let lastEnd = null;
  for (const c of items) {
    if (settings.showBreaks && lastEnd && !c.canceled && c.startDate - lastEnd >= MIN_BREAK_MS) {
      const current = lastEnd <= now && now < c.startDate;
      const gap = c.startDate - lastEnd;
      rows.push(h("li", { class: `day-break ${current ? "current" : ""} ${gap >= LONG_BREAK_MS ? "long" : ""}`, style: { "min-height": `${breakHeight(gap)}px` } },
        h("span", {}, breakLabel(lastEnd, c.startDate)),
        h("span", { class: "muted small" }, current ? `encore ${inDuration(c.startDate - now)}` : inDuration(c.startDate - lastEnd))));
    }
    rows.push(classItem(c, { now, compact: settings.compact }));
    if (!c.canceled && (!lastEnd || c.endDate > lastEnd)) lastEnd = c.endDate;
  }
  return rows;
}

/** Holiday covering `day`, if the school calendar has one. */
function holidayOn(data, day) {
  return (data.holidays ?? []).find((hd) => new Date(hd.startDate) <= day && day < new Date(new Date(hd.endDate).getTime() + DAY));
}

function nothingThatDay(data, day) {
  const holiday = holidayOn(data, day);
  if (holiday) return emptyState(`Vacances${holiday.name ? ` : ${holiday.name}` : ""}.`);
  return emptyState("Pas de cours.");
}

export default {
  type: "day",
  title: "Cours du jour",
  description: "Les cours d'une journée avec les pauses, un résumé, et des flèches pour voir les autres jours.",
  needs: ["timetable"],
  defaults: { which: "next", showCanceled: true, showBreaks: true, compact: false },
  settings: [
    {
      key: "which",
      label: "Jour affiché",
      type: "select",
      options: [
        { value: "next", label: "Aujourd'hui puis le prochain jour de cours" },
        { value: "today", label: "Toujours aujourd'hui" },
        { value: "tomorrow", label: "Demain" },
      ],
    },
    { key: "showCanceled", label: "Afficher les cours annulés", type: "boolean" },
    { key: "showBreaks", label: "Afficher les pauses", type: "boolean" },
    { key: "compact", label: "Affichage compact", type: "boolean" },
  ],

  render(data, settings, ctx) {
    const now = new Date();
    const classes = classList(data).filter((c) => settings.showCanceled || !c.canceled);
    const classDays = [...new Set(classes.map((c) => startOfDay(c.startDate).getTime()))];
    const base = baseDay(settings, classes, now).getTime();
    const box = h("div", { class: "day-widget" });
    const key = ctx?.id ?? "preview";

    const draw = () => {
      // A new day (or new settings) brings the widget back to its own day.
      const picked = browsed.get(key);
      const day = new Date(picked?.base === base ? picked.day : base);
      const prev = classDays.filter((d) => d < day.getTime()).at(-1);
      const next = classDays.find((d) => d > day.getTime());
      const go = (d) => {
        if (d === base) browsed.delete(key);
        else browsed.set(key, { day: d, base });
        draw();
      };
      const items = classes.filter((c) => sameDay(c.startDate, day));
      box.replaceChildren(
        h("div", { class: "day-nav" },
          h("button", { type: "button", class: "icon-btn", disabled: prev === undefined, "aria-label": "Jour de cours précédent", onclick: () => go(prev) }, "‹"),
          h("p", { class: "day" }, dayTitle(day, now)),
          h("button", { type: "button", class: "icon-btn", disabled: next === undefined, "aria-label": "Jour de cours suivant", onclick: () => go(next) }, "›"),
          day.getTime() !== base ? h("button", { type: "button", class: "link-btn small", onclick: () => go(base) }, "Revenir") : null,
        ),
        ...(items.length
          ? [h("p", { class: "muted small day-summary" }, summary(items)), h("ul", { class: "list" }, dayRows(items, settings, now))]
          : [nothingThatDay(data, day)]),
      );
    };
    draw();
    return box;
  },
};
