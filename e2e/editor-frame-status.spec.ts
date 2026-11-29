// Playwright project `editor-frame-status` (derived from this file, see e2e/projects.mjs): FR-8 frame status in the
// new editor (#560, master doc › E04 Frames › "FR-8 Frame status") on examples/ledgerly, behind ?editor=2:
//   1. a crash reported to the daemon (POST /api/frames/status, the relay's route) shows "This screen crashed" inside
//      that frame with the message and file:line in mono, the header's danger chip, and a polite live-region line;
//      the neighbour frame stays live. Fix it and Open file are aria-disabled with the tooltip (no host path yet).
//   2. in Simple the crashed card has no file path and reads "Try to fix it";
//   3. sign-in and snapshot (statuses only the daemon's proxy sets) draw their cards; a snapshot fades the frame to
//      60% and puts its age in the header;
//   4. a broken build dims every frame to 40% under exactly one banner, and clears when the build is fixed.
// 3 and 4 answer GET /api/frames/status from the test (page.route): the daemon sets those from its app proxy and
// dev server, which this spec doesn't break.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-frame-status-");
  seedWorkspace(app, WORKSPACE);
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

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
}

/** Reports a frame's status to the daemon from the page (same origin), as the overlay relay does. */
async function report(page: Page, frameId: string, status: Record<string, unknown>) {
  const res = await page.evaluate(
    async ([frameId, status]) => {
      const r = await fetch("/api/frames/status", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ frameId, status }),
      });
      return { code: r.status, body: await r.json() };
    },
    [frameId, status] as const,
  );
  expect(res.code, JSON.stringify(res.body)).toBe(200);
}

const CRASH = { kind: "crashed", message: "TypeError: items is undefined", source: { file: "src/InvoiceTable.tsx", line: 42 } };

test.afterEach(async ({ page }) => {
  // Clear the crash on the daemon so each test starts live.
  if (page.url().startsWith(baseUrl)) await report(page, "s1", { kind: "live" }).catch(() => undefined);
});

test("FR-8: a crashed frame says so inside itself, with the error, file:line and the danger chip", async ({ page }) => {
  await open(page);
  await report(page, "s1", CRASH);
  const card = frame(page, "s1").getByTestId("editor-frame-status");
  await expect(card).toBeVisible({ timeout: 10_000 });
  await expect(card).toHaveAttribute("data-status", "crashed");
  await expect(card.locator("b")).toHaveText("This screen crashed");
  await expect(card.getByTestId("editor-frame-status-detail")).toHaveText(/TypeError: items is undefined\s*InvoiceTable\.tsx:42/);
  await expect(frame(page, "s1").getByTestId("editor-frame-status-chip")).toHaveText("Crashed");
  await expect(frame(page, "s1").getByTestId("editor-frame-status-chip")).toHaveClass(/v-chip--err/);
  await expect(frame(page, "s1").getByTestId("editor-frame-status-live")).toHaveText("Dashboard crashed");
  for (const slot of ["fixError", "openFile"]) {
    const b = card.locator(`button[data-slot="${slot}"]`);
    await expect(b).toHaveAttribute("aria-disabled", "true");
    await expect(b).toHaveAttribute("title", "Coming in the new editor");
  }
  // The neighbour is untouched.
  await expect(frame(page, "s2").getByTestId("editor-frame-status")).toHaveCount(0);
  await expect(frame(page, "s2").getByTestId("editor-frame-status-chip")).toHaveCount(0);

  // Live again: the card and chip go, and the live region says it is back.
  await report(page, "s1", { kind: "live" });
  await expect(frame(page, "s1").getByTestId("editor-frame-status")).toHaveCount(0, { timeout: 10_000 });
  await expect(frame(page, "s1").getByTestId("editor-frame-status-live")).toHaveText("Dashboard is back");
});

test("FR-8 Simple: the crashed card has no file path and reads Try to fix it", async ({ page }) => {
  await open(page);
  await page.getByTestId("editor-depth-simple").click();
  await report(page, "s1", CRASH);
  const card = frame(page, "s1").getByTestId("editor-frame-status");
  await expect(card).toBeVisible({ timeout: 10_000 });
  await expect(card.locator("b")).toHaveText("This screen ran into a problem");
  await expect(card).not.toContainText("InvoiceTable");
  await expect(card).not.toContainText("TypeError");
  await expect(card.getByRole("button")).toHaveText(["Try to fix it"]);
  await page.getByTestId("editor-depth-pro").click();
});

test("FR-8: sign-in and snapshot draw their cards; a snapshot fades the frame and shows its age", async ({ page }) => {
  const takenAt = new Date(Date.now() - 2 * 3600_000 - 60_000).toISOString();
  await page.route("**/api/frames/status", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: {
            frames: [
              { frameId: "s1", status: { kind: "sign-in", from: "/dashboard", to: "/login" } },
              { frameId: "s2", status: { kind: "snapshot", reason: "app-stopped", takenAt } },
            ],
            build: { ok: true },
          },
        })
      : route.continue(),
  );
  await open(page);
  const signIn = frame(page, "s1").getByTestId("editor-frame-status");
  await expect(signIn).toHaveAttribute("data-status", "sign-in", { timeout: 10_000 });
  await expect(signIn).toContainText("This page needs a sign-in");
  await expect(signIn).toContainText("Sign in once here; inspa keeps the session for this project only.");
  await expect(signIn.getByRole("button", { name: "Sign in in this frame" })).toHaveAttribute("aria-disabled", "true");

  const snap = frame(page, "s2");
  await expect(snap.getByTestId("editor-frame-status")).toHaveAttribute("data-status", "snapshot");
  await expect(snap.getByTestId("editor-frame-status-chip")).toHaveText("Snapshot · 2 h");
  await expect(snap.getByTestId("editor-frame-body")).toHaveClass(/v-frame--snap/);
  await expect.poll(() => snap.getByTestId("editor-frame-body").evaluate((el) => getComputedStyle(el).opacity)).toBe("0.6");
  // The app stopped: no live iframe in that frame.
  await expect(snap.locator("iframe")).toHaveCount(0);
});

test("FR-8: a broken build dims every frame under exactly one banner, and clears", async ({ page }) => {
  let broken = true;
  await page.route("**/api/frames/status", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: { frames: [], build: broken ? { ok: false, message: "Unexpected token", source: { file: "src/App.tsx", line: 3 } } : { ok: true } },
        })
      : route.continue(),
  );
  await open(page);
  await expect(page.getByTestId("editor-build-banner")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("editor-build-banner")).toContainText("The build is broken. Frames are dimmed until it compiles again.");
  await expect(page.getByTestId("editor-build-banner")).toContainText("App.tsx:3");
  for (const id of ["s1", "s2"]) {
    await expect(frame(page, id).getByTestId("editor-frame-body")).toHaveClass(/v-frame--dim/);
    await expect
      .poll(() =>
        frame(page, id)
          .getByTestId("editor-frame-body")
          .evaluate((el) => getComputedStyle(el).opacity),
      )
      .toBe("0.4");
    // Frames don't repeat it.
    await expect(frame(page, id).getByTestId("editor-frame-status")).toHaveCount(0);
  }
  broken = false;
  await expect(page.getByTestId("editor-build-banner")).toHaveCount(0, { timeout: 10_000 });
  await expect(frame(page, "s1").getByTestId("editor-frame-body")).not.toHaveClass(/v-frame--dim/);
});
