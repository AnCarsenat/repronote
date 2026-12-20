// A minimal in-memory Nostr relay for tests: EVENT (replaceable per author +
// kind + "d" tag, newest wins, same second: lowest id, as NIP-01 says), REQ
// with kinds / #d filters (stored events, EOSE, then live ones), CLOSE.
// pause() drops every connection and refuses new ones: "offline".
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

type Event = { id: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string };

export async function startRelay() {
  const store = new Map<string, Event>();
  const subs = new Map<WebSocket, Map<string, any>>();
  let paused = false;
  const match = (f: any, e: Event) => (!f.kinds || f.kinds.includes(e.kind)) && (!f["#d"] || e.tags.some((t) => t[0] === "d" && f["#d"].includes(t[1])));
  const wss = new WebSocketServer({ noServer: true });
  const server = createServer((_req, res) => res.end());
  server.on("upgrade", (req, socket, head) => (paused ? socket.destroy() : wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws))));
  wss.on("connection", (ws) => {
    subs.set(ws, new Map());
    ws.on("close", () => subs.delete(ws));
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      if (m[0] === "EVENT") {
        const e: Event = m[1];
        const key = `${e.pubkey}:${e.kind}:${e.tags.find((t) => t[0] === "d")?.[1] ?? ""}`;
        const old = store.get(key);
        if (!old || e.created_at > old.created_at || (e.created_at === old.created_at && e.id < old.id)) {
          store.set(key, e);
          for (const [w, list] of subs) for (const [sub, f] of list) if (match(f, e)) w.send(JSON.stringify(["EVENT", sub, e]));
        }
        ws.send(JSON.stringify(["OK", e.id, true, ""]));
      } else if (m[0] === "REQ") {
        subs.get(ws)!.set(m[1], m[2]);
        for (const e of store.values()) if (match(m[2], e)) ws.send(JSON.stringify(["EVENT", m[1], e]));
        ws.send(JSON.stringify(["EOSE", m[1]]));
      } else if (m[0] === "CLOSE") subs.get(ws)!.delete(m[1]);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`,
    events: () => [...store.values()],
    pause() {
      paused = true;
      for (const c of wss.clients) c.terminate();
    },
    resume: () => void (paused = false),
    close: () => new Promise<void>((r) => (wss.close(), server.close(() => r()))),
  };
}
