// « Amis » end to end: three real servers on demo data (Alice, Bob, Chloé)
// talking through a test relay. Covers the cases that broke before.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { startRelay } from "./helpers/relay.ts";
import { startInstance, type Instance } from "./helpers/instances.ts";

let relay: Awaited<ReturnType<typeof startRelay>>;
let A: Instance, B: Instance, C: Instance, D: Instance;
const F = "/api/friends/";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const group = async (who: Instance, id: string) => (await who.call("/api/state")).friends.groups.find((g: any) => g.id === id);
const names = async (who: Instance, id: string) => ((await group(who, id))?.members ?? []).map((m: any) => m.name).sort().join(",");
const refresh = async (...who: Instance[]) => {
  for (const w of who) await w.call(F + "refresh", "POST");
};
async function newGroup(kind = "friends") {
  const { id } = await A.call(F + "groups", "POST", { name: "G", kind });
  await sleep(300); // its first post runs in the background
  const { code } = await A.call(F + `groups/${id}/invite`, "POST");
  return { id, code };
}

before(async () => {
  relay = await startRelay();
  [A, B, C, D] = await Promise.all([startInstance(), startInstance(), startInstance(), startInstance()]);
  for (const [who, name] of [[A, "Alice"], [B, "Bob"], [C, "Chloé"], [D, "Dan"]] as const) await who.call(F + "profile", "PUT", { name, relays: [relay.url] });
});
after(async () => {
  for (const w of [A, B, C, D]) w?.stop();
  await relay?.close();
});

describe("groups", () => {
  test("a setting changed right after creating a group is kept", async () => {
    const { id } = await A.call(F + "groups", "POST", { name: "G", kind: "class" });
    await A.call(F + `groups/${id}`, "PUT", { share: { grades: true } });
    await sleep(800);
    assert.equal((await group(A, id)).share.grades, true);
  });

  test("join, share, and nothing secret in the state or on the relay", async () => {
    const { id, code } = await newGroup();
    assert.equal((await B.call(F + "join", "POST", { code })).status, 200);
    await refresh(A);
    assert.equal(await names(A, id), "Bob");
    assert.ok((await group(A, id)).members[0].shared.timetable.length > 0);
    const key = JSON.parse(Buffer.from(code.slice(7), "base64url").toString()).k;
    assert.ok(!JSON.stringify(await A.call("/api/state")).includes(key));
    assert.ok(!JSON.stringify(relay.events()).match(/Alice|Bob|MATH/i));
  });

  test("removal: a joiner the creator hasn't seen yet keeps the group; old codes stop working", async () => {
    const { id, code } = await newGroup();
    await B.call(F + "join", "POST", { code });
    await refresh(A);
    await C.call(F + "join", "POST", { code }); // A doesn't refresh
    const bob = (await group(A, id)).members.find((m: any) => m.name === "Bob").id;
    assert.equal((await A.call(F + `groups/${id}/remove`, "POST", { member: bob })).status, 200);
    await refresh(B, C, A);
    assert.ok((await group(B, id)).removedMe);
    assert.equal(await names(A, id), "Chloé");
    assert.equal(await names(C, id), "Alice");
    const again = await B.call(F + "join", "POST", { code });
    assert.equal(again.status, 400);
    assert.match(again.error, /plus valable/);
  });

  test("only the creator can remove", async () => {
    const { id, code } = await newGroup();
    await B.call(F + "join", "POST", { code });
    await C.call(F + "join", "POST", { code });
    await refresh(A, B);
    const chloe = (await group(B, id)).members.find((m: any) => m.name === "Chloé").id;
    assert.equal((await B.call(F + `groups/${id}/remove`, "POST", { member: chloe })).status, 403);
  });

  test("leaving while offline still takes the data off later", async () => {
    const { id, code } = await newGroup();
    await C.call(F + "join", "POST", { code });
    await refresh(A);
    relay.pause();
    assert.equal((await C.call(F + `groups/${id}`, "DELETE")).status, 200);
    relay.resume();
    await refresh(A);
    assert.equal(await names(A, id), "Chloé"); // not sent yet
    await refresh(C, A);
    assert.equal(await names(A, id), "");
  });

  test("the creator deleting (even offline) closes the group for everyone, and can't revive it", async () => {
    const { id, code } = await newGroup();
    await B.call(F + "join", "POST", { code });
    await refresh(A);
    relay.pause();
    await A.call(F + `groups/${id}`, "DELETE");
    relay.resume();
    await refresh(A, B);
    assert.ok((await group(B, id)).closed);
    for (const who of [C, A]) assert.match((await who.call(F + "join", "POST", { code })).error, /supprimé/);
  });

  test("a group keeps its own relays: a member with other relays still meets the others", async () => {
    const { id, code } = await newGroup();
    const dead = [1, 2, 3, 4, 5, 6].map((n) => `ws://127.0.0.1:${9 + n}`);
    await B.call(F + "profile", "PUT", { relays: dead });
    await B.call(F + "join", "POST", { code });
    await refresh(A, B);
    assert.equal(await names(A, id), "Bob");
    assert.equal(await names(B, id), "Alice");
    await B.call(F + "profile", "PUT", { relays: [relay.url] });
  });

  test("the creator's description and README reach members, cleaned; members can't change them", async () => {
    const { id, code } = await newGroup();
    await B.call(F + "join", "POST", { code });
    const readme = "# Règles\nVoir [l'agenda](https://example.org/agenda) et [ça](javascript:alert(1))\n<img src=x onerror=alert(1)>\u202E";
    assert.equal((await A.call(F + `groups/${id}`, "PUT", { about: { description: "  La\nTG3  ", readme: readme + "x".repeat(9000) } })).status, 200);
    await refresh(B);
    const about = (await group(B, id)).about;
    assert.equal(about.description, "La TG3");
    assert.ok(about.readme.startsWith("# Règles") && about.readme.length === 8000 && !about.readme.includes("\u202E"));
    assert.equal((await B.call(F + `groups/${id}`, "PUT", { about: { description: "mine" } })).status, 403);
    await A.call(F + `groups/${id}`, "PUT", { about: { description: "", readme: "" } });
    await refresh(B);
    assert.equal((await group(B, id)).about, null);
  });

  test("bad input is refused, and other sites can't act", async () => {
    assert.equal((await A.call(F + "join", "POST", { code: "hello" })).status, 400);
    assert.equal((await A.call(F + "profile", "PUT", { relays: ["http://x"] })).status, 400);
    const r = await fetch(A.base + F + "refresh", { method: "POST", headers: { origin: "https://evil.example" } });
    assert.equal(r.status, 403);
  });
});

describe("discussion", () => {
  let id = "";
  let c = "";
  const texts = async (who: Instance) => ((await who.call(c)).messages ?? []).map((m: any) => m.text);

  before(async () => {
    const g = await newGroup();
    id = g.id;
    c = F + `groups/${id}/chat`;
    await B.call(F + "join", "POST", { code: g.code });
    await C.call(F + "join", "POST", { code: g.code });
    await refresh(A, B, C);
  });

  test("closed until the creator opens it; then each member chooses", async () => {
    assert.equal((await B.call(c, "PUT", { on: true })).status, 403);
    await A.call(c, "PUT", { on: true });
    await refresh(B);
    assert.ok((await group(B, id)).chat.open);
    assert.equal((await B.call(c, "POST", { text: "x" })).status, 409);
    await B.call(c, "PUT", { on: true });
  });

  test("messages arrive live, even several in the same second, and stay unreadable for the relay", async () => {
    await A.call(c + "/look", "POST");
    await B.call(c + "/look", "POST");
    await sleep(300);
    await A.call(c, "POST", { text: "SECRETWORD hi" });
    for (const t of ["un", "deux", "trois"]) await B.call(c, "POST", { text: t });
    await sleep(500);
    assert.deepEqual(await texts(A), ["SECRETWORD hi", "un", "deux", "trois"]);
    assert.ok(!JSON.stringify(relay.events()).includes("SECRETWORD"));
    assert.ok(JSON.stringify(relay.events()).includes("expiration"));
  });

  test("deleting: one's own, or anyone's for the creator; muting is local", async () => {
    const fromA = (await B.call(c)).messages.find((m: any) => !m.mine);
    assert.equal((await B.call(c + "/delete", "POST", { author: fromA.author, message: fromA.id })).status, 403);
    const un = (await A.call(c)).messages.find((m: any) => m.text === "un");
    await A.call(c + "/delete", "POST", { author: un.author, message: un.id });
    const deux = (await B.call(c)).messages.find((m: any) => m.text === "deux");
    await B.call(c + "/delete", "POST", { author: deux.author, message: deux.id });
    await sleep(400);
    assert.deepEqual(await texts(B), ["SECRETWORD hi", "trois"]);
    await A.call(c + "/mute", "POST", { member: deux.author, muted: true });
    assert.deepEqual(await texts(A), ["SECRETWORD hi"]);
    await A.call(c + "/mute", "POST", { member: deux.author, muted: false });
  });

  test("limits: empty, too long, too fast", async () => {
    assert.equal((await A.call(c, "POST", { text: "  " })).status, 400);
    await A.call(c, "POST", { text: "z".repeat(3000) });
    assert.equal((await texts(A)).at(-1).length, 1000);
    let refused = 0;
    for (let i = 0; i < 16; i++) if ((await A.call(c, "POST", { text: `m${i}` })).status === 429) refused++;
    assert.ok(refused > 0);
  });

  test("offline: sending says so; leaving then coming back doesn't wipe new messages", async () => {
    relay.pause();
    assert.equal((await B.call(c, "POST", { text: "lost" })).status, 502);
    await B.call(c, "PUT", { on: false });
    relay.resume();
    await B.call(c, "PUT", { on: true });
    await B.call(c, "POST", { text: "back" });
    await refresh(B, A);
    const seen = await texts(A);
    assert.ok(seen.includes("back") && !seen.includes("trois") && !seen.includes("lost"), String(seen));
  });

  test("a new message notifies on the device, never through webhooks", async (t) => {
    const posted: string[] = [];
    const hook = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c)).on("end", () => (posted.push(body), res.end()));
    });
    await new Promise<void>((r) => hook.listen(0, "127.0.0.1", r));
    t.after(() => (hook.closeAllConnections(), hook.close()));
    const url = `http://localhost:${(hook.address() as AddressInfo).port}/`;
    await refresh(C);
    assert.equal((await C.call(c, "PUT", { on: true })).status, 200); // Chloé joins and never has it on screen
    await C.call("/api/notifications", "PUT", { kinds: { message: true, grade: true, homework: true, news: true, canceled: true }, system: true, webhooks: [{ id: "w", url, format: "json" }] });
    assert.equal((await B.call(c, "POST", { text: "NOTIFYME" })).status, 200); // not Alice: the flood test rate-limited her
    await refresh(C);
    const recent = (await C.call("/api/state")).events ?? [];
    assert.ok(recent.some((e: any) => e.kind === "message" && e.body.includes("NOTIFYME") && e.title.includes("Bob")), JSON.stringify(recent.slice(0, 3)));
    // The test event goes to webhooks (forced), the message didn't.
    await C.call("/api/notifications/test", "POST");
    await sleep(300);
    assert.ok(posted.length >= 1 && posted.every((p) => !p.includes("NOTIFYME")), posted.join("\n"));
  });

  test("a message is notified once, even after the group changes key", async () => {
    const g = await newGroup();
    const chat = F + `groups/${g.id}/chat`;
    for (const w of [B, C, D]) await w.call(F + "join", "POST", { code: g.code });
    await refresh(A);
    await A.call(chat, "PUT", { on: true });
    for (const w of [B, C]) {
      await refresh(w);
      await w.call(chat, "PUT", { on: true });
    }
    await B.call(chat, "POST", { text: "ONCEONLY" });
    await refresh(C);
    const count = async () => ((await C.call("/api/state")).events ?? []).filter((e: any) => e.body === "ONCEONLY").length;
    assert.equal(await count(), 1);
    const dan = (await group(A, g.id)).members.find((m: any) => m.name === "Dan").id;
    await A.call(F + `groups/${g.id}/remove`, "POST", { member: dan }); // new key for Bob and Chloé
    await refresh(B, C, B, C);
    assert.ok((await C.call(chat)).messages.some((m: any) => m.text === "ONCEONLY"));
    assert.equal(await count(), 1);
  });

  test("closing then reopening, unseen by a member, still erases everything", async () => {
    await C.call(c, "POST", { text: "before" });
    await refresh(A);
    await A.call(c, "PUT", { on: false });
    await A.call(c, "PUT", { on: true });
    await refresh(C, A);
    assert.equal((await C.call(c)).status, 409);
    assert.ok(!(await texts(A)).includes("before"));
  });
});
