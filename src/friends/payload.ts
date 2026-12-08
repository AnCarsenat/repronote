import type { Store } from "../store/store.ts";

/**
 * What a student shares with a group, built from their synced Pronote data.
 * Only what they ticked for that group, and only what's useful to friends:
 * the coming weeks of timetable, upcoming homework and tests, averages and the
 * latest grades. Never teachers' comments on the student, files, messages,
 * absences or anything else.
 */

export type Share = { timetable: boolean; homework: boolean; tests: boolean; grades: boolean };

/** [start (minutes since 1970), duration (min), subject, room, canceled 0/1, test 0/1]: the shared-timetable plugin's format, plus two flags. */
export type Lesson = [number, number, string, string, number, number];
export type SharedHomework = { d: string; s: string; t: string };
export type SharedTest = { d: string; s: string; t: string };
export type SharedGrades = {
  period: string;
  averages: { s: string; v: number; c: number | null }[];
  recent: { s: string; v: number; o: number; d: string; c: string }[];
};
export type Shared = { timetable?: Lesson[]; homework?: SharedHomework[]; tests?: SharedTest[]; grades?: SharedGrades };

const DAY = 86_400_000;
const TIMETABLE_WEEKS = 3;
const TESTS_WEEKS = 5;
const MAX_HOMEWORK = 60;
const MAX_TEXT = 400;
const MAX_RECENT_GRADES = 15;
/** Pronote's "number" grade kind (others: absent, exempted…). */
const GRADE_KIND_NUMBER = 0;
// Letters spelled out, not \p{L}: V8 checks regex literals while parsing the
// whole bundle, and on Android (nodejs-mobile) a Unicode property class made
// dist/android.mjs fail to load, before any line ran (the app just died).
const TEST_WORDS = /(^|[^a-zà-öø-ÿœæ])(contr[ôo]le|ds|devoir surveill[ée]|[ée]valuation|interro(gation)?|test|bac blanc|examen|partiel)([^a-zà-öø-ÿœæ]|$)/i;

const text = (html: unknown) =>
  String(html ?? "")
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\n{2,}/g, "\n")
    .trim();
const subject = (s: any) => {
  const parts = String(s?.name ?? "?").split(" > ");
  return parts.length === 2 && parts[0] === parts[1] ? parts[0] : parts.join(" › ");
};
const lessonTitle = (c: any) => (c.subject ? subject(c.subject) : String(c.title ?? c.notes ?? "Cours"));
const points = (v: any) => (v && v.kind === GRADE_KIND_NUMBER && Number.isFinite(v.points) ? v.points : null);
const startOfToday = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const mondayOfThisWeek = () => startOfToday() - ((new Date().getDay() + 6) % 7) * DAY;

function timetable(store: Store): Lesson[] {
  const from = mondayOfThisWeek();
  const to = from + TIMETABLE_WEEKS * 7 * DAY;
  return (store.get<any[]>("timetable") ?? [])
    .filter((c) => c.startDate && c.endDate)
    .map((c) => ({ c, s: new Date(c.startDate).getTime(), e: new Date(c.endDate).getTime() }))
    .filter(({ s }) => s >= from && s < to)
    .sort((a, b) => a.s - b.s)
    .map(({ c, s, e }) => [
      Math.round(s / 60_000),
      Math.round((e - s) / 60_000),
      lessonTitle(c).slice(0, 60),
      (c.classrooms ?? []).join(", ").slice(0, 30),
      c.canceled ? 1 : 0,
      c.test ? 1 : 0,
    ]);
}

function homework(store: Store): SharedHomework[] {
  const today = startOfToday();
  return (store.get<any[]>("homework") ?? [])
    .filter((a) => new Date(a.deadline).getTime() >= today)
    .sort((a, b) => new Date(a.deadline).getTime() - new Date(b.deadline).getTime())
    .slice(0, MAX_HOMEWORK)
    .map((a) => ({ d: new Date(a.deadline).toISOString(), s: subject(a.subject), t: text(a.description).slice(0, MAX_TEXT) }));
}

/** Same rule as the « Évaluations à venir » widget: classes marked as a test, and homework that announces one. */
function tests(store: Store): SharedTest[] {
  const today = startOfToday();
  const limit = today + TESTS_WEEKS * 7 * DAY;
  const out: SharedTest[] = [];
  for (const c of store.get<any[]>("timetable") ?? []) {
    const s = new Date(c.startDate).getTime();
    if (c.test && !c.canceled && s >= today && s < limit) out.push({ d: new Date(s).toISOString(), s: lessonTitle(c), t: "En cours" });
  }
  for (const a of store.get<any[]>("homework") ?? []) {
    const d = new Date(a.deadline).getTime();
    const t = text(a.description);
    if (d >= today && d < limit && TEST_WORDS.test(t.slice(0, 45))) out.push({ d: new Date(d).toISOString(), s: subject(a.subject), t: t.slice(0, 160) });
  }
  return out.sort((a, b) => a.d.localeCompare(b.d));
}

/** Averages and latest grades of the most recent period that has some. */
function grades(store: Store): SharedGrades | undefined {
  const g = store.get<any>("grades");
  const periods: any[] = g?.periods ?? [];
  for (const p of [...periods].reverse()) {
    const ov = g.byPeriod?.[p.id];
    const averages = (ov?.subjectsAverages ?? [])
      .map((sa: any) => ({ s: subject(sa.subject), v: points(sa.student), c: points(sa.class_average) }))
      .filter((a: any) => a.v !== null);
    const recent = (ov?.grades ?? [])
      .filter((x: any) => points(x.value) !== null)
      .sort((a: any, b: any) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, MAX_RECENT_GRADES)
      .map((x: any) => ({ s: subject(x.subject), v: points(x.value), o: points(x.outOf) ?? 20, d: new Date(x.date).toISOString(), c: String(x.comment ?? "").slice(0, 80) }));
    if (averages.length || recent.length) return { period: String(p.name ?? ""), averages, recent };
  }
  return undefined;
}

export function buildShared(store: Store, share: Share): Shared {
  const out: Shared = {};
  if (share.timetable) out.timetable = timetable(store);
  if (share.homework) out.homework = homework(store);
  if (share.tests) out.tests = tests(store);
  if (share.grades) out.grades = grades(store);
  return out;
}

/** Drops the bulkiest parts until it fits a relay message (rare: a normal week is a few kB once compressed). */
export function shrink(shared: Shared): Shared {
  const s: Shared = structuredClone(shared);
  if (s.homework) s.homework = s.homework.slice(0, 20).map((a) => ({ ...a, t: a.t.slice(0, 120) }));
  if (s.timetable) s.timetable = s.timetable.filter(([start]) => start * 60_000 < mondayOfThisWeek() + 14 * DAY);
  if (s.grades) s.grades.recent = s.grades.recent.slice(0, 5);
  return s;
}

// ---- Checking what friends send (it comes from the network: trust nothing) ----

const str = (v: unknown, max: number) => String(v ?? "").slice(0, max);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function cleanShared(raw: any): Shared {
  const out: Shared = {};
  if (Array.isArray(raw?.timetable)) {
    out.timetable = raw.timetable
      .filter((l: any) => Array.isArray(l) && num(l[0]) !== null && num(l[1]) !== null && l[1] > 0 && l[1] < 24 * 60)
      .slice(0, 2000)
      .map((l: any) => [l[0], l[1], str(l[2], 60), str(l[3], 30), l[4] ? 1 : 0, l[5] ? 1 : 0]);
  }
  if (Array.isArray(raw?.homework)) {
    out.homework = raw.homework.slice(0, MAX_HOMEWORK).filter((a: any) => !Number.isNaN(Date.parse(a?.d))).map((a: any) => ({ d: str(a.d, 40), s: str(a.s, 60), t: str(a.t, MAX_TEXT) }));
  }
  if (Array.isArray(raw?.tests)) {
    out.tests = raw.tests.slice(0, 100).filter((a: any) => !Number.isNaN(Date.parse(a?.d))).map((a: any) => ({ d: str(a.d, 40), s: str(a.s, 60), t: str(a.t, 160) }));
  }
  if (raw?.grades && typeof raw.grades === "object") {
    out.grades = {
      period: str(raw.grades.period, 60),
      averages: (Array.isArray(raw.grades.averages) ? raw.grades.averages : []).slice(0, 40).filter((a: any) => num(a?.v) !== null).map((a: any) => ({ s: str(a.s, 60), v: num(a.v)!, c: num(a.c) })),
      recent: (Array.isArray(raw.grades.recent) ? raw.grades.recent : []).slice(0, MAX_RECENT_GRADES).filter((a: any) => num(a?.v) !== null).map((a: any) => ({ s: str(a.s, 60), v: num(a.v)!, o: num(a.o) ?? 20, d: str(a.d, 40), c: str(a.c, 80) })),
    };
  }
  return out;
}
