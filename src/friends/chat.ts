/**
 * The messages of a group's « Discussion »: their shape, limits, and the checks
 * on what comes from the network. Keys, posting and storage are in friends.ts.
 *
 * Each member posts ONE encrypted list of their own recent messages, replaced
 * at each change (like their shared snapshot). So deleting a message really
 * takes it off the relays, and nothing piles up there.
 *
 * Kept deliberately small, for teenagers and for the law (docs/legal.md): only
 * inside closed groups, text only, opened by the group's creator then joined by
 * each member, erased after 30 days. No public room, no search, no strangers.
 */

/** i: id, t: time (ms), x: text. */
export type ChatMessage = { i: string; t: number; x: string };
/** hide (creator only): messages taken down for everyone, as hideKey()s. */
export type ChatPost = { v: 1; msgs: ChatMessage[]; hide?: string[] };
/** One group's discussion, as kept on this device. */
export type Chat = {
  mine: ChatMessage[];
  others: Record<string, { at: number; msgs: ChatMessage[] }>;
  hide: string[];
  muted: string[];
  joinedAt: number;
  /** Per member: time of the latest message already notified (survives a key change). */
  heard?: Record<string, number>;
  posted?: { hash: string; at: number };
};

export const KEEP_MS = 30 * 86_400_000;
export const MAX_LENGTH = 1000;
const MAX_MESSAGES = 60;
const MAX_HIDDEN = 200;
const PER_MINUTE = 15;

export const newChat = (): Chat => ({ mine: [], others: {}, hide: [], muted: [], joinedAt: Date.now() });

/** Line breaks stay; other control characters and the ones that reverse text (used to disguise it) go. */
export const cleanText = (x: unknown) =>
  [...String(x ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, " ")]
    .slice(0, MAX_LENGTH)
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** A group's presentation (creator only): a one-line description and a Markdown README. */
export type About = { description: string; readme: string };
export const MAX_DESCRIPTION = 200;
export const MAX_README = 8000;

/** Same cleaning as messages (no control or text-reversing characters), with its own limits. */
export function cleanAbout(raw: any): About | undefined {
  const strip = (x: unknown, max: number) =>
    [...String(x ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ")].slice(0, max).join("").trim();
  const description = strip(raw?.description ?? raw?.d, MAX_DESCRIPTION).replace(/\s+/g, " ");
  const readme = strip(raw?.readme ?? raw?.r, MAX_README).replace(/\n{4,}/g, "\n\n\n");
  return description || readme ? { description, readme } : undefined;
}

/** Recent messages only: old ones are erased everywhere, not just hidden. */
export const recent = (msgs: ChatMessage[]) => msgs.filter((m) => m.t > Date.now() - KEEP_MS).slice(-MAX_MESSAGES);

export const hideKey = (author: string, id: string) => `${author}:${id}`;
export const addHidden = (hide: string[], key: string) => [...new Set([...hide, key])].slice(-MAX_HIDDEN);

export const tooFast = (mine: ChatMessage[]) => mine.filter((m) => m.t > Date.now() - 60_000).length >= PER_MINUTE;

/** What a member sent, checked: it comes from the network, trust nothing. `sentAt`: the event's own time. */
export function cleanPost(raw: any, sentAt: number): { msgs: ChatMessage[]; hide: string[] } {
  // No message can be later than the event carrying it, nor in the future (it would stay last and "unread" forever).
  const latest = Math.min(sentAt + 1000, Date.now());
  const seen = new Set<string>();
  const msgs: ChatMessage[] = [];
  for (const m of Array.isArray(raw?.msgs) ? raw.msgs.slice(-MAX_MESSAGES) : []) {
    if (!/^[0-9a-f]{12}$/.test(String(m?.i)) || !Number.isFinite(m?.t) || seen.has(m.i)) continue;
    const x = cleanText(m.x);
    if (!x) continue;
    seen.add(m.i);
    msgs.push({ i: m.i, t: Math.min(m.t, latest), x });
  }
  const hide = (Array.isArray(raw?.hide) ? raw.hide : []).filter((k: unknown) => /^[0-9a-f]{64}:[0-9a-f]{12}$/.test(String(k))).slice(-MAX_HIDDEN);
  return { msgs: recent(msgs), hide };
}
