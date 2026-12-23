// Playwright project `history-turns` (derived from this file, see e2e/projects.mjs): History as a conversation (#879,
// master doc › C11 · History and changes) on a real `inspa` with the fake agent, on a copy of Ledgerly:
//  1. Two prompts land, each a turn in `GET /api/session/history`, and each sends `history.entry` on the event socket
//     within 1 s of the edit's reply.
//  2. Revert one change (`POST /api/session/revert { n }`), then the other turn (`{ steps }` from its entry): each adds
//     exactly one step, the entries show the changes reverted, and the app's frame shows the reverted values.
// The turn mapping (a 3-step run with a skipped behaviour change), drafts and the skipped/Run it now path are unit
// tests: packages/core/src/session/turns.test.ts, packages/cli/src/session-history.test.ts, edit-behaviour.test.ts.
import { type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";

const REL = "src/billing/InvoiceTable.tsx";
const CUSTOMER = { src: `${REL}:14:11`, component: "InvoiceTable", tag: "th" };
const DUE = { src: `${REL}:18:11`, component: "InvoiceTable", tag: "th" };

let app = "";
let inspa: ChildProcess | undefined;

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  app = makeDemoCopy(".e2e-history-turns-");
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

type Change = { step?: number; status: string };
type Entry = { id: string; kind: string; steps: number[]; changes: Change[] };
type History = { cur: number; days: Array<{ entries: Entry[] }>; counts: { entries: number; changes: number } };
type Frame = { kind: string; event?: { type: string; entry?: Entry; counts?: History["counts"] } };

test("each landed run is a turn with an entry event; reverting a change, then a turn, is one step each and the frame shows it", async ({
  page,
  context,
  request,
}) => {
  test.setTimeout(180_000);
  const started = await startInspa(app);
  inspa = started.child;
  const headers = { origin: new URL(started.url).origin };
  const url = (path: string) => new URL(path, started.url).toString();
  const history = async () => (await (await request.get(url("/api/session/history"), { headers })).json()) as History;
  const entries = async () => (await history()).days.flatMap((d) => d.entries);
  const steps = async () =>
    ((await (await request.get(url("/api/session"), { headers })).json()) as { session: { steps: unknown[] } }).session.steps.length - 1;

  // The event socket, from the editor's origin.
  await page.goto(started.url);
  await expect(page.getByTestId("editor-session")).toHaveText("Original app", { timeout: 30_000 });
  // In a design from the start: opening one closes the event socket.
  expect((await request.post(url("/api/designs"), { headers, data: { name: "Headers" } })).status()).toBe(200);
  expect((await request.post(url("/api/designs/open"), { headers, data: { slug: "headers" }, timeout: 60_000 })).status()).toBe(200);
  await page.reload();
  await expect(page.getByTestId("editor-session")).toHaveText("Headers", { timeout: 30_000 });
  const appUrl = await page.evaluate(async () => ((await (await fetch("/api/health")).json()) as { appUrl: string }).appUrl);
  await page.evaluate(() => {
    const w = window as unknown as { frames_: Array<{ f: unknown; t: number }>; ws_: WebSocket };
    w.frames_ = [];
    w.ws_ = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/events`);
    w.ws_.onmessage = (m) => w.frames_.push({ f: JSON.parse(String(m.data)), t: Date.now() });
    return new Promise((r) => (w.ws_.onopen = r));
  });
  const entryEvents = async () =>
    (await page.evaluate(() => (window as unknown as { frames_: Array<{ f: Frame; t: number }> }).frames_)).filter((x) => x.f.event?.type === "history.entry");

  const edit = async (prompt: string, selection: typeof CUSTOMER) => {
    const res = await request.post(url("/api/edit"), { headers, data: { prompt, selection, route: "/" }, timeout: 120_000 });
    expect(res.status(), await res.text()).toBe(200);
    return Date.now();
  };

  // 1. Two prompts land: two turns, an entry event within 1 s of each reply.
  const t1 = await edit("space out the customer header\n- letter-spacing: 6px", CUSTOMER);
  await expect.poll(async () => (await entryEvents()).length, { timeout: 5_000 }).toBeGreaterThanOrEqual(1);
  const e1 = (await entryEvents())[0]!;
  expect(e1.t - t1).toBeLessThan(1000);
  expect(e1.f.event!.entry).toMatchObject({ kind: "prompt", steps: [1], changes: [{ step: 1, status: "landed" }] });

  const t2 = await edit("space out the due header\n- letter-spacing: 9px", DUE);
  await expect.poll(async () => (await entryEvents()).length, { timeout: 5_000 }).toBeGreaterThanOrEqual(2);
  const e2 = (await entryEvents())[1]!;
  expect(e2.t - t2).toBeLessThan(1000);
  expect(e2.f.event!.counts).toEqual({ entries: 2, changes: 2 });
  expect(await steps()).toBe(2);

  const tab = await context.newPage();
  await tab.goto(appUrl);
  const spacing = (name: string) => tab.getByRole("columnheader", { name }).evaluate((el) => getComputedStyle(el).letterSpacing);
  await expect.poll(() => spacing("Customer"), { timeout: 30_000 }).toBe("6px");
  await expect.poll(() => spacing("Due"), { timeout: 30_000 }).toBe("9px");

  // 2. Revert one change: one new step, the change reverted, the frame back to normal for that header only.
  const [second, first] = await entries();
  expect(first!.changes[0]!.step).toBe(1);
  const r1 = await request.post(url("/api/session/revert"), { headers, data: { n: first!.changes[0]!.step } });
  expect(r1.status(), await r1.text()).toBe(200);
  expect(await steps()).toBe(3);
  await tab.reload();
  await expect.poll(() => spacing("Customer"), { timeout: 30_000 }).toBe("normal");
  expect(await spacing("Due")).toBe("9px");
  const afterOne = await entries();
  expect(afterOne.find((e) => e.id === first!.id)!.changes[0]!.status).toBe("reverted");

  // Revert the other turn: its changes still in the files, one new step.
  const turn = afterOne.find((e) => e.id === second!.id)!;
  const left = turn.changes.filter((c) => c.status === "landed").map((c) => c.step);
  expect(left).toEqual([2]);
  const r2 = await request.post(url("/api/session/revert"), { headers, data: { steps: left } });
  expect(r2.status(), await r2.text()).toBe(200);
  expect(await steps()).toBe(4);
  await tab.reload();
  await expect.poll(() => spacing("Due"), { timeout: 30_000 }).toBe("normal");
  expect(await spacing("Customer")).toBe("normal");
  const h = await history();
  expect(
    h.days
      .flatMap((d) => d.entries)
      .find((e) => e.id === second!.id)!
      .changes.map((c) => c.status),
  ).toEqual(["reverted"]);
  expect(h.counts.changes).toBe(2); // the two revert steps; the run's changes are taken back, never rewritten
});
