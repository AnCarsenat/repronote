import { randomBytes } from "node:crypto";
import type { Store } from "../store/store.ts";
import { MAX_CONTENT, groupTag, newGroupKey, newSecretKey, open, pairKey, publicKeyOf, publish, query, seal, signEvent, type NostrEvent } from "./nostr.ts";
import { buildShared, cleanShared, shrink, type Share, type Shared } from "./payload.ts";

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
  fetchedAt?: number;
  error?: string;
};
/** Groups left while the "left" message couldn't be sent: retried until a relay takes it. */
type PendingLeave = { key: string; relays: string[]; at: number; closed?: true };
type Data = { name: string; relays: string[]; groups: Group[]; leaving?: PendingLeave[] };
/** left: my data is gone; closed (creator only, with left): the group is deleted for everyone. */
type Payload = { v: 1; name: string; shared?: Shared; left?: true; closed?: true };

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

/** Sends to every relay; ok if at least one stored it. */
/**
 * Where a group's messages go: its own relays (so members who joined with its
 * code always meet there, whatever relays each one set) and mine.
 */
const relaysFor = (d: Data, g: Group) => [...new Set([...(g.relays ?? []), ...d.relays])].slice(0, MAX_GROUP_RELAYS);

async function broadcast(relays: string[], event: NostrEvent): Promise<void> {
  const results = await Promise.allSettled(relays.map((r) => publish(r, event)));
  if (!results.some((r) => r.status === "fulfilled" && r.value)) throw new Error("Aucun relais n'a accepté le message (connexion ?).");
}

/** The latest event per (author, tag) across all relays. */
async function collect(relays: string[], tags: string[]): Promise<NostrEvent[]> {
  const results = await Promise.allSettled(relays.map((r) => query(r, { kinds: [30078], "#d": tags, limit: 300 })));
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

const post = (relays: string[], key: string, label: "data" | "rekey", value: unknown) => {
  const content = seal(key, value);
  if (content.length > MAX_CONTENT) throw new Error("Message trop gros pour les relais.");
  return broadcast(relays, signEvent(secret(), [["d", groupTag(key, label)]], content));
};

const leftMessage = (d: Data, closed = false): Payload => ({ v: 1, name: myName(d), left: true, ...(closed ? { closed: true as const } : {}) });

/** Sends the pending "left" messages; keeps those that still fail. */
async function retryLeaves(d: Data): Promise<void> {
  const still: PendingLeave[] = [];
  for (const l of d.leaving ?? []) {
    if (Date.now() - l.at > LEAVE_RETRY_MS) continue;
    try {
      await post(l.relays?.length ? l.relays : d.relays, l.key, "data", leftMessage(d, l.closed));
    } catch {
      still.push(l);
    }
  }
  d.leaving = still;
}

/** Replaces my snapshot with an empty one; retried later if no relay takes it now. */
const takeMyDataOff = (d: Data, g: Group, key = g.key) =>
  post(relaysFor(d, g), key, "data", leftMessage(d)).catch(() => void d.leaving!.push({ key, relays: relaysFor(d, g), at: Date.now() }));

// ---- Publishing my snapshot ----

function myPayload(d: Data, g: Group): Payload {
  const full: Payload = { v: 1, name: myName(d), shared: buildShared(store, g.share) };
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
}

/** After a sync (new data) and every half hour: post what changed. */
export const publishAll = (force = false) =>
  serial(async () => {
    const d = data();
    await retryLeaves(d);
    for (const g of d.groups) {
      try {
        await publishGroup(d, g, force);
        g.error = undefined;
      } catch (err) {
        g.error = (err as Error).message;
      }
    }
    save(d);
  });

// ---- Reading the others ----

async function fetchGroup(d: Data, g: Group): Promise<void> {
  const mine = me();
  const dataTag = groupTag(g.key, "data");
  const rekeyTag = groupTag(g.key, "rekey");
  const events = await collect(relaysFor(d, g), [dataTag, rekeyTag]);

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
        return;
      }
      // Moving to the new key: my snapshot under the old one goes (removed members can still read that key).
      if (g.published) await takeMyDataOff(d, g);
      g.key = next.k;
      g.epoch = r.epoch;
      g.members = {};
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
      g.fetchedAt = Date.now();
      return;
    }
    if (e.pubkey === mine || g.blocked.includes(e.pubkey)) continue;
    const p = open<Payload>(g.key, e.content);
    if (!p || p.v !== 1) continue;
    if (p.left) {
      delete g.members[e.pubkey];
      continue;
    }
    const at = e.created_at * 1000;
    if ((g.members[e.pubkey]?.at ?? 0) > at) continue;
    if (!g.members[e.pubkey] && Object.keys(g.members).length >= MAX_MEMBERS) continue;
    g.members[e.pubkey] = { name: String(p.name ?? "").slice(0, 40) || "Sans nom", at, shared: cleanShared(p.shared) };
  }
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

export const updateGroup = (id: string, change: { name?: unknown; share?: unknown }) =>
  serial(async () => {
    const { d, g } = withGroup(id);
    if (change.name !== undefined) g.name = cleanName(change.name, g.name);
    if (change.share !== undefined) g.share = cleanShare(change.share, g.share);
    save(d);
    // Unticking something must take it off the relays now, not at the next sync.
    if (change.share !== undefined) {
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
    }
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
    g.blocked = [...new Set([...g.blocked, member])];
    g.published = undefined;
    save(d);
    await takeMyDataOff(d, g, old);
    try {
      await publishGroup(d, g, true);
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
  timers.push(setInterval(fetchIfAny, FETCH_EVERY_MS), setInterval(() => busy() && publishAll().catch(() => {}), PUBLISH_CHECK_MS));
  for (const t of timers) t.unref?.();
}
