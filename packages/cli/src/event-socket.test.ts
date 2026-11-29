import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { fileURLToPath } from "node:url";
import { EVENT_SOCKET_TOO_SLOW, EventSocketFrameSchema, type EventFrame, type EventHelloFrame, type EventSocketFrame } from "@inspa/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createEventBus, type EventBus } from "./event-bus.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
let server: InspaServer | undefined;
const open: WebSocket[] = [];

afterEach(async () => {
  for (const ws of open.splice(0)) ws.terminate();
  await server?.close();
  server = undefined;
});

const changed = (file: string) => ({ type: "file.changed", files: [file], by: "inspa" }) as const;

async function start(events?: EventBus): Promise<InspaServer> {
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0, ...(events ? { events } : {}) });
  return server;
}

/** A client of the event socket: every frame it got, each checked against the protocol. */
interface Client {
  ws: WebSocket;
  frames: EventSocketFrame[];
  hello: () => EventHelloFrame;
  seqs: () => number[];
  /** Resolves once `n` frames in all have arrived. */
  until: (n: number) => Promise<void>;
  closed: Promise<{ code: number; reason: string }>;
}

function connect(s: InspaServer, query = ""): Promise<Client> {
  const ws = new WebSocket(`ws://127.0.0.1:${s.port}/api/events${query}`, { headers: { origin: `http://127.0.0.1:${s.port}` } });
  open.push(ws);
  const frames: EventSocketFrame[] = [];
  const waiters: Array<() => void> = [];
  ws.on("message", (data) => {
    frames.push(EventSocketFrameSchema.parse(JSON.parse(String(data))));
    for (const w of waiters.splice(0)) w();
  });
  const closed = new Promise<{ code: number; reason: string }>((ok) => ws.on("close", (code, reason) => ok({ code, reason: String(reason) })));
  const client: Client = {
    ws,
    frames,
    hello: () => {
      const first = frames[0];
      if (first?.kind !== "hello") throw new Error("the first frame is not hello");
      return first;
    },
    seqs: () => frames.filter((f): f is EventFrame => f.kind === "event").map((f) => f.seq),
    until: (n) =>
      new Promise<void>((ok, fail) => {
        const timer = setTimeout(() => fail(new Error(`got ${frames.length} of ${n} frames`)), 5000);
        const check = () => {
          if (frames.length >= n) {
            clearTimeout(timer);
            ok();
          } else waiters.push(check);
        };
        check();
      }),
    closed,
  };
  return new Promise((ok, fail) => {
    ws.once("open", () => client.until(1).then(() => ok(client), fail));
    ws.once("unexpected-response", (_req, res) => fail(new Error(`upgrade refused: ${res.statusCode}`)));
    ws.once("error", fail);
  });
}

/** The status a raw upgrade request is answered with. */
function upgradeStatus(port: number, path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((ok, fail) => {
    const req = request({
      host: "127.0.0.1",
      port,
      path,
      // A fresh nonce per request, as a browser sends it.
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": randomBytes(16).toString("base64"),
        ...headers,
      },
    });
    req.on("response", (res) => {
      res.resume();
      ok(res.statusCode ?? 0);
    });
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      ok(101);
    });
    req.on("error", fail);
    req.end();
  });
}

describe("event socket /api/events (#12)", () => {
  it("sends hello, then every event as it is published", async () => {
    const s = await start();
    const c = await connect(s);
    expect(c.hello()).toEqual({ kind: "hello", v: 1, boot: s.events.boot, latest: 0, replay: "none", replayed: 0 });
    s.events.publish(changed("a.ts"));
    s.events.publish({ type: "step.moved", sessionId: "s1", cur: 0, files: [] });
    await c.until(3);
    expect(c.frames.slice(1)).toMatchObject([
      { kind: "event", seq: 1, event: changed("a.ts") },
      { kind: "event", seq: 2, event: { type: "step.moved", cur: 0 } },
    ]);
  });

  it("replays what a client missed while it was away, then goes on live, with nothing twice", async () => {
    const s = await start();
    const first = await connect(s);
    for (const f of ["1", "2", "3"]) s.events.publish(changed(f));
    await first.until(4);
    expect(first.seqs()).toEqual([1, 2, 3]);
    first.ws.close();
    await first.closed;

    // Published while no one listens.
    for (const f of ["4", "5", "6"]) s.events.publish(changed(f));

    const hello = first.hello();
    const again = await connect(s, `?boot=${hello.boot}&after=${Math.max(...first.seqs())}`);
    expect(again.hello()).toMatchObject({ replay: "complete", replayed: 3, latest: 6 });
    await again.until(4);
    s.events.publish(changed("7"));
    await again.until(5);
    expect(again.seqs()).toEqual([4, 5, 6, 7]);
    expect(again.frames.slice(1).map((f) => f.kind === "event" && f.event)).toEqual(["4", "5", "6", "7"].map(changed));
  });

  it("says gap when the missed events are no longer kept, and replays none of them", async () => {
    const bus = createEventBus({ capacity: 2 });
    const s = await start(bus);
    for (const f of ["1", "2", "3", "4", "5"]) bus.publish(changed(f));
    const c = await connect(s, `?boot=${bus.boot}&after=1`);
    expect(c.hello()).toEqual({ kind: "hello", v: 1, boot: bus.boot, latest: 5, replay: "gap", replayed: 0 });
    bus.publish(changed("6"));
    await c.until(2);
    expect(c.seqs()).toEqual([6]);
    // Still kept: 5 and 6.
    const kept = await connect(s, `?boot=${bus.boot}&after=4`);
    expect(kept.hello()).toMatchObject({ replay: "complete", replayed: 2 });
    await kept.until(3);
    expect(kept.seqs()).toEqual([5, 6]);
    expect((await connect(s, `?boot=${bus.boot}&after=3`)).hello()).toMatchObject({ replay: "gap" });
  });

  it("reconnects complete after many cursor moves: live clients got each one, the replay keeps the step and each member's newest", async () => {
    const s = await start();
    const member = (id: string, x: number) => ({ id, name: id, color: "#335577", cursor: { x, y: 0.5 }, view: null });
    const live = await connect(s);
    s.events.publish({ type: "presence.join", member: member("a", 0) }); // 1
    s.events.publish({ type: "presence.join", member: member("b", 0) }); // 2
    s.events.publish({ type: "step.moved", sessionId: "s1", cur: 1, files: ["a.ts"] }); // 3
    // 1,200 moves, more than the 500 frames the daemon keeps.
    for (let i = 1; i <= 1200; i++) s.events.publish({ type: "presence.update", member: member(i % 2 ? "a" : "b", i / 1200) });
    await live.until(1 + 1203);
    expect(live.seqs()).toHaveLength(1203);

    const again = await connect(s, `?boot=${s.events.boot}&after=0`);
    expect(again.hello()).toMatchObject({ replay: "complete", replayed: 5, latest: 1203 });
    await again.until(6);
    expect(again.seqs()).toEqual([1, 2, 3, 1202, 1203]);
    expect(again.frames.slice(1).map((f) => f.kind === "event" && f.event.type)).toEqual([
      "presence.join",
      "presence.join",
      "step.moved",
      "presence.update",
      "presence.update",
    ]);
  });

  it("says reset to a client of another daemon process", async () => {
    const s = await start();
    s.events.publish(changed("1"));
    const c = await connect(s, "?boot=an-older-boot&after=1");
    expect(c.hello()).toMatchObject({ replay: "reset", replayed: 0, latest: 1, boot: s.events.boot });
  });

  it("closes a client that falls too far behind, so it resumes with after", async () => {
    const s = await start();
    const c = await connect(s);
    // Each event is about 1 MB; far more than the 4 MiB a client may have waiting, sent in one go.
    const files = Array.from({ length: 1000 }, (_, i) => `src/${"x".repeat(990)}${i}.ts`);
    for (let i = 0; i < 20; i++) s.events.publish({ type: "file.changed", files, by: "outside" });
    expect((await c.closed).code).toBe(EVENT_SOCKET_TOO_SLOW);
  });

  it("checks upgrades like every request: Host, Origin or token, the path and the query", async () => {
    const s = await start();
    const origin = `http://127.0.0.1:${s.port}`;
    expect(await upgradeStatus(s.port, "/api/events", { origin })).toBe(101);
    expect(await upgradeStatus(s.port, "/api/events", { "x-inspa-token": s.token })).toBe(101);
    expect(await upgradeStatus(s.port, "/api/events", { origin: "http://evil.example" })).toBe(403);
    expect(await upgradeStatus(s.port, "/api/events", {})).toBe(403);
    expect(await upgradeStatus(s.port, "/api/events", { origin, host: "evil.example" })).toBe(403);
    expect(await upgradeStatus(s.port, "/api/other", { origin })).toBe(404);
    expect(await upgradeStatus(s.port, "/api/events?after=3", { origin })).toBe(400);
    expect(await upgradeStatus(s.port, "/api/events?boot=b&after=x", { origin })).toBe(400);
  });

  it("tells a plain GET to upgrade", async () => {
    const s = await start();
    const res = await fetch(new URL("/api/events", s.url));
    expect(res.status).toBe(426);
    expect(res.headers.get("upgrade")).toBe("websocket");
  });

  it("drops its clients when the server closes", async () => {
    const s = await start();
    const c = await connect(s);
    await s.close();
    server = undefined;
    expect((await c.closed).code).toBe(1006);
  });
});
