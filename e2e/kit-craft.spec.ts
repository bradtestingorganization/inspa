// E2E for the kit's visual craft (#563; master doc › Polish › Feel and speed (POL-Feel) › Visual craft), on the demo
// app with the fake agent: the canvas ground's cursor is grab (grabbing while a press pans it) and crosshair in the
// draw tool (P); a kit field's figures are tabular, so a scrubbed value doesn't change the text's width.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

/** Two screens far apart, so the canvas between them is empty ground. */
const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/customers", viewport: "desktop", x: 4000, y: 3000, w: 1280, h: 800 },
  ],
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-kit-craft-");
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

test("cursors mean something on the canvas ground, and a field's figures are tabular", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("canvas-screen")).toHaveCount(2);
  await page.waitForTimeout(1200);
  const ground = page.getByTestId("canvas-space");
  const cursor = () => ground.evaluate((el) => getComputedStyle(el).cursor);
  const space = (await ground.boundingBox())!;
  const at = { x: space.x + space.width * 0.15, y: space.y + space.height * 0.7 };

  await test.step("grab over the empty ground", async () => {
    await page.mouse.move(at.x, at.y);
    expect(await cursor()).toBe("grab");
  });

  await test.step("grabbing while a press pans it", async () => {
    await page.mouse.down();
    await page.mouse.move(at.x + 30, at.y + 10);
    expect(await cursor()).toBe("grabbing");
    await page.mouse.up();
    expect(await cursor()).toBe("grab");
  });

  await test.step("crosshair in the draw tool (P), grab again after Esc", async () => {
    await page.keyboard.press("p");
    await expect(page.getByTestId("canvas-sketch")).toHaveAttribute("aria-pressed", "true");
    await expect(ground).toHaveAttribute("data-sketching", /.+/);
    expect(await cursor()).toBe("crosshair");
    await page.keyboard.press("Escape");
    await expect(ground).not.toHaveAttribute("data-sketching", /.+/);
    expect(await cursor()).toBe("grab");
  });

  await test.step("a kit field's value has the same width at 111 and 888, and the field stays put at 1 and 888", async () => {
    const m = await page.evaluate(() => {
      const field = document.createElement("div");
      field.className = "ip-kit-field";
      field.style.cssText = "position: fixed; left: 0; top: 0; width: 160px";
      const input = document.createElement("input");
      input.className = "ip-kit-input";
      const probe = document.createElement("span");
      probe.style.cssText = "display: inline-block; white-space: pre";
      field.append(input, probe);
      document.body.append(field);
      const at = (v: string) => {
        input.value = v;
        probe.textContent = v;
        return { field: input.getBoundingClientRect().width, text: probe.getBoundingClientRect().width };
      };
      const one = at("1");
      const ones = at("111");
      const eights = at("888");
      const numeric = getComputedStyle(probe).fontVariantNumeric;
      field.remove();
      return { one, ones, eights, numeric };
    });
    expect(m.numeric).toBe("tabular-nums");
    expect(m.ones.text).toBeCloseTo(m.eights.text, 1);
    expect(m.one.field).toBe(m.eights.field);
  });
});
