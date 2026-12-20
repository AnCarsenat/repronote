import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Store } from "../store/store.ts";
import { homeworkKey } from "../store/sync.ts";
import { personalNotes } from "../store/personal-notes.ts";

/**
 * The timetable as a calendar (iCalendar, .ics), for calendar apps.
 * - A secret link (`/api/calendar.ics?k=…`) that calendar apps on this computer
 *   subscribe to: they read it again by themselves, so it stays up to date.
 *   Calendars on other devices (Google Agenda, a phone) can't reach this
 *   computer: for them, the same file is downloaded once.
 * - Lessons (canceled ones marked so), tests, and optionally homework as
 *   all-day events. Personal notes go in the description.
 */

export type CalendarSettings = { token: string; homework: boolean };
const SETTING = "calendar";

export function calendarSettings(store: Store): CalendarSettings {
  const s = store.getSetting<Partial<CalendarSettings>>(SETTING) ?? {};
  if (typeof s.token === "string" && /^[A-Za-z0-9_-]{32,}$/.test(s.token)) return { token: s.token, homework: s.homework === true };
  const fresh = { token: randomBytes(24).toString("base64url"), homework: s.homework === true };
  store.setSetting(SETTING, fresh);
  return fresh;
}

/** `newToken`: the old link stops working (shared it by mistake). */
export function updateCalendar(store: Store, change: { homework?: unknown; newToken?: unknown }): CalendarSettings {
  const s = calendarSettings(store);
  const next = {
    token: change.newToken === true ? randomBytes(24).toString("base64url") : s.token,
    homework: typeof change.homework === "boolean" ? change.homework : s.homework,
  };
  store.setSetting(SETTING, next);
  return next;
}

export function tokenMatches(store: Store, given: string | null): boolean {
  const a = Buffer.from(calendarSettings(store).token);
  const b = Buffer.from(given ?? "");
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---- iCalendar ----

const TEST_WORDS = /(^|[^a-zà-öø-ÿœæ])(contr[ôo]le|ds|devoir surveill[ée]|[ée]valuation|interro(gation)?|bac blanc|examen)([^a-zà-öø-ÿœæ]|$)/i;
const text = (html: unknown) => String(html ?? "").replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').trim();
const subject = (s: any) => {
  const parts = String(s?.name ?? "Cours").split(" > ");
  return parts.length === 2 && parts[0] === parts[1] ? parts[0] : parts.join(" › ");
};
/** RFC 5545 text: backslash, ; , and new lines escaped. */
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const utc = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const day = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
const uid = (s: string) => `${Buffer.from(s).toString("base64url").slice(0, 60)}@repronote`;

/** Lines over 75 bytes are folded (continuation lines start with a space). */
function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = "";
    }
    cur += ch;
  }
  out.push(cur);
  return out.join("\r\n ");
}

export function buildCalendar(store: Store, settings = calendarSettings(store)): string {
  const notes = personalNotes(store);
  const stamp = utc(new Date());
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//repronote//FR", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:Emploi du temps (repronote)", "X-WR-TIMEZONE:Europe/Paris", "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"];
  const event = (fields: string[]) => lines.push("BEGIN:VEVENT", `DTSTAMP:${stamp}`, ...fields, "END:VEVENT");

  for (const c of store.get<any[]>("timetable") ?? []) {
    if (!c.startDate || !c.endDate) continue;
    const start = new Date(c.startDate);
    const name = c.subject ? subject(c.subject) : String(c.title ?? "Activité");
    const note = notes[`cl:${c.subject?.name ?? name}|${start.toISOString()}`]?.text;
    const details = [(c.teacherNames ?? []).join(", "), c.status, c.test ? "Évaluation" : "", note ? `Ma note : ${note}` : ""].filter(Boolean).join("\n");
    event([
      `UID:${uid(`lesson|${name}|${start.toISOString()}`)}`,
      `DTSTART:${utc(start)}`,
      `DTEND:${utc(new Date(c.endDate))}`,
      `SUMMARY:${esc(`${c.canceled ? "Annulé : " : ""}${c.test ? "📝 " : ""}${name}`)}`,
      ...((c.classrooms ?? []).length ? [`LOCATION:${esc(c.classrooms.join(", "))}`] : []),
      ...(details ? [`DESCRIPTION:${esc(details)}`] : []),
      ...(c.canceled ? ["STATUS:CANCELLED", "TRANSP:TRANSPARENT"] : []),
    ]);
  }

  // Tests announced in homework, and (if wanted) every homework, on the day it's due.
  for (const a of store.get<any[]>("homework") ?? []) {
    const d = new Date(a.deadline);
    if (Number.isNaN(d.getTime())) continue;
    const t = text(a.description);
    const isTest = TEST_WORDS.test(t.slice(0, 45));
    if (!isTest && !settings.homework) continue;
    const note = notes[`hw:${homeworkKey(a)}`]?.text;
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    event([
      `UID:${uid(`hw|${homeworkKey(a)}`)}`,
      `DTSTART;VALUE=DATE:${day(d)}`,
      `DTEND;VALUE=DATE:${day(next)}`,
      `SUMMARY:${esc(`${isTest ? "Évaluation" : "Devoir"} · ${subject(a.subject)}`)}`,
      `DESCRIPTION:${esc([t.slice(0, 1000), note ? `Ma note : ${note}` : ""].filter(Boolean).join("\n\n"))}`,
      "TRANSP:TRANSPARENT",
    ]);
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
