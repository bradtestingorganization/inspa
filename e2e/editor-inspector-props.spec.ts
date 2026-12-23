// Playwright project `editor-inspector-props` (derived from this file, see e2e/projects.mjs): the new editor's IN-5
// Props (#547, master doc › E09 Inspector) on examples/ledgerly:
//   1. StatusPill: its one call site writes `status={inv.status}`, so the row reads "set in code"; with no variant prop
//      there is no "+ variant"; Props come before the Design sections.
//   2. Button ("Export"): `variant` is a menu of the type's options; picking one writes the call site's attribute in
//      InvoicesPage.tsx, and the row shows it. Its children are a Slots row reading "1 item"; "+ variant" opens its form.
//   3. Several things selected show no Props (IN-15).
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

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
  app = makeDemoCopy(".e2e-editor-inspector-props-");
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

const inspector = (page: Page) => page.getByTestId("editor-inspector");

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  const frame = page.locator(`[data-frame="s1"] iframe.ed-app`);
  await expect(frame).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator(`[data-frame="s1"] iframe.ed-app`).locator(".pill").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await page.keyboard.press("e");
}

/** The on-screen centre of the first element matching `sel` in frame `id`. */
async function centreOf(page: Page, id: string, sel: string) {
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
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k };
}

/** Hovers then clicks the first `sel` of frame `id`, once the overlay names it `name`. */
async function pick(page: Page, id: string, sel: string, name: string, shift = false) {
  const p = await centreOf(page, id, sel);
  await page.mouse.move(p.x, p.y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", name);
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.up();
  if (shift) await page.keyboard.up("Shift");
}

const props = (page: Page) => page.getByTestId("editor-props");
const row = (page: Page, name: string) => props(page).locator(`[data-prop="${name}"]`);
const pageSource = () => readFileSync(join(designDir(app), "src/billing/InvoicesPage.tsx"), "utf8");

test("IN-5: a prop computed in code is read-only and says so; no + variant without a variant prop", async ({ page }) => {
  await open(page);
  await pick(page, "s1", ".pill", "StatusPill");
  await page.locator("[data-testid=editor-design-more]:not([open]) > summary").click();
  await expect(row(page, "status")).toBeVisible({ timeout: 15_000 });
  await expect(row(page, "status")).toHaveAttribute("aria-readonly", "true");
  await expect(row(page, "status")).toContainText("inv.status");
  await expect(row(page, "status")).toContainText("set in code");
  // + variant (#455) is offered only for a variant prop the call site can pick (a menu of the type's values): StatusPill's
  // one prop is code, so it has none (Button's, below, does).
  await expect(row(page, "status")).toHaveAttribute("data-kind", "code");
  await expect(page.getByTestId("editor-props-variant")).toHaveCount(0);
});

test("IN-5: an enum is a menu; picking an option writes the call site's attribute", async ({ page }) => {
  await open(page);
  await pick(page, "s1", ".btn--secondary", "Button");
  await page.locator("[data-testid=editor-design-more]:not([open]) > summary").click();
  const variant = row(page, "variant");
  await expect(variant).toHaveAttribute("data-kind", "select", { timeout: 15_000 });
  const menu = variant.getByRole("combobox", { name: "variant" });
  await expect(menu).toHaveValue("secondary");
  expect(await menu.locator("option").allTextContents()).toEqual(["primary (default)", "primary", "secondary"]);
  // Children moved out of Props into the Slots section (IN-5 Slots): Button's one child, editable in place.
  const children = page.getByTestId("editor-design-slots").locator(`[data-testid="editor-slot"][data-slot="children"]`);
  await expect(children).toContainText("1 item");
  await expect(row(page, "children")).toHaveCount(0);
  // + variant opens the new-value form for the variant prop (sending it is an agent run; not done here).
  const addVariant = page.getByTestId("editor-props-variant");
  await expect(addVariant).toBeEnabled();
  await addVariant.click();
  await expect(addVariant).toHaveAttribute("aria-expanded", "true");
  await expect(props(page).getByTestId("editor-variant-form")).toBeVisible();
  await addVariant.click();
  await expect(props(page).getByTestId("editor-variant-form")).toHaveCount(0);
  expect(pageSource()).toContain('<Button variant="secondary">Export</Button>');

  const wrote = page.waitForResponse((r) => r.url().includes("/api/prop-edit"));
  await menu.selectOption("primary");
  const res = await wrote;
  expect(JSON.parse(res.request().postData() ?? "{}")).toMatchObject({
    src: expect.stringContaining("src/billing/InvoicesPage.tsx"),
    name: "variant",
    value: { kind: "string", value: "primary" },
    expect: "secondary",
  });
  expect(res.ok()).toBe(true);
  await expect.poll(pageSource).toContain('<Button variant="primary">Export</Button>');
  await expect(menu).toHaveValue("primary");
});

test("IN-15: several things selected show no Props", async ({ page }) => {
  await open(page);
  await pick(page, "s1", ".pill", "StatusPill");
  await page.locator("[data-testid=editor-design-more]:not([open]) > summary").click();
  await expect(props(page)).toBeVisible({ timeout: 15_000 });
  await pick(page, "s1", ".btn", "Button", true);
  await expect(inspector(page)).toContainText("2 elements");
  await expect(props(page)).toHaveCount(0);
});

test("polish: Props in light and dark", async ({ page }) => {
  const out = process.env.INSPA_POLISH_DIR;
  test.skip(!out, "set INSPA_POLISH_DIR to save the screenshots");
  for (const theme of ["light", "dark"]) {
    await page.addInitScript((t) => localStorage.setItem("inspa:chrome-theme", t), theme);
    // Each from a fresh load: once the inspector is open it covers the right of the frame, where the pills are.
    await open(page);
    await pick(page, "s1", ".pill", "StatusPill");
    await page.locator("[data-testid=editor-design-more]:not([open]) > summary").click();
    await expect(row(page, "status")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("editor-design-layout")).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(300);
    await inspector(page).screenshot({ path: `${out}/inspector-props-pill-${theme}.png` });
    await open(page);
    await pick(page, "s1", ".btn", "Button");
    await expect(row(page, "variant")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("editor-design-layout")).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(300);
    await inspector(page).screenshot({ path: `${out}/inspector-props-button-${theme}.png` });
    await page.screenshot({ path: `${out}/editor-props-button-${theme}.png` });
  }
});
