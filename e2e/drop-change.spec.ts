// Playwright project `drop-change` (derived from this file, see e2e/projects.mjs): Dropping a change puts the screen back (#1363): a multi-element prompt edit and a Tidy up → Drop / Undo / Redo / Jump to step → the app frame's DOM and computed styles follow, with no reload; starts `inspa` itself
//
// E2E for #1363, with the fake agent, on a demo copy with three sibling paragraphs that carry their own
// margins (what Tidy up is for):
// - shift-select two Buttons → one prompt edits both → Drop that change from its actions menu → the frame
//   shows them exactly as before the edit (markup and computed styles), in the same document (no reload);
// - shift-select the three siblings → Tidy up (a gap on the parent, `margin` on each sibling) → Drop → the
//   siblings have their own margins again. This is the founder's report: the files went back, but React's
//   in-place style patch cleared `margin-top` with the `margin` shorthand and the frame kept an even layout;
// - the same for Undo, Redo and Jump to step.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type FrameLocator, type Locator, type Page } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, menuClick, openPanel, readText, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";
const REL = join("src", "billing", "InvoicesPage.tsx");

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-drop-change-");
  // Three siblings in a block parent, two with their own top margin: uneven spacing for Tidy up.
  const file = join(app, REL);
  const src = readFileSync(file, "utf8");
  const withList = src.replace(
    "      <Card>",
    `      <section className="tidy-list">
        <p>Alpha</p>
        <p style={{ marginTop: 12 }}>Beta</p>
        <p style={{ marginTop: 20 }}>Gamma</p>
      </section>
      <Card>`,
  );
  expect(withList).not.toBe(src);
  writeFileSync(file, withList);
  git(app, "commit", "-qam", "three siblings with their own margins", "--no-gpg-sign");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

/**
 * What the frame shows of the two Buttons, the three siblings and their parents: each element's own
 * markup, the computed styles an edit can move, and its box.
 */
function look(frame: FrameLocator): Promise<string> {
  return frame.locator("body").evaluate((body) => {
    const byText = (tag: string, text: string) => Array.from(body.querySelectorAll(tag)).find((el) => el.textContent?.trim() === text);
    const els: Array<[string, Element | null | undefined]> = [
      ["Export", byText("button", "Export")],
      ["New invoice", byText("button", "New invoice")],
      ["actions", byText("button", "Export")?.parentElement],
      ["Alpha", byText("p", "Alpha")],
      ["Beta", byText("p", "Beta")],
      ["Gamma", byText("p", "Gamma")],
      ["list", byText("p", "Alpha")?.parentElement],
    ];
    return JSON.stringify(
      els.map(([name, el]) => {
        if (!el) return { name, missing: true };
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return {
          name,
          html: (el.cloneNode(false) as Element).outerHTML,
          background: cs.backgroundColor,
          margin: cs.margin,
          padding: cs.padding,
          display: cs.display,
          direction: cs.flexDirection,
          gap: cs.gap,
          box: [r.x, r.y, r.width, r.height].map((v) => Math.round(v)),
        };
      }),
      null,
      1,
    );
  });
}

/** The frame's document is still the one the mark was set in: nothing reloaded it. */
async function expectSameDocument(frame: FrameLocator): Promise<void> {
  expect(await frame.locator("body").evaluate(() => (window as unknown as { __dropChange?: number }).__dropChange)).toBe(1);
}

async function selectAll(page: Page, first: Locator, rest: Locator[]): Promise<void> {
  const chip = page.getByTestId("selection-chip");
  await expect(async () => {
    await first.click();
    await expect(chip).toContainText("InvoicesPage.tsx", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  for (const el of rest) await el.click({ modifiers: ["Shift"] });
  await expect(chip).toContainText(`${rest.length + 1} elements`);
}

test("a multi-element edit and a Tidy up → Drop, Undo, Redo and Jump to step put the frame back, with no reload", async ({ page }) => {
  test.setTimeout(300_000);
  const file = join(app, REL);
  const original = readFileSync(file, "utf8");
  const frame = page.frameLocator(APP_FRAME);
  const exportBtn = frame.getByRole("button", { name: "Export" }).first();
  const newBtn = frame.getByRole("button", { name: "New invoice" }).first();
  const alpha = frame.getByText("Alpha", { exact: true });
  const beta = frame.getByText("Beta", { exact: true });
  const gamma = frame.getByText("Gamma", { exact: true });
  const status = page.getByRole("status").first();
  // The History list reports a move in its note; the change list (Undo this change) in a toast.
  const note = page.getByTestId("history-note");
  const toast = page.getByTestId("change-toast");

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(gamma).toBeVisible({ timeout: 30_000 }));
  await frame.locator("body").evaluate(() => ((window as unknown as { __dropChange?: number }).__dropChange = 1));
  const before = await look(frame);
  expect(before).not.toContain("data-inspa-edit");
  expect(before).toContain("margin-top: 20px");

  const dropStep1 = async () => {
    await openPanel(page, "history");
    await menuClick(page.getByRole("button", { name: "Drop step 1" }), "history-menu-1");
    await expect(note).toContainText("Dropped step 1", { timeout: 30_000 });
    await expect.poll(() => readText(file), { timeout: 30_000 }).toBe(original);
  };

  await test.step("one prompt on two Buttons, then Drop: both are as before the edit", async () => {
    await selectAll(page, exportBtn, [newBtn]);
    await page.getByLabel("Describe the change").fill("make these match");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    await expect(exportBtn).toHaveAttribute("data-inspa-edit", "a", { timeout: 30_000 });
    await expect(newBtn).toHaveAttribute("data-inspa-edit", "a", { timeout: 30_000 });
    expect(await look(frame)).not.toBe(before);
    await dropStep1();
    await expect.poll(() => look(frame), { timeout: 30_000 }).toBe(before);
    await expectSameDocument(frame);
  });

  const tidyUp = async () => {
    await selectAll(page, alpha, [beta, gamma]);
    await openPanel(page, "inspector");
    const tidy = page.getByTestId("tidy-up");
    await expect(tidy.getByTestId("tidy-spacings")).toHaveText("14, 20 px", { timeout: 15_000 });
    await tidy.getByRole("button", { name: "Tidy up" }).click();
    await expect(status).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    // The parent is a flex column with one gap, and the siblings' own margins are gone.
    await expect.poll(() => beta.evaluate((el) => getComputedStyle(el).marginTop), { timeout: 30_000 }).toBe("0px");
    await expect.poll(() => alpha.evaluate((el) => getComputedStyle(el.parentElement!).display), { timeout: 30_000 }).toBe("flex");
  };

  let tidied = "";
  await test.step("Tidy up three siblings, then Drop: they have their own margins again", async () => {
    await tidyUp();
    tidied = await look(frame);
    expect(tidied).not.toBe(before);
    await dropStep1();
    await expect.poll(() => look(frame), { timeout: 30_000 }).toBe(before);
    expect(await gamma.evaluate((el) => getComputedStyle(el).marginTop)).toBe("20px");
    await expectSameDocument(frame);
  });

  await test.step("Undo and Redo: the frame follows both ways", async () => {
    await tidyUp();
    await expect.poll(() => look(frame), { timeout: 30_000 }).toBe(tidied);
    await openPanel(page, "history");
    await page.getByRole("button", { name: "Undo this change" }).click();
    await expect(note.or(toast).first()).toContainText(/Back at the session start|Undid change 1/, { timeout: 30_000 });
    await expect.poll(() => readText(file), { timeout: 30_000 }).toBe(original);
    await expect.poll(() => look(frame), { timeout: 30_000 }).toBe(before);
    await page.locator("body").press("ControlOrMeta+Shift+z");
    await expect(note).toContainText("Redid step 1", { timeout: 30_000 });
    await expect.poll(() => look(frame), { timeout: 30_000 }).toBe(tidied);
    await page.locator("body").press("ControlOrMeta+z");
    await expect(note).toContainText("Undid step 1", { timeout: 30_000 });
    await expect.poll(() => look(frame), { timeout: 30_000 }).toBe(before);
    await expectSameDocument(frame);
  });

  await test.step("Jump to step: forward to the change and back to the session start", async () => {
    await page.getByTestId("history-step-1").locator(".ip-history-jump").click();
    await expect(note).toContainText("Jumped to step 1", { timeout: 30_000 });
    await expect.poll(() => look(frame), { timeout: 30_000 }).toBe(tidied);
    await page.getByTestId("history-step-0").locator(".ip-history-jump").click();
    await expect(note).toContainText("Back at the session start", { timeout: 30_000 });
    await expect.poll(() => readText(file), { timeout: 30_000 }).toBe(original);
    await expect.poll(() => look(frame), { timeout: 30_000 }).toBe(before);
    await expectSameDocument(frame);
  });
});
