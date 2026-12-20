import type { Store } from "./store.ts";

/**
 * Personal notes: a few words of the student's own on a homework item or a
 * lesson (« apporter la calculatrice »). Kept on this device only, keyed by
 * content (Pronote ids change every session): "hw:<homeworkKey>" or
 * "cl:<subject>|<start ISO>". `label` says what it is about, for the search.
 */
export type PersonalNote = { text: string; label: string; at: number };

const SETTING = "personalNotes";
const MAX_TEXT = 2000;
const MAX_NOTES = 3000;
const KEY = /^(hw|cl):.{1,300}$/s;

const clean = (x: unknown, max: number) =>
  [...String(x ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")].slice(0, max).join("").trim();

export const personalNotes = (store: Store) => store.getSetting<Record<string, PersonalNote>>(SETTING) ?? {};

/** Saves one note; an empty text deletes it. Returns an error message or null. */
export function setPersonalNote(store: Store, key: unknown, text: unknown, label: unknown): string | null {
  if (typeof key !== "string" || !KEY.test(key)) return "Note invalide.";
  const notes = { ...personalNotes(store) };
  const t = clean(text, MAX_TEXT);
  if (!t) delete notes[key];
  else notes[key] = { text: t, label: clean(label, 120), at: Date.now() };
  // Far more than anyone writes in a year; the oldest go first if it ever fills up.
  const kept = Object.entries(notes).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_NOTES);
  store.setSetting(SETTING, Object.fromEntries(kept));
  return null;
}
