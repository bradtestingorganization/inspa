// Playwright project `blank-draft` (derived from this file, see e2e/projects.mjs): blank-canvas drafts (#236, P0-7 editor side): New blank draft on the canvas home, 6 library components dragged from System into it render live through the harness, an item moves and resizes (Undo takes it back), Make code calls the codegen port (the fake) with 6 items; starts `inspa` itself
//
// E2E for blank-canvas drafts (#236), on the invoices example (Ledgerly), with the fake agent:
//   - Insert → + Blank draft puts an empty, named draft frame on the canvas home;
//   - six shared components dragged from the outline's System list into it land where they are dropped, each a live
//     render of the real component through the Library's harness page;
//   - an item moves (drag) and resizes (its corner); Undo takes the resize back;
//   - Make code calls the draft codegen port with the 6 items: here the fake, which writes nothing and says so.
//
// Runs against a throwaway copy of examples/invoices (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, type FrameLocator, type Locator, test } from "@playwright/test";
import { killTree, makeDemoCopy, menuClick, removeDir, seedWorkspace, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-blank-draft-");
  seedWorkspace(tmp, { schemaVersion: 2, screens: [{ id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] });
  const started = await startInspa(tmp);
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

/** The six components and what their live render shows (each with only its Library defaults). */
const SIX: Array<{ name: string; shows: (f: FrameLocator) => Locator }> = [
  { name: "Button", shows: (f) => f.locator("button.btn").first() },
  { name: "Card", shows: (f) => f.locator("section.card").first() },
  { name: "StatusPill", shows: (f) => f.getByText("Paid").first() },
  { name: "StateMessage", shows: (f) => f.getByText("Title").first() },
  { name: "DownloadIcon", shows: (f) => f.locator("svg").first() },
  { name: "HelpIcon", shows: (f) => f.locator("svg").first() },
];

/** Within 2 px: the model keeps whole canvas pixels, so a screen move comes back rounded at this zoom. */
const near = (a: number, b: number) => Math.abs(a - b) <= 2;

test("blank draft: drag 6 library components in, arrange them, Make code with the fake codegen", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-testid="canvas-screen"] iframe')).toBeVisible({ timeout: 30_000 });

  const draft = page.getByTestId("blank-draft");
  const body = draft.getByTestId("blank-draft-body");
  const items = draft.getByTestId("blank-draft-item");

  await test.step("Insert → + Blank draft: an empty, named draft frame", async () => {
    await menuClick(page.getByTestId("canvas-add-blank-draft"), "canvas-insert");
    await expect(draft).toHaveCount(1);
    await expect(draft).toHaveAttribute("data-draft", "blank-draft");
    await expect(draft.getByRole("textbox", { name: "Draft name" })).toHaveValue("blank-draft");
    await expect(draft.getByTestId("blank-draft-meta")).toHaveText("Blank draft · 0 components");
    await expect(draft.getByTestId("blank-draft-make-code")).toBeDisabled();
  });

  await test.step("drag 6 components from System into the draft: 6 live renders where they were dropped", async () => {
    await page.getByTestId("outline-system-tab").click();
    // The camera flies to show the new draft: measure it once it has settled.
    let box = (await body.boundingBox())!;
    await expect(async () => {
      await page.waitForTimeout(200);
      const now = (await body.boundingBox())!;
      const still = now.x === box.x && now.y === box.y && now.width === box.width;
      box = now;
      expect(still).toBe(true);
    }).toPass({ timeout: 15_000 });
    for (const [k, c] of SIX.entries()) {
      // The System list's folders start folded: search brings the row up.
      await page.getByTestId("outline-system").getByRole("searchbox", { name: "Search tokens and components" }).fill(c.name);
      const row = page.getByTestId("outline-system").locator(`[data-component="${c.name}"]`).first();
      await expect(row).toBeVisible({ timeout: 30_000 });
      // A 3 × 2 arrangement: columns at 1/6, 3/6, 5/6 of the width, rows at 1/4 and 3/4 of the height.
      const at = { x: Math.round((box.width * (1 + 2 * (k % 3))) / 6), y: Math.round((box.height * (k < 3 ? 1 : 3)) / 4) };
      // The search re-renders the list under the pointer: a drag that started on a row being replaced never drops,
      // so drag again until this one has landed (never twice: only while the count is short).
      await expect(async () => {
        if ((await items.count()) <= k) await row.dragTo(body, { targetPosition: at, timeout: 5_000 });
        await expect(items).toHaveCount(k + 1, { timeout: 2_000 });
      }).toPass({ timeout: 30_000 });
      const placed = (await items.nth(k).boundingBox())!;
      // Centred on the drop point (to a pixel or two of rounding at this zoom).
      expect(Math.abs(placed.x + placed.width / 2 - (box.x + at.x))).toBeLessThan(3);
      expect(Math.abs(placed.y + placed.height / 2 - (box.y + at.y))).toBeLessThan(3);
    }
    expect(await items.evaluateAll((els) => els.map((e) => e.getAttribute("data-component")))).toEqual(SIX.map((c) => c.name));
    await expect(draft.getByTestId("blank-draft-meta")).toHaveText("Blank draft · 6 components");
    // Each is the real component in the app's own styles, rendered by the harness page.
    for (const [k, c] of SIX.entries()) {
      await expect(c.shows(items.nth(k).frameLocator('[data-testid="blank-draft-render"]'))).toBeVisible({ timeout: 30_000 });
    }
  });

  await test.step("move and resize an item; Undo takes the resize back", async () => {
    const card = items.nth(1);
    const before = (await card.boundingBox())!;
    await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + before.width / 2 + 20, before.y + before.height / 2 + 12, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => near((await card.boundingBox())!.x - before.x, 20)).toBe(true);
    const moved = (await card.boundingBox())!;
    const corner = card.getByTestId("blank-draft-resize");
    const c = (await corner.boundingBox())!;
    await page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
    await page.mouse.down();
    await page.mouse.move(c.x + c.width / 2 + 30, c.y + c.height / 2 + 10, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => near((await card.boundingBox())!.width - moved.width, 30)).toBe(true);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => near((await card.boundingBox())!.width, moved.width)).toBe(true);
    await expect.poll(async () => near((await card.boundingBox())!.x - before.x, 20)).toBe(true);
  });

  await test.step("Make code calls the codegen port with the 6 items (the fake: nothing is written)", async () => {
    await draft.getByTestId("blank-draft-make-code").click();
    await expect(draft.getByTestId("blank-draft-status")).toHaveText(
      "Laid out 6 components for inspa/drafts/blank-draft/BlankDraft.tsx. Not written yet: draft code generation isn't connected.",
    );
    expect(existsSync(`${tmp}/inspa/drafts/blank-draft`)).toBe(false);
  });
});
