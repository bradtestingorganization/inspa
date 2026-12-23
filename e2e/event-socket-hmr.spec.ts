// `hmr.applied` on the event socket (#12): `inspa --proxy` with the fake agent on a demo copy, so the app's Vite
// hot-reload socket goes through the daemon's app proxy. Two tabs show the app; a page of the daemon's origin opens
// `GET /api/events`. Saving a source file hot-updates both tabs (no reload) and the socket says it once, as
// `hmr.applied` naming that file. Opening the app alone (Vite's greeting) says nothing.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { designDir, cliBin, isWindows, killTree, makeDemoCopy, openDesign, removeDir, seedWorkspace } from "./helpers";

const REL = "src/billing/InvoiceTable.tsx";
let app = "";
let inspa: ChildProcess | undefined;
let log = "";
let baseUrl = "";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-event-socket-hmr-");
  seedWorkspace(app);
  // The demo has the Vite plugin, so it opens directly by default; `--proxy` puts the app proxy in front.
  inspa = spawn(process.execPath, [cliBin, "canvas", "--no-open", "--port", "0", "--proxy"], {
    cwd: app,
    env: { ...process.env, INSPA_AGENT: "fake", NO_COLOR: "1", FORCE_COLOR: "0", INSPA_SKIP_BROWSER_CHECK: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows,
    windowsHide: true,
  });
  inspa.stdout!.on("data", (b: Buffer) => (log += b.toString()));
  inspa.stderr!.on("data", (b: Buffer) => (log += b.toString()));
  await expect.poll(() => /Inspa is running at (http:\/\/\S+)/.exec(log)?.[1] ?? "", { timeout: 90_000, message: log }).not.toBe("");
  // In a design: opening one ends every socket, so the specs' own must come after it.
  baseUrl = await openDesign(/Inspa is running at (http:\/\/\S+)/.exec(log)![1]!);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

type Frame = { kind: string; seq?: number; event?: { type: string; files?: string[]; by?: string; ms?: number } };

test("a saved file is one hmr.applied naming it, however many frames got the hot update", async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.goto(baseUrl);
  const health = await page.evaluate(async () => (await (await fetch("/api/health")).json()) as { appUrl: string });
  const appUrl = health.appUrl;
  expect(new URL(appUrl).port, "the app is opened through the proxy, not the dev server").not.toBe("");

  // The daemon's event socket, collecting frames in the page.
  await page.evaluate(() => {
    const w = window as unknown as { frames_: unknown[]; at_: number[]; ws_: WebSocket };
    w.frames_ = [];
    w.at_ = [];
    w.ws_ = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/events`);
    w.ws_.onmessage = (m) => {
      w.frames_.push(JSON.parse(String(m.data)));
      w.at_.push(Date.now());
    };
    return new Promise((r) => (w.ws_.onopen = r));
  });
  const frames = () => page.evaluate(() => (window as unknown as { frames_: Frame[] }).frames_);
  const hmrEvents = async () => (await frames()).filter((f) => f.event?.type === "hmr.applied");
  /** Every hmr.applied with when the socket delivered it: a copy held back past the dedupe window shows as a late one. */
  const hmrSaid = async () => {
    const [fs, at] = await page.evaluate(() => {
      const w = window as unknown as { frames_: Frame[]; at_: number[] };
      return [w.frames_, w.at_] as const;
    });
    return fs.flatMap((f, i) => (f.event?.type === "hmr.applied" ? [{ at: at[i], files: f.event.files, ms: f.event.ms }] : []));
  };

  /**
   * A fence on the event socket: a file only the project watcher hears (no module imports it, so the dev server sends
   * no update), written now. Its `file.changed` is published after everything the daemon published before the write,
   * and one socket keeps order, so once it is here so is every earlier `hmr.applied`.
   */
  let fences = 0;
  const fence = async () => {
    const name = `e2e-fence-${++fences}.txt`;
    writeFileSync(join(designDir(app), name), String(fences));
    await expect
      .poll(async () => (await frames()).some((f) => f.event?.type === "file.changed" && f.event.files?.includes(name)), { timeout: 10_000, message: log })
      .toBe(true);
  };

  // Two tabs of the app, each with its own hot-reload socket through the proxy, and every message each socket heard.
  // The proxy hands a dev server message to the daemon before it forwards it (packages/cli/src/proxy/upgrade.ts), so a
  // message a tab heard is one the daemon has already turned into an event or not.
  const appWs = appUrl.replace(/^http/, "ws").replace(/\/$/, "");
  const heard: string[][] = [];
  const listen = (tab: Page, into: string[]) =>
    tab.on("websocket", (ws) => {
      if (ws.url().startsWith(appWs)) ws.on("framereceived", (f) => into.push(String(f.payload)));
    });
  const said = (i: number, type: string) => heard[i]!.filter((m) => m.includes(`"type":"${type}"`)).length;
  /** "ok" once both tabs heard `n` updates; else what they heard, so a failure shows it. */
  const bothHeard = (n: number) => () => (said(0, "update") === n && said(1, "update") === n ? "ok" : JSON.stringify(heard));
  const tabs = [await context.newPage(), await context.newPage()];
  for (const [i, tab] of tabs.entries()) {
    heard.push([]);
    listen(tab, heard[i]!);
    const hmrSocket = tab.waitForEvent("websocket", { predicate: (ws) => ws.url().startsWith(appWs), timeout: 30_000 });
    await tab.goto(appUrl);
    await hmrSocket;
    await expect(tab.getByRole("columnheader", { name: "Status" })).toBeVisible({ timeout: 30_000 });
    // A mark that survives a hot update but not a reload.
    await tab.evaluate(() => ((window as unknown as { kept_: boolean }).kept_ = true));
  }
  // Opening the app (Vite's `connected` greeting) is no update: both tabs heard it, and nothing was said for it.
  await expect.poll(() => [said(0, "connected"), said(1, "connected")], { timeout: 10_000 }).toEqual([1, 1]);
  await fence();
  expect(await hmrEvents()).toEqual([]);

  const file = join(designDir(app), REL);
  // Saved as editors (and Inspa) do: a temp file renamed over it, which the dev server hears as one change (a plain
  // write is a truncate and then a write, which a busy dev server can hear as two). The project watcher must keep
  // hearing the file after it is replaced that way, for this save, the next one and the next test's (#1741). The temp
  // name is one the watcher never reports, and no module imports it.
  let saves = 0;
  const save = (from: string, to: string) => {
    const tmp = `${file}.inspa-e2e-${++saves}.tmp`;
    writeFileSync(tmp, readFileSync(file, "utf8").replace(from, to));
    renameSync(tmp, file);
  };
  save('<th scope="col">Status</th>', '<th scope="col">State</th>');

  for (const tab of tabs) {
    await expect(tab.getByRole("columnheader", { name: "State" })).toBeVisible({ timeout: 30_000 });
    expect(await tab.evaluate(() => (window as unknown as { kept_?: boolean }).kept_), "hot update, not a reload").toBe(true);
  }
  // Both tabs heard the update, so the daemon has had both copies; past the fence, every event for them is here.
  await expect.poll(bothHeard(1), { timeout: 10_000 }).toBe("ok");
  await fence();
  const events = await hmrEvents();
  expect(events, JSON.stringify(await hmrSaid())).toHaveLength(1);
  expect(events[0]!.event!.files).toContain(REL);
  // A save made outside Inspa: file.changed says so, and the hot update has no time from an Inspa write.
  expect(events[0]!.event!.ms).toBeUndefined();
  const changed = (await frames()).filter((f) => f.event?.type === "file.changed" && f.event.files?.includes(REL));
  expect(changed.map((f) => f.event!.by)).toEqual(["outside"]);

  // A second save is a second update.
  save('<th scope="col">State</th>', '<th scope="col">Status</th>');
  for (const tab of tabs) await expect(tab.getByRole("columnheader", { name: "Status" })).toBeVisible({ timeout: 30_000 });
  await expect.poll(bothHeard(2), { timeout: 10_000 }).toBe("ok");
  await fence();
  const after = await hmrEvents();
  expect(after, JSON.stringify(await hmrSaid())).toHaveLength(2);
  for (const tab of tabs) await tab.close();
});

test("an edit Inspa makes is file.changed by inspa, and its hot update says how long from the write (ms)", async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.goto(baseUrl);
  const appUrl = await page.evaluate(async () => ((await (await fetch("/api/health")).json()) as { appUrl: string }).appUrl);
  await page.evaluate(() => {
    const w = window as unknown as { frames_: unknown[]; ws_: WebSocket };
    w.frames_ = [];
    w.ws_ = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/events`);
    w.ws_.onmessage = (m) => w.frames_.push(JSON.parse(String(m.data)));
    return new Promise((r) => (w.ws_.onopen = r));
  });
  // Only what happens from here: the socket replays earlier events on connect.
  const from = await page.evaluate(() => (window as unknown as { frames_: Frame[] }).frames_.length);
  const frames = async () => (await page.evaluate(() => (window as unknown as { frames_: Frame[] }).frames_)).slice(from);

  // A tab of the app, so the dev server sends a hot update through the proxy.
  const tab = await context.newPage();
  const hmrSocket = tab.waitForEvent("websocket", {
    predicate: (ws) => ws.url().startsWith(appUrl.replace(/^http/, "ws").replace(/\/$/, "")),
    timeout: 30_000,
  });
  await tab.goto(appUrl);
  await hmrSocket;
  await expect(tab.getByRole("columnheader", { name: "Status" })).toBeVisible({ timeout: 30_000 });

  // The fake agent edits the Status header's style through the daemon: no History step has to come first.
  const line =
    readFileSync(join(designDir(app), REL), "utf8")
      .split(/\r?\n/)
      .findIndex((l) => l.includes('<th scope="col">Status</th>')) + 1;
  const res = await page.request.post(new URL("/api/edit", baseUrl).toString(), {
    headers: { origin: new URL(baseUrl).origin },
    data: { prompt: "make the status header stand out", selection: { src: `${REL}:${line}:11`, component: "InvoiceTable", tag: "th" } },
    timeout: 90_000,
  });
  expect(res.status(), await res.text()).toBe(200);
  expect(((await res.json()) as { files: string[] }).files).toContain(REL);

  // Every file.changed naming it says `inspa`. The run writes the file more than once (two temp-and-rename writes
  // about 5 s apart under the fake agent); before #1741 the watcher went deaf after the first and hid the second.
  const byOfChanges = async () => (await frames()).filter((f) => f.event?.type === "file.changed" && f.event.files?.includes(REL)).map((f) => f.event!.by);
  await expect.poll(async () => (await byOfChanges()).length, { timeout: 10_000, message: log }).toBeGreaterThan(0);
  expect(new Set(await byOfChanges())).toEqual(new Set(["inspa"]));
  await expect
    .poll(async () => (await frames()).filter((f) => f.event?.type === "hmr.applied" && f.event.files?.includes(REL)).length, { timeout: 15_000, message: log })
    .toBeGreaterThan(0);
  const update = (await frames()).find((f) => f.event?.type === "hmr.applied" && f.event.files?.includes(REL))!;
  expect(update.event!.ms, JSON.stringify(update)).toBeGreaterThanOrEqual(0);
  expect(update.event!.ms).toBeLessThan(10_000);
  await tab.close();
});
