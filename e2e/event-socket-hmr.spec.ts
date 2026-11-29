// `hmr.applied` on the event socket (#12): `inspa --proxy` with the fake agent on a demo copy, so the app's Vite
// hot-reload socket goes through the daemon's app proxy. Two tabs show the app; a page of the daemon's origin opens
// `GET /api/events`. Saving a source file hot-updates both tabs (no reload) and the socket says it once, as
// `hmr.applied` naming that file. Opening the app alone (Vite's greeting) says nothing.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { cliBin, isWindows, killTree, makeDemoCopy, removeDir, seedWorkspace } from "./helpers";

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
  inspa = spawn(process.execPath, [cliBin, "--no-open", "--port", "0", "--proxy"], {
    cwd: app,
    env: { ...process.env, INSPA_AGENT: "fake", NO_COLOR: "1", FORCE_COLOR: "0", INSPA_SKIP_BROWSER_CHECK: "1" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows,
    windowsHide: true,
  });
  inspa.stdout!.on("data", (b: Buffer) => (log += b.toString()));
  inspa.stderr!.on("data", (b: Buffer) => (log += b.toString()));
  await expect.poll(() => /Inspa is running at (http:\/\/\S+)/.exec(log)?.[1] ?? "", { timeout: 90_000, message: log }).not.toBe("");
  baseUrl = /Inspa is running at (http:\/\/\S+)/.exec(log)![1]!;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

type Frame = { kind: string; seq?: number; event?: { type: string; files?: string[] } };

test("a saved file is one hmr.applied naming it, however many frames got the hot update", async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.goto(baseUrl);
  const health = await page.evaluate(async () => (await (await fetch("/api/health")).json()) as { appUrl: string });
  const appUrl = health.appUrl;
  expect(new URL(appUrl).port, "the app is opened through the proxy, not the dev server").not.toBe("");

  // The daemon's event socket, collecting frames in the page.
  await page.evaluate(() => {
    const w = window as unknown as { frames_: unknown[]; ws_: WebSocket };
    w.frames_ = [];
    w.ws_ = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/events`);
    w.ws_.onmessage = (m) => w.frames_.push(JSON.parse(String(m.data)));
    return new Promise((r) => (w.ws_.onopen = r));
  });
  const frames = () => page.evaluate(() => (window as unknown as { frames_: Frame[] }).frames_);
  const hmrEvents = async () => (await frames()).filter((f) => f.event?.type === "hmr.applied");

  // Two tabs of the app, each with its own hot-reload socket through the proxy.
  const tabs = [await context.newPage(), await context.newPage()];
  for (const tab of tabs) {
    const hmrSocket = tab.waitForEvent("websocket", {
      predicate: (ws) => ws.url().startsWith(appUrl.replace(/^http/, "ws").replace(/\/$/, "")),
      timeout: 30_000,
    });
    await tab.goto(appUrl);
    await hmrSocket;
    await expect(tab.getByRole("columnheader", { name: "Status" })).toBeVisible({ timeout: 30_000 });
    // A mark that survives a hot update but not a reload.
    await tab.evaluate(() => ((window as unknown as { kept_: boolean }).kept_ = true));
  }
  // Opening the app (Vite's `connected` greeting) is no update.
  await page.waitForTimeout(1_000);
  expect(await hmrEvents()).toEqual([]);

  const file = join(app, REL);
  writeFileSync(file, readFileSync(file, "utf8").replace('<th scope="col">Status</th>', '<th scope="col">State</th>'));

  for (const tab of tabs) {
    await expect(tab.getByRole("columnheader", { name: "State" })).toBeVisible({ timeout: 30_000 });
    expect(await tab.evaluate(() => (window as unknown as { kept_?: boolean }).kept_), "hot update, not a reload").toBe(true);
  }
  await expect.poll(async () => (await hmrEvents()).length, { timeout: 10_000, message: log }).toBeGreaterThan(0);
  // Both tabs heard the update; give the second socket's copy time to arrive, then count.
  await page.waitForTimeout(1_500);
  const events = await hmrEvents();
  expect(events, JSON.stringify(events)).toHaveLength(1);
  expect(events[0]!.event!.files).toContain(REL);

  // A second save is a second update.
  writeFileSync(file, readFileSync(file, "utf8").replace('<th scope="col">State</th>', '<th scope="col">Status</th>'));
  await expect(tabs[0]!.getByRole("columnheader", { name: "Status" })).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await hmrEvents()).length, { timeout: 10_000 }).toBe(2);
  await page.waitForTimeout(1_500);
  expect(await hmrEvents()).toHaveLength(2);
  for (const tab of tabs) await tab.close();
});
