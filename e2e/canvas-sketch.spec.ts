// E2E for drawing on the empty canvas (Ink v8, H3) and groups with kinds (B2): P → a stroke on empty canvas makes a
// sketch in Scratch (saved in .inspa/workspace.json, never the repo) → 2 → a box inside it → ⌘Z / Ctrl+Z takes it back
// → Esc → reload keeps the sketch → Insert → Group by kind makes the route areas sections.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { git, killTree, makeDemoCopy, menuClick, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

/** Two screens far apart, so the canvas between them is empty. */
const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/customers", viewport: "desktop", x: 4000, y: 3000, w: 1280, h: 800 },
  ],
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-canvas-sketch-");
  seedWorkspace(tmp, WORKSPACE);
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

type Saved = { sections?: Array<{ name: string; kind?: string; screens: string[] }>; scratch?: Array<{ kind: string; marks?: Array<{ kind: string }> }> };

test("the Pen draws a sketch on empty canvas; Group by kind makes route areas", async ({ page }) => {
  test.setTimeout(180_000);
  const saved = () => JSON.parse(readFileSync(join(tmp, ".inspa", "workspace.json"), "utf8")) as Saved;
  const marks = () => saved().scratch?.find((s) => s.kind === "sketch")?.marks?.map((m) => m.kind);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("canvas-screen")).toHaveCount(2);
  // The arrival flight settles.
  await page.waitForTimeout(1200);
  const space = (await page.getByTestId("canvas-space").boundingBox())!;
  // Bottom left of the view: between the two screens, nothing is there.
  const at = { x: space.x + space.width * 0.15, y: space.y + space.height * 0.7 };

  await test.step("P, then a drag on empty canvas: a sketch in Scratch around it", async () => {
    await page.keyboard.press("p");
    await expect(page.getByTestId("canvas-sketch")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("sketch-bar")).toBeVisible();
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(at.x + i * 10, at.y + (i % 2) * 8);
    await page.mouse.up();
    await expect(page.getByTestId("canvas-sketch-frame")).toHaveCount(1);
    await expect(page.getByTestId("canvas-sketch-frame")).toHaveAttribute("data-marks", "1");
    await expect.poll(marks, { timeout: 10_000 }).toEqual(["pen"]);
    expect(git(tmp, "status", "--porcelain")).toBe("");
  });

  await test.step("2, then a box inside it; Ctrl/⌘+Z takes it back; Esc leaves the Pen", async () => {
    await page.keyboard.press("2");
    const box = { x: at.x + 20, y: at.y + 30 };
    await page.mouse.move(box.x, box.y);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + 30);
    await page.mouse.move(box.x + 120, box.y + 60);
    await page.mouse.up();
    await expect.poll(marks, { timeout: 10_000 }).toEqual(["pen", "box"]);
    await expect(page.getByTestId("canvas-sketch-frame")).toHaveCount(1);
    await expect(page.getByTestId("sketch-to-draft")).toBeEnabled();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
    await expect.poll(marks, { timeout: 10_000 }).toEqual(["pen"]);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("sketch-bar")).toHaveCount(0);
  });

  await test.step("reload: the sketch is still there", async () => {
    await page.reload();
    await expect(page.getByTestId("canvas-sketch-frame")).toHaveAttribute("data-marks", "1", { timeout: 30_000 });
    // The outline lists the sketch under Scratch (the "Not in repo" badge is on the canvas group header now).
    await expect(page.getByTestId("canvas-outline").getByTestId("outline-scratch")).toContainText("Scratch");
  });

  await test.step("groups with kinds: no automatic groups, then Group by kind makes the route areas sections", async () => {
    await expect(page.getByTestId("canvas-section")).toHaveCount(0);
    await menuClick(page.getByTestId("canvas-group-by-kind"), "canvas-insert");
    await expect
      // In the app's route order (the demo lists /customers first).
      .poll(() => saved().sections?.map((s) => [s.name, s.kind, s.screens]).sort(), { timeout: 10_000 })
      .toEqual([
        ["Customers", "pages", ["s2"]],
        ["Home", "pages", ["s1"]],
        // The sketch is a Scratch item, so it gets the Scratch section.
        ["Scratch", "scratch", []],
      ]);
    await expect(page.getByTestId("canvas-section")).toHaveCount(3);
    await expect(page.getByTestId("canvas-section").first()).toContainText("1 screen");
    expect(git(tmp, "status", "--porcelain")).toBe("");
  });
});
