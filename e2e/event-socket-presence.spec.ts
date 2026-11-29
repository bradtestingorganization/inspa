// presence.* on the event socket (#12): the real daemon (`inspa`, fake agent, demo copy) relaying the in-repo stand-in
// for Inspa Cloud's editor-presence room (fake-presence-room.ts). Two editor tabs each open `GET /api/presence` (two
// more members of the room, besides the editor page itself, so the relay hears every room event more than once), and one event socket reads what the daemon
// publishes: each join, update and leave once. Closing a tab says that member left, once; closing the last says
// everyone the daemon could see left.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { startFakePresenceRoom, type FakePresenceRoom } from "./fake-presence-room";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let room: FakePresenceRoom | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  room = await startFakePresenceRoom();
  app = makeDemoCopy(".e2e-event-socket-presence-");
  const started = await startInspa(app, room.env);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (room) await room.close();
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("two tabs in the room: each presence change is on the event socket once", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto(baseUrl);
  const result = await page.evaluate(async () => {
    type Ev = { type: string; id?: string; reason?: string; member?: { id: string; cursor: unknown } };
    const said: Ev[] = [];
    const ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/events`);
    ws.onmessage = (m) => {
      const f = JSON.parse(String(m.data)) as { kind: string; event?: Ev };
      if (f.kind === "event" && f.event?.type.startsWith("presence.")) said.push(f.event);
    };
    await new Promise((r) => (ws.onopen = r));
    const wait = async (ok: () => boolean, ms = 10_000) => {
      const until = Date.now() + ms;
      while (!ok() && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
      await new Promise((r) => setTimeout(r, 300)); // anything said twice would arrive by now
    };
    const tab = () =>
      new Promise<{ es: EventSource; relay: string; you: string }>((resolve) => {
        const es = new EventSource("/api/presence");
        es.addEventListener("hello", (m) => {
          const h = JSON.parse((m as MessageEvent).data as string) as { relay: string; you: { id: string } };
          resolve({ es, relay: h.relay, you: h.you.id });
        });
      });
    // The editor page itself is in the room too (its own /api/presence); only these two tabs' members are counted.
    const ids: string[] = [];
    const ours = () => said.filter((e) => ids.includes(e.member?.id ?? e.id ?? ""));
    const a = await tab();
    ids.push(a.you);
    await wait(() => ours().length >= 1);
    const b = await tab();
    ids.push(b.you);
    await wait(() => ours().length >= 2);
    const afterJoins = ours();
    const post = await fetch("/api/presence", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ relay: b.relay, cursor: { x: 0.25, y: 0.5 } }),
    });
    await wait(() => ours().length >= 3);
    const afterUpdate = ours();
    b.es.close();
    await wait(() => ours().length >= 4);
    const afterClose = ours();
    a.es.close();
    await wait(() => ours().length >= 5);
    ws.close();
    return { a: a.you, b: b.you, postStatus: post.status, afterJoins, afterUpdate, afterClose, said: ours() };
  });

  const { a, b } = result;
  expect(result.afterJoins).toEqual([
    expect.objectContaining({ type: "presence.join", member: expect.objectContaining({ id: a }) }),
    expect.objectContaining({ type: "presence.join", member: expect.objectContaining({ id: b }) }),
  ]);
  expect(result.postStatus).toBe(200);
  // b's cursor goes up through b's relay and comes back from the room on a's stream; it is said once.
  expect(result.afterUpdate.slice(2)).toEqual([
    expect.objectContaining({ type: "presence.update", member: expect.objectContaining({ id: b, cursor: { x: 0.25, y: 0.5 } }) }),
  ]);
  expect(result.afterClose.slice(3)).toEqual([{ type: "presence.leave", id: b, reason: "closed" }]);
  expect(result.said.slice(4)).toEqual([{ type: "presence.leave", id: a, reason: "closed" }]);
  expect(result.said).toHaveLength(5);
});

test("a reconnect after 600 cursor moves is complete: the replay keeps the member's newest move, not every one", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto(baseUrl);
  const result = await page.evaluate(async () => {
    type Frame = {
      kind: string;
      seq?: number;
      boot?: string;
      replay?: string;
      replayed?: number;
      latest?: number;
      event?: { type: string; member?: { id: string; cursor: unknown } };
    };
    const socket = (query = "") =>
      new Promise<{ ws: WebSocket; frames: Frame[] }>((resolve) => {
        const frames: Frame[] = [];
        const ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/events${query}`);
        ws.onmessage = (m) => {
          frames.push(JSON.parse(String(m.data)) as Frame);
          if (frames.length === 1) resolve({ ws, frames });
        };
      });
    const wait = async (ok: () => boolean, ms = 20_000) => {
      const until = Date.now() + ms;
      while (!ok() && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    };
    const live = await socket();
    const boot = live.frames[0]!.boot!;
    const tab = await new Promise<{ es: EventSource; relay: string; you: string }>((resolve) => {
      const es = new EventSource("/api/presence");
      es.addEventListener("hello", (m) => {
        const h = JSON.parse((m as MessageEvent).data as string) as { relay: string; you: { id: string } };
        resolve({ es, relay: h.relay, you: h.you.id });
      });
    });
    const mine = (frames: Frame[], type: string) => frames.filter((f) => f.event?.type === type && f.event.member?.id === tab.you);
    await wait(() => mine(live.frames, "presence.join").length === 1);
    const resumeAt = mine(live.frames, "presence.join")[0]!.seq!;
    const moves = 600; // more than the 500 frames the daemon keeps
    for (let i = 1; i <= moves; i++) {
      await fetch("/api/presence", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ relay: tab.relay, cursor: { x: i / moves, y: 0.5 } }),
      });
    }
    await wait(() => mine(live.frames, "presence.update").length >= moves);
    const liveUpdates = mine(live.frames, "presence.update").length;
    const again = await socket(`?boot=${boot}&after=${resumeAt}`);
    const hello = again.frames[0]!;
    await wait(() => again.frames.length >= 1 + (hello.replayed ?? 0));
    const replayedUpdates = mine(again.frames, "presence.update").map((f) => f.event!.member!.cursor);
    live.ws.close();
    again.ws.close();
    tab.es.close();
    return { liveUpdates, hello, replayedUpdates };
  });

  // Every move went out live.
  expect(result.liveUpdates).toBe(600);
  // The reconnect is complete (it was a gap when every move was kept), and only the newest move is replayed.
  expect(result.hello).toMatchObject({ kind: "hello", replay: "complete" });
  expect(result.hello.latest).toBeGreaterThan(600);
  expect(result.replayedUpdates).toEqual([{ x: 1, y: 0.5 }]);
});
