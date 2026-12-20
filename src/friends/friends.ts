import { randomBytes } from "node:crypto";
import type { Store } from "../store/store.ts";
import { KEEP_MS, addHidden, cleanAbout, cleanPost, cleanText, hideKey, newChat, recent, tooFast, type About, type Chat, type ChatPost } from "./chat.ts";
import { APP_KIND, MAX_CONTENT, groupTag, newGroupKey, newSecretKey, open, pairKey, publicKeyOf, publish, query, seal, signEvent, watch, type NostrEvent } from "./nostr.ts";
import { buildShared, cleanShared, shrink, type Share, type Shared } from "./payload.ts";
import { dispatch, type NotifyEvent } from "../notify/notifications.ts";

/**
 * « Amis »: groups of friends or of a whole class who share their timetable,
 * homework, tests and/or grades with each other, kept up to date
 * automatically, peer to peer.
 *
 * - A group is a random key. Whoever has the invite code (which contains it)
 *   can read and post in the group. Everything is encrypted with it before it
 *   goes to the relays (nostr.ts), which only pass messages along.
 * - Each member posts one encrypted snapshot of what they share with that
 *   group (replaced at each update) and reads the others'. No server of ours.
 * - The group's creator can remove someone: a new key is made and handed to
 *   every other member, encrypted for each of them alone; the removed person
 *   keeps what they had already seen but gets nothing new.
 * - The group belongs to its creator: when they leave, it is deleted for
 *   everyone (a "closed" message; each member then takes their data off).
 * - Leaving replaces my snapshot with an empty one, so the relays stop
 *   serving my data. If that fails (offline), it is retried later.
 * - « Discussion » (chat.ts): off until the creator opens it, then each member
 *   chooses to join it. Same key, so the same people and the same removals.
 *
 * Stored in settings: "friends" (groups, members' data, relays) and
 * "friendsSecret" (my signing key). Both stay on this device; the keys never
 * appear in /api/state.
 */

export type GroupKind = "friends" | "class";
type Member = { name: string; at: number; shared: Shared };
type Group = {
  id: string;
  name: string;
  kind: GroupKind;
  key: string;
  epoch: number;
  admin: string;
  share: Share;
  members: Record<string, Member>;
  blocked: string[];
  removedMe?: boolean;
  /** The creator deleted the group (they left). */
  closed?: boolean;
  /** The group's own relays (from its invite code, or mine when I created it): used along with mine. */
  relays?: string[];
  published?: { hash: string; at: number };
  /** The creator opened a discussion in this group: when (so closed then opened again counts as a new one). */
  chatOpen?: number;
  /** Set once I joined the discussion. */
  chat?: Chat;
  /** The creator's description and README (Markdown). */
  about?: About;
  fetchedAt?: number;
  error?: string;
};
/** Groups left while the "left" message couldn't be sent: retried until a relay takes it. */
type PendingLeave = { key: string; relays: string[]; at: number; closed?: true; chat?: true };
type Data = { name: string; relays: string[]; groups: Group[]; leaving?: PendingLeave[] };
/** chat (creator only): the group has a discussion, opened then. left: my data is gone; closed (creator only, with left): the group is deleted for everyone. */
type Payload = { v: 1; name: string; shared?: Shared; left?: true; closed?: true; chat?: number; about?: { d: string; r: string } };

/** Nothing new can happen in it: I was removed, or the creator deleted it. */
const ended = (g: Group) => Boolean(g.removedMe || g.closed);

export const DEFAULT_RELAYS = ["wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net"];
const INVITE_PREFIX = "RNGRP1:";
/** wss:// relays, or ws:// on this machine (a relay you run yourself, tests). */
const RELAY_URL = /^(wss:\/\/[a-z0-9.-]+(:\d+)?(\/\S*)?|ws:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?)$/i;
const MAX_GROUPS = 20;
const MAX_MEMBERS = 60;
const MAX_RELAYS = 6;
/** A group's relays plus mine: room for both lists. */
const MAX_GROUP_RELAYS = 2 * MAX_RELAYS;
/** Re-post even if nothing changed, so relays that drop old messages keep ours. */
const REPOST_MS = 12 * 3600_000;
const FETCH_EVERY_MS = 5 * 60_000;
const PUBLISH_CHECK_MS = 30 * 60_000;
/** Give up retrying a "left" message after this long (relays drop old messages anyway). */
const LEAVE_RETRY_MS = 30 * 86_400_000;

const DEFAULT_SHARE: Record<GroupKind, Share> = {
  friends: { timetable: true, homework: false, tests: false, grades: false },
  class: { timetable: true, homework: true, tests: true, grades: false },
};

let store: Store;
/** One change at a time: fetch, publish and user actions all edit the same data. */
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
};

function secret(): string {
  let s = store.getSetting<string>("friendsSecret");
  if (!s || !/^[0-9a-f]{64}$/.test(s)) {
    s = newSecretKey();
    store.setSetting("friendsSecret", s);
  }
  return s;
}
// /api/state asks for it on every call: computing a Schnorr public key each time is wasteful.
let pubCache = { secret: "", pub: "" };
function me(): string {
  const s = secret();
  if (pubCache.secret !== s) pubCache = { secret: s, pub: publicKeyOf(s) };
  return pubCache.pub;
}

function data(): Data {
  const d = store.getSetting<Data>("friends");
  return { name: d?.name ?? "", relays: d?.relays?.length ? d.relays : DEFAULT_RELAYS, groups: d?.groups ?? [], leaving: d?.leaving ?? [] };
}
const save = (d: Data) => store.setSetting("friends", d);
function withGroup(id: string): { d: Data; g: Group } {
  const d = data();
  const g = d.groups.find((x) => x.id === id);
  if (!g) throw new FriendsError("Groupe introuvable.", 404);
  return { d, g };
}

export class FriendsError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** First name from Pronote's "NOM Prénom" (the first word not in capitals). */
function defaultName(): string {
  const parts = String(store.get<any>("user")?.name ?? "").trim().split(/\s+/);
  return parts.find((p) => p !== p.toUpperCase()) ?? parts[0] ?? "";
}
const myName = (d: Data) => (d.name || defaultName() || "Anonyme").slice(0, 40);

// ---- Relays ----

/**
 * Where a group's messages go: its own relays (so members who joined with its
 * code always meet there, whatever relays each one set) and mine.
 */
const relaysFor = (d: Data, g: Group) => [...new Set([...(g.relays ?? []), ...d.relays])].slice(0, MAX_GROUP_RELAYS);

/** Sends to every relay; ok if at least one stored it. */
async function broadcast(relays: string[], event: NostrEvent): Promise<void> {
  const results = await Promise.allSettled(relays.map((r) => publish(r, event)));
  if (!results.some((r) => r.status === "fulfilled" && r.value)) throw new Error("Aucun relais n'a accepté le message (connexion ?).");
}

/** The latest event per (author, tag) across all relays. */
async function collect(relays: string[], tags: string[]): Promise<NostrEvent[]> {
  const results = await Promise.allSettled(relays.map((r) => query(r, { kinds: [APP_KIND], "#d": tags, limit: 300 })));
  if (!results.some((r) => r.status === "fulfilled")) throw new Error("Relais injoignables (connexion ?).");
  const latest = new Map<string, NostrEvent>();
  for (const r of results) {
    if (r.status !== "fulfilled") continue;
    for (const e of r.value) {
      const k = `${e.pubkey}:${e.tags.find((t) => t[0] === "d")?.[1]}`;
      if (!latest.has(k) || latest.get(k)!.created_at < e.created_at) latest.set(k, e);
    }
  }
  return [...latest.values()];
}

async function post(relays: string[], key: string, label: "data" | "rekey" | "chat", value: unknown): Promise<void> {
  const content = seal(key, value);
  if (content.length > MAX_CONTENT) throw new Error("Message trop gros pour les relais.");
  const tags = [["d", groupTag(key, label)]];
  // Asks relays to erase messages themselves after a month (NIP-40), even if this device never comes back.
  if (label === "chat") tags.push(["expiration", String(Math.floor((Date.now() + KEEP_MS) / 1000))]);
  return broadcast(relays, signEvent(secret(), tags, content));
}

const leftMessage = (d: Data, closed = false): Payload => ({ v: 1, name: myName(d), left: true, ...(closed ? { closed: true as const } : {}) });

/** Sends the pending "left" messages; keeps those that still fail. */
async function retryLeaves(d: Data): Promise<void> {
  const still: PendingLeave[] = [];
  for (const l of d.leaving ?? []) {
    if (Date.now() - l.at > LEAVE_RETRY_MS) continue;
    try {
      const relays = l.relays?.length ? l.relays : d.relays;
      if (l.chat) await post(relays, l.key, "chat", NO_MESSAGES);
      else await post(relays, l.key, "data", leftMessage(d, l.closed));
    } catch {
      still.push(l);
    }
  }
  d.leaving = still;
}

const NO_MESSAGES: ChatPost = { v: 1, msgs: [] };

/** Replaces my messages with an empty list; retried later if no relay takes it now. */
async function takeMyMessagesOff(d: Data, g: Group, key = g.key): Promise<void> {
  if (!g.chat?.posted) return;
  g.chat.posted = undefined;
  await post(relaysFor(d, g), key, "chat", NO_MESSAGES).catch(() => void d.leaving!.push({ key, relays: relaysFor(d, g), at: Date.now(), chat: true }));
}

/** Replaces my snapshot and my messages with empty ones; retried later if no relay takes them now. */
async function takeMyDataOff(d: Data, g: Group, key = g.key): Promise<void> {
  await post(relaysFor(d, g), key, "data", leftMessage(d)).catch(() => void d.leaving!.push({ key, relays: relaysFor(d, g), at: Date.now() }));
  await takeMyMessagesOff(d, g, key);
}

// ---- Publishing my snapshot ----

function myPayload(d: Data, g: Group): Payload {
  const full: Payload = { v: 1, name: myName(d), shared: buildShared(store, g.share), ...(g.admin === me() && g.chatOpen ? { chat: g.chatOpen } : {}), ...(g.admin === me() && g.about ? { about: { d: g.about.description, r: g.about.readme } } : {}) };
  if (seal(g.key, full).length <= MAX_CONTENT) return full;
  return { ...full, shared: shrink(full.shared!) };
}

async function publishGroup(d: Data, g: Group, force = false): Promise<void> {
  if (ended(g)) return;
  const payload = myPayload(d, g);
  const hash = JSON.stringify(payload);
  if (!force && g.published?.hash === hash && Date.now() - g.published.at < REPOST_MS) return;
  await post(relaysFor(d, g), g.key, "data", payload);
  g.published = { hash, at: Date.now() };
  // I left then came back: the erasing still waiting to be sent would undo this.
  d.leaving = d.leaving!.filter((l) => l.key !== g.key || l.chat);
}

/** Posts my messages if they changed (sent, deleted, or expired after a month). */
async function publishChat(d: Data, g: Group): Promise<void> {
  if (ended(g) || !g.chat) return;
  g.chat.mine = recent(g.chat.mine);
  const value: ChatPost = { v: 1, msgs: g.chat.mine, ...(g.admin === me() && g.chat.hide.length ? { hide: g.chat.hide } : {}) };
  if (!value.msgs.length && !value.hide && !g.chat.posted) return; // never wrote anything
  const hash = JSON.stringify(value);
  if (g.chat.posted?.hash === hash && Date.now() - g.chat.posted.at < REPOST_MS) return;
  while (value.msgs.length > 1 && seal(g.key, value).length > MAX_CONTENT) value.msgs = g.chat.mine = value.msgs.slice(1);
  await post(relaysFor(d, g), g.key, "chat", value);
  g.chat.posted = { hash: JSON.stringify(value), at: Date.now() };
  d.leaving = d.leaving!.filter((l) => l.key !== g.key || !l.chat); // same as in publishGroup
}

/** After a sync (new data) and every half hour: post what changed. */
export const publishAll = (force = false) =>
  serial(async () => {
    const d = data();
    await retryLeaves(d);
    for (const g of d.groups) {
      try {
        await publishGroup(d, g, force);
        await publishChat(d, g);
        g.error = undefined;
      } catch (err) {
        g.error = (err as Error).message;
      }
    }
    save(d);
  });

// ---- Reading the others ----

/**
 * A member's messages. Only from people known in the group, and never an older
 * list over a newer one. Returns the messages that are new to me (for notifications).
 */
function readChat(g: Group, e: NostrEvent): { from: string; text: string }[] {
  if (!g.chat || e.pubkey === me() || g.blocked.includes(e.pubkey) || !g.members[e.pubkey]) return [];
  if (!e.tags.some((t) => t[0] === "d" && t[1] === groupTag(g.key, "chat"))) return [];
  const at = e.created_at * 1000;
  const before = g.chat.others[e.pubkey];
  if ((before?.at ?? 0) >= at) return [];
  const raw = open<ChatPost>(g.key, e.content);
  if (raw?.v !== 1) return [];
  const { msgs, hide } = cleanPost(raw, at);
  g.chat.others[e.pubkey] = { at, msgs };
  if (e.pubkey === g.admin) g.chat.hide = hide;
  // New: later than the last one I was told about from them (kept apart from
  // their list, which starts over when the group changes key), and after I joined.
  const heard = (g.chat.heard ??= {});
  const since = Math.max(g.chat.joinedAt, heard[e.pubkey] ?? 0, ...(before?.msgs ?? []).map((m) => m.t));
  heard[e.pubkey] = Math.max(since, ...msgs.map((m) => m.t));
  if (g.chat.muted.includes(e.pubkey)) return [];
  return msgs.filter((m) => m.t > since && !g.chat!.hide.includes(hideKey(e.pubkey, m.i))).map((m) => ({ from: e.pubkey, text: m.x }));
}

// A discussion looked at in the last LOOKED_MS is on screen: no notification for it.
const LOOKED_MS = 45_000;
const lookedAt = new Map<string, number>();

/** New messages become notifications on this device (never webhooks: see notifications.ts). */
function notifyMessages(g: Group, fresh: { from: string; text: string }[]): void {
  if (!fresh.length || Date.now() - (lookedAt.get(g.id) ?? 0) < LOOKED_MS) return;
  const events: NotifyEvent[] = fresh.map((m, i) => ({
    id: `message:${g.id}:${Date.now()}:${i}`,
    kind: "message",
    title: `${g.members[m.from]?.name ?? "Quelqu'un"} dans « ${g.name} »`,
    body: m.text.slice(0, 200),
    at: Date.now(),
  }));
  void dispatch(store, events);
}

async function fetchGroup(d: Data, g: Group): Promise<void> {
  const mine = me();
  const dataTag = groupTag(g.key, "data");
  const rekeyTag = groupTag(g.key, "rekey");
  const events = await collect(relaysFor(d, g), [dataTag, rekeyTag, ...(g.chat ? [groupTag(g.key, "chat")] : [])]);

  // The creator changed the key (someone was removed): take the new one, if it was handed to me.
  const rekey = events.find((e) => e.pubkey === g.admin && e.pubkey !== mine && e.tags.some((t) => t[0] === "d" && t[1] === rekeyTag));
  if (rekey) {
    const r = open<{ epoch: number; for: Record<string, string> }>(g.key, rekey.content);
    if (r && r.epoch > g.epoch) {
      const sealed = r.for?.[mine];
      const next = sealed ? open<{ k: string }>(pairKey(secret(), g.admin), sealed) : null;
      if (!next?.k) {
        // Removed: my last snapshot is still readable with the old key (by the
        // creator, and anyone else removed). Replace it with an empty one.
        if (g.published) await takeMyDataOff(d, g);
        g.removedMe = true;
        g.members = {};
        g.chat = undefined;
        return;
      }
      // Moving to the new key: my snapshot under the old one goes (removed members can still read that key).
      if (g.published) await takeMyDataOff(d, g);
      g.key = next.k;
      g.epoch = r.epoch;
      g.members = {};
      // Messages of whoever was removed go; the others' stay until they post again with the new key.
      if (g.chat) g.chat.others = Object.fromEntries(Object.entries(g.chat.others).filter(([p]) => p === g.admin || r.for[p]));
      g.published = undefined;
      return fetchGroup(d, g);
    }
  }

  for (const e of events) {
    if (!e.tags.some((t) => t[0] === "d" && t[1] === dataTag)) continue;
    // Checked before skipping my own messages: a creator who deleted the group
    // and joins again with an old code must find it deleted, not revive it.
    if (e.pubkey === g.admin && open<Payload>(g.key, e.content)?.closed) {
      // The creator deleted the group: take my data off too, and stop there.
      if (g.published) await takeMyDataOff(d, g);
      g.closed = true;
      g.members = {};
      g.chat = undefined;
      g.fetchedAt = Date.now();
      return;
    }
    if (e.pubkey === mine || g.blocked.includes(e.pubkey)) continue;
    const p = open<Payload>(g.key, e.content);
    if (!p || p.v !== 1) continue;
    if (p.left) {
      delete g.members[e.pubkey];
      if (g.chat) delete g.chat.others[e.pubkey];
      continue;
    }
    const at = e.created_at * 1000;
    if ((g.members[e.pubkey]?.at ?? 0) > at) continue;
    if (!g.members[e.pubkey] && Object.keys(g.members).length >= MAX_MEMBERS) continue;
    g.members[e.pubkey] = { name: String(p.name ?? "").slice(0, 40) || "Sans nom", at, shared: cleanShared(p.shared) };
    if (e.pubkey === g.admin) {
      g.about = cleanAbout(p.about);
      const opened = Number.isSafeInteger(p.chat) && p.chat! > 0 ? p.chat : undefined;
      const same = opened === g.chatOpen;
      g.chatOpen = opened;
      if (!same && g.chat) {
        // The creator closed the discussion (and maybe opened a new one since): everyone's messages go.
        await takeMyMessagesOff(d, g);
        g.chat = undefined;
      }
    }
  }
  notifyMessages(g, events.flatMap((e) => readChat(g, e)));
  g.fetchedAt = Date.now();
}

export const fetchAll = () =>
  serial(async () => {
    const d = data();
    await retryLeaves(d);
    for (const g of d.groups) {
      if (ended(g)) continue; // nothing new can come
      try {
        await fetchGroup(d, g);
        await publishGroup(d, g);
        await publishChat(d, g);
        g.error = undefined;
      } catch (err) {
        g.error = (err as Error).message;
      }
    }
    save(d);
  });

// ---- What the UI sees (no keys) ----

export function view() {
  const d = data();
  const mine = me();
  return {
    me: { id: mine, name: myName(d), customName: d.name },
    relays: d.relays,
    defaultRelays: DEFAULT_RELAYS,
    groups: d.groups.map((g) => ({
      id: g.id,
      name: g.name,
      kind: g.kind,
      admin: g.admin === mine,
      share: g.share,
      removedMe: Boolean(g.removedMe),
      closed: Boolean(g.closed),
      fetchedAt: g.fetchedAt ?? null,
      publishedAt: g.published?.at ?? null,
      error: g.error ?? null,
      about: g.about ?? null,
      chat: { open: Boolean(g.chatOpen), joined: Boolean(g.chat), unread: unread(g), muted: g.chat?.muted ?? [] },
      members: Object.entries(g.members).map(([id, m]) => ({ id, name: m.name, at: m.at, shared: m.shared, creator: id === g.admin })),
    })),
  };
}

// ---- Actions from the UI ----

const cleanName = (s: unknown, fallback: string) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || fallback;
const cleanShare = (s: any, base: Share): Share => ({
  timetable: typeof s?.timetable === "boolean" ? s.timetable : base.timetable,
  homework: typeof s?.homework === "boolean" ? s.homework : base.homework,
  tests: typeof s?.tests === "boolean" ? s.tests : base.tests,
  grades: typeof s?.grades === "boolean" ? s.grades : base.grades,
});

export const createGroup = (name: unknown, kind: unknown) =>
  serial(async () => {
    const d = data();
    if (d.groups.length >= MAX_GROUPS) throw new FriendsError(`${MAX_GROUPS} groupes au maximum.`);
    const k: GroupKind = kind === "class" ? "class" : "friends";
    const id = randomBytes(8).toString("hex");
    const g: Group = {
      id,
      name: cleanName(name, k === "class" ? String(store.get<any>("user")?.className ?? "Ma classe") : "Mes amis"),
      kind: k,
      key: newGroupKey(),
      epoch: 0,
      admin: me(),
      share: { ...DEFAULT_SHARE[k] },
      members: {},
      blocked: [],
      relays: d.relays.slice(0, MAX_RELAYS),
    };
    d.groups.push(g);
    save(d);
    // First post in the background (the relays can be slow), but through the
    // queue and on fresh data: a change made meanwhile must not be overwritten.
    void serial(async () => {
      const { d, g } = withGroup(id);
      try {
        await publishGroup(d, g);
        g.error = undefined;
      } catch (err) {
        g.error = (err as Error).message;
      }
      save(d);
    }).catch(() => {}); // the group was left meanwhile
    return { id: g.id };
  });

export function inviteCode(id: string): string {
  const { d, g } = withGroup(id);
  if (ended(g)) throw new FriendsError(g.closed ? "Ce groupe a été supprimé par son créateur." : "Vous ne faites plus partie de ce groupe.");
  // The group's relays first: they are where its members already meet.
  const invite = { v: 1, i: g.id, k: g.key, e: g.epoch, n: g.name, t: g.kind, a: g.admin, r: relaysFor(d, g).slice(0, MAX_RELAYS) };
  return INVITE_PREFIX + Buffer.from(JSON.stringify(invite)).toString("base64url");
}

export const joinGroup = (code: unknown) =>
  serial(async () => {
    const text = String(code ?? "").replace(/\s+/g, "");
    if (!text.startsWith(INVITE_PREFIX)) throw new FriendsError("Ce n'est pas un code d'invitation repronote (il commence par RNGRP1:).");
    let inv: any;
    try {
      inv = JSON.parse(Buffer.from(text.slice(INVITE_PREFIX.length), "base64url").toString("utf8"));
    } catch {
      throw new FriendsError("Code d'invitation illisible : vérifiez qu'il est copié en entier.");
    }
    if (inv?.v !== 1 || !/^[0-9a-f]{16}$/.test(inv.i) || Buffer.from(String(inv.k), "base64url").length !== 32 || !/^[0-9a-f]{64}$/.test(inv.a)) {
      throw new FriendsError("Code d'invitation illisible ou d'une version plus récente de repronote.");
    }
    const d = data();
    const existing = d.groups.find((g) => g.id === inv.i);
    if (existing && !ended(existing)) throw new FriendsError(`Vous êtes déjà dans « ${existing.name} ».`);
    if (!existing && d.groups.length >= MAX_GROUPS) throw new FriendsError(`${MAX_GROUPS} groupes au maximum.`);
    const kind: GroupKind = inv.t === "class" ? "class" : "friends";
    // The group's relays, kept with the group (not merged into mine, where a
    // full list would have dropped them and left me alone on other relays).
    const relays: string[] = [...new Set<string>((Array.isArray(inv.r) ? inv.r : []).filter((r: unknown) => typeof r === "string" && RELAY_URL.test(r)))].slice(0, MAX_RELAYS);
    const g: Group = {
      id: inv.i,
      name: cleanName(inv.n, "Groupe"),
      kind,
      key: String(inv.k),
      epoch: Number(inv.e) || 0,
      admin: inv.a,
      share: { ...DEFAULT_SHARE[kind] },
      members: {},
      blocked: [],
      relays,
    };
    d.groups = [...d.groups.filter((x) => x.id !== g.id), g];
    try {
      await fetchGroup(d, g);
    } catch (err) {
      g.error = (err as Error).message;
    }
    // The key in the code was replaced since (someone was removed after it was
    // made): it was never handed to me, so the code is simply out of date.
    if (g.closed) throw new FriendsError(`« ${g.name} » a été supprimé par son créateur.`);
    if (g.removedMe) throw new FriendsError("Ce code d'invitation n'est plus valable : le groupe a changé de clé depuis. Demandez un nouveau code.");
    save(d);
    try {
      await publishGroup(d, g);
    } catch (err) {
      g.error = (err as Error).message;
    }
    save(d);
    return { id: g.id, name: g.name };
  });

export const updateGroup = (id: string, change: { name?: unknown; share?: unknown; about?: unknown }) =>
  serial(async () => {
    const { d, g } = withGroup(id);
    if (change.about !== undefined && g.admin !== me()) throw new FriendsError("Seul le créateur du groupe peut modifier sa présentation.", 403);
    if (change.name !== undefined) g.name = cleanName(change.name, g.name);
    if (change.share !== undefined) g.share = cleanShare(change.share, g.share);
    if (change.about !== undefined) g.about = cleanAbout(change.about);
    save(d);
    // Unticking something must take it off the relays now, not at the next sync; a new presentation goes out too.
    if (change.share !== undefined || change.about !== undefined) {
      try {
        await publishGroup(d, g);
        g.error = undefined;
      } catch (err) {
        g.error = (err as Error).message;
      }
      save(d);
    }
  });

/** Leaving. For the creator, this deletes the group for everyone. */
export const leaveGroup = (id: string) =>
  serial(async () => {
    const { d, g } = withGroup(id);
    if (!ended(g)) {
      const closing = g.admin === me();
      // Offline: keep the key just to retry the message (retryLeaves), so my data still comes off the relays
      // (and, for the creator, the group still gets deleted).
      await post(relaysFor(d, g), g.key, "data", leftMessage(d, closing)).catch(() =>
        d.leaving!.push({ key: g.key, relays: relaysFor(d, g), at: Date.now(), ...(closing ? { closed: true as const } : {}) }));
      await takeMyMessagesOff(d, g);
    }
    stopWatching(id);
    d.groups = d.groups.filter((x) => x !== g);
    save(d);
  });

/** Creator only: a new key for everyone else; the removed member can't read anything new. */
export const removeMember = (id: string, member: string) =>
  serial(async () => {
    const { d, g } = withGroup(id);
    const mine = me();
    if (g.admin !== mine) throw new FriendsError("Seul le créateur du groupe peut retirer quelqu'un.", 403);
    // Up-to-date member list first: whoever joined since the last check must get the new key too.
    await fetchGroup(d, g);
    if (!g.members[member]) throw new FriendsError("Membre introuvable.", 404);
    const next = newGroupKey();
    const keep = Object.keys(g.members).filter((p) => p !== member);
    const forEach: Record<string, string> = {};
    for (const p of keep) forEach[p] = seal(pairKey(secret(), p), { k: next });
    await post(relaysFor(d, g), g.key, "rekey", { epoch: g.epoch + 1, for: forEach });
    // From here the members move to the new key: save it at once, before anything
    // else can fail, or I would be left on the old key, outside my own group.
    const old = g.key;
    g.key = next;
    g.epoch += 1;
    delete g.members[member];
    if (g.chat) delete g.chat.others[member];
    g.blocked = [...new Set([...g.blocked, member])];
    g.published = undefined;
    save(d);
    await takeMyDataOff(d, g, old);
    try {
      await publishGroup(d, g, true);
      await publishChat(d, g);
      g.error = undefined;
    } catch (err) {
      g.error = (err as Error).message; // posted again at the next check
    }
    save(d);
  });

export const setProfile = (change: { name?: unknown; relays?: unknown }) =>
  serial(async () => {
    const d = data();
    if (change.name !== undefined) d.name = String(change.name ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (change.relays !== undefined) {
      const list = (Array.isArray(change.relays) ? change.relays : [])
        .map((r: unknown) => String(r).trim())
        .filter((r: string) => RELAY_URL.test(r));
      if (!list.length) throw new FriendsError("Indiquez au moins un relais (adresse en wss://).");
      d.relays = [...new Set(list)].slice(0, MAX_RELAYS);
    }
    save(d);
  });

// ---- « Discussion » ----

function withChat(id: string): { d: Data; g: Group; chat: Chat } {
  const { d, g } = withGroup(id);
  if (ended(g) || !g.chat) throw new FriendsError("Vous n'avez pas rejoint cette discussion.", 409);
  return { d, g, chat: g.chat };
}

/** Everyone's messages that I should see, oldest first: not taken down, not from someone I muted, not too old. */
function visible(g: Group) {
  if (!g.chat) return [];
  const { mine, others, hide, muted } = g.chat;
  const all = [
    ...mine.map((m) => ({ author: me(), ...m })),
    ...Object.entries(others).filter(([p]) => !muted.includes(p)).flatMap(([author, o]) => o.msgs.map((m) => ({ author, ...m }))),
  ];
  return all.filter((m) => m.t > Date.now() - KEEP_MS && !hide.includes(hideKey(m.author, m.i))).sort((a, b) => a.t - b.t);
}
// Kept apart from the groups: a fetch waiting on slow relays would write back the old time.
const readTimes = () => store.getSetting<Record<string, number>>("friendsRead") ?? {};
const unread = (g: Group) => {
  if (!g.chat) return 0;
  const since = Math.max(g.chat.joinedAt, readTimes()[g.id] ?? 0);
  return visible(g).filter((m) => m.author !== me() && m.t > since).length;
};

/** The discussion on screen. Not in /api/state: it is read every few seconds while open. */
export function messages(id: string) {
  const { d, g } = withChat(id);
  const mine = me();
  return {
    messages: visible(g).map((m) => ({
      id: m.i,
      author: m.author,
      name: m.author === mine ? myName(d) : (g.members[m.author]?.name ?? "Membre"),
      mine: m.author === mine,
      at: m.t,
      text: m.x,
    })),
  };
}

/** Creator: opens or closes the group's discussion. Members: joins or leaves it (leaving erases my messages). */
export const setChat = (id: string, on: boolean) =>
  serial(async () => {
    const { d, g } = withGroup(id);
    if (ended(g)) throw new FriendsError("Ce groupe n'existe plus.");
    const admin = g.admin === me();
    if (on && !admin && !g.chatOpen) throw new FriendsError("Le créateur du groupe n'a pas ouvert de discussion.", 403);
    if (admin) g.chatOpen = on ? (g.chatOpen ?? Date.now()) : undefined;
    if (on) g.chat ??= newChat();
    else {
      stopWatching(id);
      await takeMyMessagesOff(d, g);
      g.chat = undefined;
    }
    save(d);
    try {
      if (admin) await publishGroup(d, g); // tells the members
      if (on) await fetchGroup(d, g);
      g.error = undefined;
    } catch (err) {
      g.error = (err as Error).message;
    }
    save(d);
  });

export const sendMessage = (id: string, text: unknown) =>
  serial(async () => {
    const { d, g, chat } = withChat(id);
    const x = cleanText(text);
    if (!x) throw new FriendsError("Écrivez un message.");
    if (tooFast(chat.mine)) throw new FriendsError("Doucement : attendez un peu avant d'écrire à nouveau.", 429);
    chat.mine.push({ i: randomBytes(6).toString("hex"), t: Date.now(), x });
    try {
      await publishChat(d, g);
    } catch {
      // Not saved: the text stays in the input, to send again.
      throw new FriendsError("Message non envoyé : aucun relais ne répond. Vérifiez votre connexion.", 502);
    }
    save(d);
  });

/** Takes a message down: mine, or (creator) anyone's, for everyone. */
export const removeMessage = (id: string, author: string, message: string) =>
  serial(async () => {
    const { d, g, chat } = withChat(id);
    if (author === me()) chat.mine = chat.mine.filter((m) => m.i !== message);
    else if (g.admin === me()) {
      if (!chat.others[author]?.msgs.some((m) => m.i === message)) throw new FriendsError("Message introuvable.", 404);
      chat.hide = addHidden(chat.hide, hideKey(author, message));
    } else throw new FriendsError("Seuls l'auteur et le créateur du groupe peuvent effacer un message.", 403);
    save(d); // even offline: publishChat tries again at the next check
    await publishChat(d, g).catch(() => {
      throw new FriendsError("Effacé ici ; chez les autres, ce sera fait dès que la connexion revient.", 502);
    });
    save(d);
  });

/** Hides someone's messages on this device only; they aren't told. */
export const muteMember = (id: string, member: string, muted: boolean) =>
  serial(async () => {
    const { d, g, chat } = withChat(id);
    if (muted && !g.members[member]) throw new FriendsError("Membre introuvable.", 404);
    chat.muted = muted ? [...new Set([...chat.muted, member])] : chat.muted.filter((p) => p !== member);
    save(d);
  });

// Connections held while a discussion is on screen; the page says so again every
// half minute, and they close soon after it stops.
const WATCH_MS = 75_000;
const watching = new Map<string, { key: string; links: { url: string; link: ReturnType<typeof watch> }[]; timer: NodeJS.Timeout }>();

function stopWatching(id: string): void {
  const w = watching.get(id);
  if (!w) return;
  clearTimeout(w.timer);
  for (const { link } of w.links) link.stop();
  watching.delete(id);
}

/** The discussion is on screen: mark it read and receive new messages as they come. */
export function lookAtChat(id: string): void {
  const { d, g } = withChat(id);
  store.setSetting("friendsRead", { ...readTimes(), [id]: Date.now() });
  lookedAt.set(id, Date.now());
  const before = watching.get(id);
  if (before && before.key !== g.key) stopWatching(id); // new key: other tag to listen to
  const kept = (watching.get(id)?.links ?? []).filter(({ link }) => link.alive());
  clearTimeout(watching.get(id)?.timer);
  const receive = (e: NostrEvent) =>
    void serial(async () => {
      const { d, g } = withGroup(id);
      notifyMessages(g, readChat(g, e));
      save(d);
    }).catch(() => {});
  const filter = { kinds: [APP_KIND], "#d": [groupTag(g.key, "chat")] };
  const links = relaysFor(d, g).map((url) => kept.find((l) => l.url === url) ?? { url, link: watch(url, filter, receive) });
  const timer = setTimeout(() => stopWatching(id), WATCH_MS);
  timer.unref?.();
  watching.set(id, { key: g.key, links, timer });
}

/**
 * Joined discussions are checked every minute (just their messages, one small
 * request per relay): the full check every 5 minutes is too slow for a chat.
 */
const CHAT_EVERY_MS = 60_000;
async function checkChats(): Promise<void> {
  // The network part runs outside the queue: slow relays (8 s each) must not
  // keep the user's actions waiting. Only applying what came back is queued.
  const groups = data().groups.filter((g) => g.chat && !ended(g) && !watching.has(g.id)); // on screen: already live
  const found: { id: string; key: string; events: NostrEvent[] }[] = [];
  for (const g of groups) {
    try {
      found.push({ id: g.id, key: g.key, events: await collect(relaysFor(data(), g), [groupTag(g.key, "chat")]) });
    } catch {} // offline: next minute
  }
  if (!found.length) return;
  await serial(async () => {
    const d = data();
    for (const f of found) {
      const g = d.groups.find((x) => x.id === f.id);
      if (g?.chat && g.key === f.key) notifyMessages(g, f.events.flatMap((e) => readChat(g, e))); // key changed meanwhile: stale
    }
    save(d);
  });
}

// ---- Background ----

let timers: NodeJS.Timeout[] = [];
export function startFriends(s: Store): void {
  store = s;
  for (const t of timers) clearInterval(t);
  timers = [];
  // Also with no group left: a "left" message may still be waiting to be sent.
  const busy = () => data().groups.length || data().leaving?.length;
  const fetchIfAny = () => busy() && fetchAll().catch(() => {});
  setTimeout(fetchIfAny, 15_000).unref?.();
  timers.push(
    setInterval(fetchIfAny, FETCH_EVERY_MS),
    setInterval(() => busy() && publishAll().catch(() => {}), PUBLISH_CHECK_MS),
    setInterval(() => void checkChats().catch(() => {}), CHAT_EVERY_MS),
  );
  for (const t of timers) t.unref?.();
}
