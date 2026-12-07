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
 * - Leaving replaces my snapshot with an empty one, so the relays stop
 *   serving my data.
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
  published?: { hash: string; at: number };
  fetchedAt?: number;
  error?: string;
};
type Data = { name: string; relays: string[]; groups: Group[] };
type Payload = { v: 1; name: string; shared?: Shared; left?: true };

export const DEFAULT_RELAYS = ["wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net"];
const INVITE_PREFIX = "RNGRP1:";
/** wss:// relays, or ws:// on this machine (a relay you run yourself, tests). */
const RELAY_URL = /^(wss:\/\/[a-z0-9.-]+(:\d+)?(\/\S*)?|ws:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?)$/i;
const MAX_GROUPS = 20;
const MAX_MEMBERS = 60;
const MAX_RELAYS = 6;
/** Re-post even if nothing changed, so relays that drop old messages keep ours. */
const REPOST_MS = 12 * 3600_000;
const FETCH_EVERY_MS = 5 * 60_000;
const PUBLISH_CHECK_MS = 30 * 60_000;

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
const me = () => publicKeyOf(secret());

function data(): Data {
  const d = store.getSetting<Data>("friends");
  return { name: d?.name ?? "", relays: d?.relays?.length ? d.relays : DEFAULT_RELAYS, groups: d?.groups ?? [] };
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
async function broadcast(d: Data, event: NostrEvent): Promise<void> {
  const results = await Promise.allSettled(d.relays.map((r) => publish(r, event)));
  if (!results.some((r) => r.status === "fulfilled" && r.value)) throw new Error("Aucun relais n'a accepté le message (connexion ?).");
}

/** The latest event per (author, tag) across all relays. */
async function collect(d: Data, tags: string[]): Promise<NostrEvent[]> {
  const results = await Promise.allSettled(d.relays.map((r) => query(r, { kinds: [30078], "#d": tags, limit: 300 })));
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

const post = (d: Data, key: string, label: "data" | "rekey", value: unknown) => {
  const content = seal(key, value);
  if (content.length > MAX_CONTENT) throw new Error("Message trop gros pour les relais.");
  return broadcast(d, signEvent(secret(), [["d", groupTag(key, label)]], content));
};

// ---- Publishing my snapshot ----

function myPayload(d: Data, g: Group): Payload {
  const full: Payload = { v: 1, name: myName(d), shared: buildShared(store, g.share) };
  if (seal(g.key, full).length <= MAX_CONTENT) return full;
  return { ...full, shared: shrink(full.shared!) };
}

async function publishGroup(d: Data, g: Group, force = false): Promise<void> {
  if (g.removedMe) return;
  const payload = myPayload(d, g);
  const hash = JSON.stringify(payload);
  if (!force && g.published?.hash === hash && Date.now() - g.published.at < REPOST_MS) return;
  await post(d, g.key, "data", payload);
  g.published = { hash, at: Date.now() };
}

/** After a sync (new data) and every half hour: post what changed. */
export const publishAll = (force = false) =>
  serial(async () => {
    const d = data();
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
  const events = await collect(d, [dataTag, rekeyTag]);

  // The creator changed the key (someone was removed): take the new one, if it was handed to me.
  const rekey = events.find((e) => e.pubkey === g.admin && e.pubkey !== mine && e.tags.some((t) => t[0] === "d" && t[1] === rekeyTag));
  if (rekey) {
    const r = open<{ epoch: number; for: Record<string, string> }>(g.key, rekey.content);
    if (r && r.epoch > g.epoch) {
      const sealed = r.for?.[mine];
      const next = sealed ? open<{ k: string }>(pairKey(secret(), g.admin), sealed) : null;
      if (!next?.k) {
        g.removedMe = true;
        g.members = {};
        return;
      }
      await post(d, g.key, "data", { v: 1, name: myName(d), left: true } satisfies Payload).catch(() => {});
      g.key = next.k;
      g.epoch = r.epoch;
      g.members = {};
      g.published = undefined;
      return fetchGroup(d, g);
    }
  }

  for (const e of events) {
    if (e.pubkey === mine || g.blocked.includes(e.pubkey)) continue;
    if (!e.tags.some((t) => t[0] === "d" && t[1] === dataTag)) continue;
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
    for (const g of d.groups) {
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
    const g: Group = {
      id: randomBytes(8).toString("hex"),
      name: cleanName(name, k === "class" ? String(store.get<any>("user")?.className ?? "Ma classe") : "Mes amis"),
      kind: k,
      key: newGroupKey(),
      epoch: 0,
      admin: me(),
      share: { ...DEFAULT_SHARE[k] },
      members: {},
      blocked: [],
    };
    d.groups.push(g);
    save(d);
    publishGroup(d, g).then(() => save(d), (err) => ((g.error = err.message), save(d)));
    return { id: g.id };
  });

export function inviteCode(id: string): string {
  const { d, g } = withGroup(id);
  if (g.removedMe) throw new FriendsError("Vous ne faites plus partie de ce groupe.");
  const invite = { v: 1, i: g.id, k: g.key, e: g.epoch, n: g.name, t: g.kind, a: g.admin, r: d.relays.slice(0, MAX_RELAYS) };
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
    if (existing && !existing.removedMe) throw new FriendsError(`Vous êtes déjà dans « ${existing.name} ».`);
    if (!existing && d.groups.length >= MAX_GROUPS) throw new FriendsError(`${MAX_GROUPS} groupes au maximum.`);
    const kind: GroupKind = inv.t === "class" ? "class" : "friends";
    // Relays of the group: added to mine so we meet on the same ones.
    const relays = (Array.isArray(inv.r) ? inv.r : []).filter((r: unknown) => typeof r === "string" && RELAY_URL.test(r));
    d.relays = [...new Set([...d.relays, ...relays])].slice(0, MAX_RELAYS);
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
    };
    d.groups = [...d.groups.filter((x) => x.id !== g.id), g];
    save(d);
    try {
      await fetchGroup(d, g);
      await publishGroup(d, g);
    } catch (err) {
      g.error = (err as Error).message;
    }
    save(d);
    return { id: g.id, name: g.name, removed: Boolean(g.removedMe) };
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

export const leaveGroup = (id: string) =>
  serial(async () => {
    const { d, g } = withGroup(id);
    if (!g.removedMe) await post(d, g.key, "data", { v: 1, name: myName(d), left: true } satisfies Payload).catch(() => {});
    d.groups = d.groups.filter((x) => x !== g);
    save(d);
  });

/** Creator only: a new key for everyone else; the removed member can't read anything new. */
export const removeMember = (id: string, member: string) =>
  serial(async () => {
    const { d, g } = withGroup(id);
    const mine = me();
    if (g.admin !== mine) throw new FriendsError("Seul le créateur du groupe peut retirer quelqu'un.", 403);
    if (!g.members[member]) throw new FriendsError("Membre introuvable.", 404);
    const next = newGroupKey();
    const keep = Object.keys(g.members).filter((p) => p !== member);
    const forEach: Record<string, string> = {};
    for (const p of keep) forEach[p] = seal(pairKey(secret(), p), { k: next });
    await post(d, g.key, "rekey", { epoch: g.epoch + 1, for: forEach });
    await post(d, g.key, "data", { v: 1, name: myName(d), left: true } satisfies Payload).catch(() => {});
    g.key = next;
    g.epoch += 1;
    delete g.members[member];
    g.blocked = [...new Set([...g.blocked, member])];
    g.published = undefined;
    await publishGroup(d, g, true);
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
  const fetchIfAny = () => data().groups.length && fetchAll().catch(() => {});
  setTimeout(fetchIfAny, 15_000).unref?.();
  timers.push(setInterval(fetchIfAny, FETCH_EVERY_MS), setInterval(() => data().groups.length && publishAll().catch(() => {}), PUBLISH_CHECK_MS));
  for (const t of timers) t.unref?.();
}
