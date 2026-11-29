// E2E for Scratch on the canvas (Ink v8, ui-revamp §12.11), with the fake agent: + Note → type → reload keeps it
// (.inspa/workspace.json, never the repo) → + Draft → name it → two blocks → Build → the fake agent writes the page and
// it lands on the canvas as a screen; the draft is gone.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-scratch-");
  seedWorkspace(tmp);
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("a note stays on the canvas; a draft with blocks builds into a real screen", async ({ page }) => {
  test.setTimeout(180_000);
  const saved = () => JSON.parse(readFileSync(join(tmp, ".inspa", "workspace.json"), "utf8")) as { scratch?: Array<{ kind: string; text?: string }> };
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const screens = page.getByTestId("canvas-screen");
  await expect(screens).toHaveCount(1);

  await test.step("+ Note: a sticky, saved with the layout and back after a reload", async () => {
    await page.getByTestId("scratch-add-note").click();
    const note = page.getByTestId("scratch-note");
    await expect(note).toHaveCount(1);
    await note.getByLabel("Note for the team").fill("Finance wants the total first");
    await page.getByTestId("canvas-home").click({ position: { x: 5, y: 300 } });
    await expect.poll(() => saved().scratch?.find((s) => s.kind === "note")?.text).toBe("Finance wants the total first");
    expect(git(tmp, "status", "--porcelain")).toBe("");
    await page.reload();
    await expect(page.getByTestId("scratch-note").getByLabel("Note for the team")).toHaveValue("Finance wants the total first", { timeout: 30_000 });
  });

  await test.step("+ Image: a reference picture, stored in .inspa (never the repo), beside the screens", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAEklEQVR4nGP4z8DwnwEXGBgIAAh2AfoR7kzfAAAAAElFTkSuQmCC", "base64");
    await page.getByTestId("scratch-image-input").setInputFiles({ name: "mood.png", mimeType: "image/png", buffer: png });
    const img = page.getByTestId("scratch-image");
    await expect(img).toHaveCount(1);
    await expect(img.locator("img")).toHaveJSProperty("naturalWidth", 8);
    await expect.poll(() => saved().scratch?.filter((s) => s.kind === "image").length).toBe(1);
    expect(git(tmp, "status", "--porcelain")).toBe("");
    await img.getByRole("button", { name: "Delete the image" }).click();
    await expect(img).toHaveCount(0);
  });

  await test.step("+ Draft → name and blocks → Build: the agent writes the page, a screen lands, the draft goes", async () => {
    await page.getByTestId("scratch-add-draft").click();
    const draft = page.getByTestId("scratch-draft");
    await expect(draft).toHaveCount(1);
    // #292: the new sheet is the kit's .k-new (DS-Canvas "Pending: generating and new"): white, a 1.5 px dashed
    // --line-strong placement line inset 20 px on its ::after, and no Ink-era ::before line under it.
    const sheet = draft.getByTestId("scratch-sheet");
    await expect(sheet).toHaveClass("k-new");
    const look = await sheet.evaluate((el) => {
      const after = getComputedStyle(el, "::after");
      const probe = document.createElement("i");
      probe.style.color = "var(--line-strong)";
      el.append(probe);
      const lineStrong = getComputedStyle(probe).color;
      probe.remove();
      return {
        bg: getComputedStyle(el).backgroundColor,
        radius: getComputedStyle(el).borderTopLeftRadius,
        line: `${after.borderTopStyle} ${after.borderTopWidth} ${after.borderTopColor === lineStrong ? "--line-strong" : after.borderTopColor}`,
        inset: after.top,
        before: getComputedStyle(el, "::before").content,
      };
    });
    // Chromium snaps a 1.5 px border's computed width to whole device pixels (1px at DPR 1, 1.5px at DPR 2).
    expect(look).toEqual({
      bg: "rgb(255, 255, 255)",
      radius: "4px",
      line: expect.stringMatching(/^dashed 1(\.5)?px --line-strong$/),
      inset: "20px",
      before: "none",
    });
    await draft.getByLabel("Draft name").fill("Team settings");
    await draft.getByLabel("Draft name").blur();
    await draft.getByRole("button", { name: "Block" }).click();
    await draft.getByLabel("Block", { exact: true }).fill("Profile form");
    await draft.getByLabel("Block", { exact: true }).blur();
    await draft.getByRole("button", { name: "Block" }).click();
    await draft.getByLabel("Block", { exact: true }).nth(1).fill("Save button");
    await draft.getByLabel("Block", { exact: true }).nth(1).blur();
    await expect(draft.getByTestId("scratch-block")).toHaveCount(2);
    await draft.getByTestId("scratch-build").click();
    await expect(page.getByTestId("scratch-draft")).toHaveCount(0);
    await expect(page.locator('[data-testid="canvas-screen"][data-route^="/__inspa/proto/"]')).toHaveCount(1, { timeout: 90_000 });
    await expect(screens).toHaveCount(2);
  });
});
