// The event socket on the real daemon (#12): `inspa` with the fake agent on a demo copy. A page of the daemon's origin
// opens `GET /api/events` (a WebSocket), sends one edit, and reads it back as #314's run events (`run.created`, then
// `run.state` landed) after the step it landed as (`step.added`). Reconnecting with the last `seq` it saw replays what
// it missed, none twice.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, openDesign, startInspa } from "./helpers";

const REL = "src/billing/InvoiceTable.tsx";
let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-event-socket-runs-");
  seedWorkspace(app);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = await openDesign(started.url);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

type Frame = {
  kind: string;
  seq?: number;
  boot?: string;
  latest?: number;
  replay?: string;
  replayed?: number;
  event?: { type: string; runId?: string; state?: string };
};

test("an edit is on the event socket as run.* events, after its step.added, and a reconnect replays them", async ({ page }) => {
  test.setTimeout(90_000);
  const lines = readFileSync(join(designDir(app), REL), "utf8").split(/\r?\n/);
  const at = lines.findIndex((l) => l.includes("<th") && l.includes("Status")) + 1;
  expect(at).toBeGreaterThan(0);
  const selection = { src: `${REL}:${at}:11`, component: "InvoiceTable", tag: "th", text: "Status" };
  await page.goto(baseUrl);

  const result = await page.evaluate(async (selection) => {
    const url = (q = "") => `${location.origin.replace(/^http/, "ws")}/api/events${q}`;
    const frames: Frame[] = [];
    const ws = new WebSocket(url());
    ws.onmessage = (m) => frames.push(JSON.parse(String(m.data)) as Frame);
    await new Promise((r) => (ws.onopen = r));
    const res = await fetch("/api/edit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ selection, prompt: "tint the status header" }),
    });
    const body = (await res.json()) as { ok: boolean; jobId: string };
    const deadline = Date.now() + 20_000;
    while (!frames.some((f) => f.event?.type === "run.state" && f.event.runId === body.jobId) && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 50));
    ws.close();
    // Reconnect from just after the hello's point: everything this client saw comes again, in order.
    const hello = frames[0]!;
    const seen = frames.filter((f) => f.kind === "event");
    const again: Frame[] = [];
    const ws2 = new WebSocket(url(`?boot=${hello.boot}&after=${hello.latest ?? 0}`));
    ws2.onmessage = (m) => again.push(JSON.parse(String(m.data)) as Frame);
    const until = Date.now() + 5_000;
    while (again.length < seen.length + 1 && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    ws2.close();
    return { status: res.status, body, frames, again };
  }, selection);

  expect(result.status).toBe(200);
  expect(result.body.ok).toBe(true);
  const events = result.frames.filter((f) => f.kind === "event").map((f) => f.event!);
  const run = events.filter((e) => e.runId === result.body.jobId);
  expect(run[0]).toMatchObject({ type: "run.created", state: "running" });
  expect(run.at(-1)).toMatchObject({ type: "run.state", state: "landed" });
  const added = events.findIndex((e) => e.type === "step.added");
  expect(added).toBeGreaterThanOrEqual(0);
  expect(added).toBeLessThan(events.indexOf(run.at(-1)!));

  // The reconnect: hello says `complete`, then the events this client saw with the same seqs (and any published
  // between the two sockets after them), none twice.
  expect(result.again[0]).toMatchObject({ kind: "hello", replay: "complete" });
  const seqs = (fs: Frame[]) => fs.filter((f) => f.kind === "event").map((f) => f.seq);
  const saw = seqs(result.frames);
  const replayed = seqs(result.again);
  expect(replayed.slice(0, saw.length)).toEqual(saw);
  expect(new Set(replayed).size).toBe(replayed.length);
});
