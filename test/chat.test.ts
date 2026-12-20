// What members send in a discussion is checked (src/friends/chat.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { KEEP_MS, MAX_LENGTH, cleanPost, cleanText, recent } from "../src/friends/chat.ts";

test("text: control and direction-reversing characters go, length is capped", () => {
  assert.equal(cleanText("a\u202Eb\u0007c\r\nd"), "a b c\nd");
  assert.equal(cleanText("x".repeat(5000)).length, MAX_LENGTH);
  assert.equal(cleanText("\n\n\n\nx\n\n\n\ny  "), "x\n\ny");
  assert.equal([...cleanText("😀".repeat(MAX_LENGTH + 5))].length, MAX_LENGTH); // no broken emoji at the cut
});

test("messages: bad ids, empty texts, duplicates and future dates are dealt with", () => {
  const now = Date.now();
  const { msgs } = cleanPost({ msgs: [
    { i: "aaaaaaaaaaaa", t: now - 1000, x: "ok" },
    { i: "aaaaaaaaaaaa", t: now - 900, x: "duplicate id" },
    { i: "nothex", t: now, x: "bad id" },
    { i: "bbbbbbbbbbbb", t: now, x: "   " },
    { i: "cccccccccccc", t: now + 86_400_000, x: "from the future" },
    { i: "dddddddddddd", t: now - KEEP_MS - 1, x: "too old" },
  ] }, now);
  assert.deepEqual(msgs.map((m) => m.x), ["ok", "from the future"]);
  assert.ok(msgs[1].t <= now + 1000);
});

test("hidden list accepts only well-formed keys", () => {
  const good = `${"a".repeat(64)}:${"b".repeat(12)}`;
  assert.deepEqual(cleanPost({ msgs: [], hide: [good, "x:y", 3] }, Date.now()).hide, [good]);
});

test("old messages are dropped", () => {
  assert.equal(recent([{ i: "a", t: Date.now() - KEEP_MS - 5, x: "old" }, { i: "b", t: Date.now(), x: "new" }]).length, 1);
});
