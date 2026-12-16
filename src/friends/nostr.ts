import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1";
import WebSocket from "ws";

/**
 * The transport of « Amis »: Nostr relays (public servers that store small
 * signed messages, no account). repronote only uses them as an encrypted
 * mailbox, so friends get each other's updates even when the other app is closed.
 *
 * What a relay sees: a random-looking tag per group, the sender's public key
 * (a key made for repronote, not linked to the student), the time, and the
 * size. Never the data: every message is AES-256-GCM encrypted with the
 * group's key, which only travels inside invite codes (never to a relay).
 *
 * Messages are NIP-01 events of kind 30078 ("application data", replaceable:
 * the relay keeps only each member's latest one per tag), signed with BIP-340
 * Schnorr keys like any Nostr client, so standard relays accept them.
 */

export const APP_KIND = 30078;
/** Relays commonly refuse events over 64–128 kB: keep ours well under. */
export const MAX_CONTENT = 60_000;

export type NostrEvent = {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
};

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

// ---- Keys and events ----

// Randomness comes from node:crypto, never from noble's defaults: those use the
// global WebCrypto, which Node 18 (the Android app) doesn't have.
export function newSecretKey(): string {
  for (;;) {
    const candidate = randomBytes(32).toString("hex");
    if (secp256k1.utils.isValidPrivateKey(candidate)) return candidate;
  }
}

export const publicKeyOf = (secret: string) => hex(schnorr.getPublicKey(secret));

const eventHash = (e: Omit<NostrEvent, "id" | "sig">) =>
  createHash("sha256").update(JSON.stringify([0, e.pubkey, e.created_at, e.kind, e.tags, e.content])).digest("hex");

/**
 * Relays keep the latest event per tag, and times are in whole seconds: of two
 * posts made in the same second, they may keep the first (so something just
 * unticked or deleted would stay). Each post is therefore dated after the last.
 */
const lastDated = new Map<string, number>();
function nextTime(tag: string): number {
  const at = Math.max(Math.floor(Date.now() / 1000), (lastDated.get(tag) ?? 0) + 1);
  lastDated.set(tag, at);
  return at;
}

export function signEvent(secret: string, tags: string[][], content: string): NostrEvent {
  const tag = tags.find((t) => t[0] === "d")?.[1] ?? "";
  const unsigned = { pubkey: publicKeyOf(secret), created_at: nextTime(tag), kind: APP_KIND, tags, content };
  const id = eventHash(unsigned);
  return { ...unsigned, id, sig: hex(schnorr.sign(id, secret, randomBytes(32))) };
}

/** A relay could hand us anything: check the id and the signature ourselves. */
export function validEvent(e: NostrEvent): boolean {
  try {
    if (!e || typeof e.content !== "string" || !/^[0-9a-f]{64}$/.test(e.pubkey) || !/^[0-9a-f]{128}$/.test(e.sig)) return false;
    // A validly signed event can still have any shape: the code reading it expects these.
    if (e.kind !== APP_KIND || !Number.isInteger(e.created_at)) return false;
    if (!Array.isArray(e.tags) || !e.tags.every((t) => Array.isArray(t) && t.every((x) => typeof x === "string"))) return false;
    if (eventHash(e) !== e.id) return false;
    return schnorr.verify(e.sig, e.id, e.pubkey);
  } catch {
    return false;
  }
}

// ---- Group encryption ----

export const newGroupKey = () => randomBytes(32).toString("base64url");

/** Public tag of a group on the relays: derived from the key, so it says nothing about the group. */
export const groupTag = (key: string, label: "data" | "rekey" | "chat") =>
  createHmac("sha256", Buffer.from(key, "base64url")).update(`repronote/friends/1/${label}`).digest("hex").slice(0, 40);

/** gzip + AES-256-GCM: base64url(iv | ciphertext | tag). */
export function seal(key: string | Buffer, value: unknown): string {
  const k = typeof key === "string" ? Buffer.from(key, "base64url") : key;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  const body = Buffer.concat([cipher.update(gzipSync(JSON.stringify(value))), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString("base64url");
}

/** null when it isn't ours (wrong key, tampered, garbage). */
export function open<T = unknown>(key: string | Buffer, text: string): T | null {
  try {
    const k = typeof key === "string" ? Buffer.from(key, "base64url") : key;
    const raw = Buffer.from(text, "base64url");
    if (raw.length < 29) return null;
    const decipher = createDecipheriv("aes-256-gcm", k, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const plain = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]);
    return JSON.parse(gunzipSync(plain, { maxOutputLength: 4 * 1024 * 1024 }).toString("utf8")) as T;
  } catch {
    return null;
  }
}

/** Key shared by two members only (ECDH on their Nostr keys): used to hand a new group key to each remaining member. */
export function pairKey(mySecret: string, theirPubkey: string): Buffer {
  const shared = secp256k1.getSharedSecret(mySecret, `02${theirPubkey}`).subarray(1);
  return createHmac("sha256", Buffer.from(shared)).update("repronote/friends/1/pair").digest();
}

// ---- Relays ----

const TIMEOUT_MS = 8_000;
/** Our messages are under MAX_CONTENT; ws would otherwise accept 100 MB from a relay. */
const MAX_MESSAGE_BYTES = 1024 * 1024;

function connect(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { handshakeTimeout: TIMEOUT_MS, maxPayload: MAX_MESSAGE_BYTES, headers: { "User-Agent": "repronote" } });
    // Always listened to: an "error" with no listener would crash the whole server.
    // Before "open" it fails the connection; after, the socket just closes.
    ws.on("error", reject);
    ws.once("open", () => resolve(ws));
  });
}

/** Sends an event; true when the relay says it stored it. */
export async function publish(url: string, event: NostrEvent): Promise<boolean> {
  const ws = await connect(url);
  try {
    return await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), TIMEOUT_MS);
      ws.once("close", () => (clearTimeout(timer), resolve(false)));
      ws.on("message", (raw) => {
        try {
          const msg = JSON.parse(String(raw));
          if (msg[0] === "OK" && msg[1] === event.id) {
            clearTimeout(timer);
            resolve(msg[2] === true);
          }
        } catch {}
      });
      ws.send(JSON.stringify(["EVENT", event]));
    });
  } finally {
    ws.close();
  }
}

/** Events matching the filter that the relay has, until it says it sent them all (EOSE). */
export async function query(url: string, filter: Record<string, unknown>): Promise<NostrEvent[]> {
  const ws = await connect(url);
  const sub = randomBytes(6).toString("hex");
  const events: NostrEvent[] = [];
  try {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, TIMEOUT_MS);
      ws.once("close", () => (clearTimeout(timer), resolve()));
      ws.on("message", (raw) => {
        try {
          const msg = JSON.parse(String(raw));
          if (msg[1] !== sub) return;
          if (msg[0] === "EVENT" && events.length < 500) events.push(msg[2]);
          if (msg[0] === "EOSE" || msg[0] === "CLOSED") {
            clearTimeout(timer);
            resolve();
          }
        } catch {}
      });
      ws.send(JSON.stringify(["REQ", sub, filter]));
    });
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(["CLOSE", sub]));
  } finally {
    ws.close();
  }
  return events.filter(validEvent);
}

/**
 * Stays connected and reports matching events as they arrive (first the ones
 * the relay already has). Used only while a discussion is on screen.
 */
export function watch(url: string, filter: Record<string, unknown>, onEvent: (e: NostrEvent) => void): { alive: () => boolean; stop: () => void } {
  let ws: WebSocket | null = null;
  let stopped = false;
  let over = false;
  connect(url).then(
    (socket) => {
      if (stopped) return socket.close();
      ws = socket;
      const sub = randomBytes(6).toString("hex");
      socket.once("close", () => (over = true));
      socket.on("message", (raw) => {
        try {
          const msg = JSON.parse(String(raw));
          if (msg[0] === "EVENT" && msg[1] === sub && validEvent(msg[2])) onEvent(msg[2]);
          if (msg[0] === "CLOSED" && msg[1] === sub) socket.close();
        } catch {}
      });
      socket.send(JSON.stringify(["REQ", sub, filter]));
    },
    () => (over = true),
  );
  return {
    alive: () => !over && !stopped,
    stop() {
      stopped = true;
      ws?.close();
    },
  };
}
