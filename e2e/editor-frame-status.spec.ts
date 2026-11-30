// Playwright project `editor-frame-status` (derived from this file, see e2e/projects.mjs): frame status in the frame
// (#560 FR-8; master doc › E04 Frames › "FR-8 Frame status") on examples/ledgerly, behind ?editor=2, INSPA_AGENT=fake:
//   1. a route whose component really throws (`TypeError: items is undefined`, written into the demo copy's
//      InvoiceTable.tsx before inspa starts) shows "This screen crashed" in the frame, with the message and the file and
//      line, and the header chip in danger; its neighbour stays live.
//   2. in Simple (a draft file), the crashed card is a plain sentence with no file path, message or stack.
// Not here yet (#560 is landing in parts): the sign-in card (302 → /login), snapshots when the app stops, the one build
// banner on a compile error, and the no-white-frame pixel check at 100 ms.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    {
      id: "s1",
      route: "/dashboard",
      label: "Dashboard",
      viewport: "desktop",
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    },
    {
      id: "s2",
      route: "/invoices",
      label: "Invoices",
      viewport: "desktop",
      x: 1440,
      y: 0,
      w: 1280,
      h: 800,
    },
  ],
};
const FILE = "src/billing/InvoiceTable.tsx";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let line = 0;

// One inspa for the file; the Simple case runs last (see it).
test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-frame-status-");
  seedWorkspace(app, WORKSPACE);
  // The Invoices table throws as it renders; the Dashboard doesn't use it.
  const lines = readFileSync(join(app, FILE), "utf8").split("\n");
  const at = lines.findIndex((l) => l.startsWith("export function InvoiceTable("));
  expect(at).toBeGreaterThanOrEqual(0);
  lines.splice(at + 1, 0, '  throw new TypeError("items is undefined");');
  line = at + 2;
  writeFileSync(join(app, FILE), lines.join("\n"));
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);

test("a route that throws says 'This screen crashed' in its frame, with the message and the file and line", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, {
    timeout: 30_000,
  });
  await page.keyboard.press("Shift+!");

  const card = frame(page, "s2").getByTestId("editor-frame-status");
  await expect(card).toHaveAttribute("data-status", "crashed", {
    timeout: 30_000,
  });
  await expect(card).toHaveAttribute("role", "alert");
  await expect(card.locator("b")).toHaveText("This screen crashed");
  const detail = card.getByTestId("editor-frame-status-detail");
  await expect(detail).toContainText("items is undefined");
  await expect(detail).toContainText(`InvoiceTable.tsx:${line}`);
  const chip = frame(page, "s2").getByTestId("editor-frame-status-chip");
  await expect(chip).toBeVisible();
  await expect(chip).toHaveClass(/v-chip--err/);
  // The neighbour is live: no card, no status chip.
  await expect(frame(page, "s1").getByTestId("editor-frame-status")).toHaveCount(0);
  await expect(frame(page, "s1").getByTestId("editor-frame-status-chip")).toHaveCount(0);
  if (process.env.INSPA_SHOTS)
    await page.screenshot({
      path: join(process.env.INSPA_SHOTS, "frame-crashed.png"),
    });
});

// Last: on a draft file a crash also starts the agent's one fix by itself (E04 FR-8 Simple column), which may write
// to the demo copy.
test("in Simple (a draft file) the crashed card is a plain sentence: no file path, no message, no stack", async ({ page }) => {
  // A canvas with no repo linked is shown as a draft file: depth follows the file (Simple; #722, GET /api/drafts/file).
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ repoLinked: false }),
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, {
    timeout: 30_000,
  });
  // The depth arrives from GET /api/drafts/file after the first paint: wait until the editor shows a draft.
  await expect(page.getByTestId("editor-handoff")).toHaveText("Make it real", { timeout: 15_000 });
  await page.keyboard.press("Shift+!");

  const card = frame(page, "s2").getByTestId("editor-frame-status");
  await expect(card).toHaveAttribute("data-status", "crashed", {
    timeout: 30_000,
  });
  await expect(card.locator("b")).toHaveText("This screen ran into a problem");
  await expect(card.getByTestId("editor-frame-status-detail")).toHaveCount(0);
  const text = await card.innerText();
  expect(text).not.toContain("InvoiceTable");
  expect(text).not.toMatch(/\.tsx|:\d+\b/);
  expect(text).not.toContain("items is undefined");
  await expect(frame(page, "s1").getByTestId("editor-frame-status")).toHaveCount(0);
  if (process.env.INSPA_SHOTS)
    await page.screenshot({
      path: join(process.env.INSPA_SHOTS, "frame-crashed-simple.png"),
    });
});
