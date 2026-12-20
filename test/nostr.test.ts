// Keys, signatures, group encryption (src/friends/nostr.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupTag, newGroupKey, newSecretKey, open, pairKey, publicKeyOf, seal, signEvent, validEvent } from "../src/friends/nostr.ts";

test("signed events verify, and any change breaks them", () => {
  const k = newSecretKey();
  const e = signEvent(k, [["d", "x"]], "hello");
  assert.ok(validEvent(e));
  assert.equal(validEvent({ ...e, content: "hellO" }), false);
  assert.equal(validEvent({ ...e, kind: 1 }), false);
  assert.equal(validEvent({ ...e, tags: { find: 1 } as any }), false);
});

test("posts on the same tag get increasing times (relays keep the latest)", () => {
  const k = newSecretKey();
  const times = [1, 2, 3].map(() => signEvent(k, [["d", "same"]], "x").created_at);
  assert.ok(times[0] < times[1] && times[1] < times[2], String(times));
});

test("seal/open: right key only, tampering refused", () => {
  const key = newGroupKey();
  const sealed = seal(key, { a: "é😀", n: 1 });
  assert.deepEqual(open(key, sealed), { a: "é😀", n: 1 });
  assert.equal(open(newGroupKey(), sealed), null);
  const raw = Buffer.from(sealed, "base64url");
  raw[20] ^= 1;
  assert.equal(open(key, raw.toString("base64url")), null);
});

test("pair keys are the same on both sides, different for anyone else", () => {
  const [a, b, c] = [newSecretKey(), newSecretKey(), newSecretKey()];
  assert.ok(pairKey(a, publicKeyOf(b)).equals(pairKey(b, publicKeyOf(a))));
  assert.ok(!pairKey(a, publicKeyOf(b)).equals(pairKey(c, publicKeyOf(b))));
});

test("group tags differ per key and per use", () => {
  const k = newGroupKey();
  assert.notEqual(groupTag(k, "data"), groupTag(k, "chat"));
  assert.notEqual(groupTag(k, "data"), groupTag(newGroupKey(), "data"));
});
