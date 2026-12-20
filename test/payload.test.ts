// What a member shares, and what is accepted from others (src/friends/payload.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildShared, cleanShared } from "../src/friends/payload.ts";

const day = (n: number, h = 8) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  d.setHours(h, 0, 0, 0);
  return d.toISOString();
};
const store = {
  get: (k: string) =>
    ({
      timetable: [{ startDate: day(1), endDate: day(1, 9), subject: { name: "MATHS" }, classrooms: ["B12"] }],
      homework: [
        { deadline: day(2), subject: { name: "MATHS" }, description: "<p>Contrôle chapitre 3</p>" },
        { deadline: day(-2), subject: { name: "MATHS" }, description: "past" },
      ],
      grades: null,
    })[k],
} as any;

test("only what was ticked is shared", () => {
  assert.deepEqual(Object.keys(buildShared(store, { timetable: true, homework: false, tests: false, grades: false })), ["timetable"]);
  const all = buildShared(store, { timetable: true, homework: true, tests: true, grades: true });
  assert.equal(all.homework?.length, 1); // not the past one
  assert.equal(all.homework?.[0].t, "Contrôle chapitre 3"); // HTML removed
  assert.equal(all.tests?.length, 1); // "Contrôle" announces a test
});

test("what comes from others is checked and capped", () => {
  const s = cleanShared({
    timetable: [[1, 60, "x".repeat(500), "room", 1, 0], ["bad"], [1, -5, "neg", "", 0, 0], [1, 9999, "too long", "", 0, 0]],
    homework: [{ d: "not a date", s: "a", t: "b" }, { d: new Date().toISOString(), s: "S", t: "t".repeat(9000) }],
    grades: { period: "T1", averages: [{ s: "M", v: "12" }, { s: "M", v: 12, c: null }], recent: [] },
    extra: "ignored",
  });
  assert.equal(s.timetable?.length, 1);
  assert.equal(s.timetable?.[0][2].length, 60);
  assert.equal(s.homework?.length, 1);
  assert.equal(s.homework?.[0].t.length, 400);
  assert.equal(s.grades?.averages.length, 1);
  assert.equal((s as any).extra, undefined);
});
