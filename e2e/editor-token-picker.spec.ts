// Playwright project `editor-token-picker` (derived from this file, see e2e/projects.mjs): the new editor's IN-14 token
// picker (#312, master doc › E09 Inspector) on examples/ledgerly. Picking the token a field already uses ("the current
// one checked", highlighted when the picker opens) only closes the picker: nothing is written to the source and no
// agent run starts (#312 known bug: it used to spawn a run).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-token-picker-");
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

if (process.env.INSPA_POLISH_DIR) test.use({ video: "on" });

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  const frame = page.locator(`[data-frame="s1"] iframe.ed-app`);
  await expect(frame).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator(`[data-frame="s1"] iframe.ed-app`).locator(".invoice-table .pill").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

/** Hovers the first `sel` of frame `id` until the overlay names it `name` (its boxes may still be the loading
 * screen's), then clicks it. */
async function select(page: Page, id: string, sel: string, name: string) {
  await expect(async () => {
    const f = await page.locator(`[data-frame="${id}"] iframe.ed-app`).evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await page
      .frameLocator(`[data-frame="${id}"] iframe.ed-app`)
      .locator(sel)
      .first()
      .evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.left + 12, y: b.top + b.height / 2 };
      });
    await page.mouse.move(5, 5);
    await page.mouse.move(f.x + r.x * f.k, f.y + r.y * f.k);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", name, { timeout: 1000 });
  }).toPass({ timeout: 20_000 });
  await page.mouse.down();
  await page.mouse.up();
}

test("IN-14: picking the current token closes the picker, writes nothing and starts no run", async ({ page }) => {
  await open(page);
  // StatusPill's fill is a token (var(--color-*-bg) in StatusPill.css). Before the fix, picking it again wrote the
  // instance's edit, which goes to the agent as a run.
  const css = join(app, "src/components/StatusPill.css");
  const before = readFileSync(css, "utf8");
  await select(page, "s1", ".invoice-table .pill", "StatusPill");
  // V3-07 Sections: Colour folds by default (Applies to, Props and the last edited section start open); open it.
  const colour = page.getByTestId("editor-design-colour-head");
  await expect(colour).toBeVisible({ timeout: 15_000 });
  if ((await colour.getAttribute("aria-expanded")) !== "true") await colour.click();
  const fill = page.getByTestId("editor-field-fill");
  await expect(fill).toBeVisible({ timeout: 15_000 });
  await expect(fill).toHaveAttribute("data-state", "token");
  const token = await fill.locator("input").inputValue();
  expect(token).toMatch(/color-.*bg/);

  // ⌥-click the field: the picker opens with the current token checked and highlighted.
  await fill.locator("input").click({ modifiers: ["Alt"] });
  const picker = page.getByTestId("editor-tokpick");
  await expect(picker).toBeVisible();
  const current = picker.locator('[role="option"][aria-selected="true"]');
  await expect(current).toHaveCount(1);
  await expect(current.locator(".n")).toContainText(token.replace(/^--/, ""));
  await expect(current).toHaveAttribute("data-highlighted", "");

  // ↵ on open applies the highlighted row: the token the field already has.
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  // Give a write or a run time to show up, then check neither did.
  await page.waitForTimeout(1500);
  // V3-09: no run started: the run stack has no line and nothing landed.
  await expect(page.getByTestId("runs-stack").getByTestId("run-card")).toHaveCount(0);
  await expect(page.getByTestId("runs-stack")).toHaveAttribute("data-landed", "0");
  expect(readFileSync(css, "utf8")).toBe(before);
  await expect(fill).toHaveAttribute("data-state", "token");
  await expect(fill.locator("input")).toHaveValue(token);

  // A click on the checked row does the same.
  await fill.locator("input").click({ modifiers: ["Alt"] });
  await expect(picker).toBeVisible();
  await picker.locator('[role="option"][aria-selected="true"]').click();
  await expect(picker).toBeHidden();
  await page.waitForTimeout(1500);
  // V3-09: no run started: the run stack has no line and nothing landed.
  await expect(page.getByTestId("runs-stack").getByTestId("run-card")).toHaveCount(0);
  await expect(page.getByTestId("runs-stack")).toHaveAttribute("data-landed", "0");
  expect(readFileSync(css, "utf8")).toBe(before);
});
