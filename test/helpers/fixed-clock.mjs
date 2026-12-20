// Preloaded (node --import) by the screenshot comparison: every run starts at
// the same date and time, so the demo data and "il y a 5 min" are the same on
// both sides. Time still moves forward from there (timeouts keep working).
const START = Date.parse(process.env.REPRONOTE_FIXED_TIME ?? "2026-12-15T10:30:00+01:00");
const shift = START - Date.now();
const RealDate = Date;
class FixedDate extends RealDate {
  constructor(...args) {
    super(...(args.length ? args : [RealDate.now() + shift]));
  }
  static now() {
    return RealDate.now() + shift;
  }
}
globalThis.Date = FixedDate;
