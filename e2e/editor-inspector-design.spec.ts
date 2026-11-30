// Playwright project `editor-inspector` (derived from this file, see e2e/projects.mjs): the new editor's inspector
// (#545, master doc › E09 Inspector IN-1, IN-2, IN-3, IN-11, IN-15) on examples/ledgerly, behind `?editor=2`, with
// two live frames of /invoices (1280 and 1024 wide, so StatusPill is on two screens) and one of /customers:
//   1. IN-1: a click on an element opens the inspector on the right at 296 px; Esc closes it; so does a click on the
//      empty canvas.
//   2. IN-2, IN-3, IN-11: a component instance shows ◇ and its name, the scope chip (the frame's breakpoint · light),
//      the source path:line, and Used on with its screens; a thumbnail flies to its frame and selects it.
//   3. IN-15: ⇧-click a second element and the header reads "2 elements"; a press on a frame's header shows the
//      Frame context with its name and route.
//   4. The pin keeps it open with "Select anything in your app"; Simple drops the path, the scope chip and Code.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/customers", label: "Customers", viewport: "desktop", x: 0, y: 900, w: 1280, h: 500 },
    { id: "s3", route: "/invoices", label: "Invoices, laptop", viewport: "desktop", x: 1400, y: 0, w: 1024, h: 800 },
  ],
  sections: [],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-inspector-");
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

// Polish evidence (INSPA_POLISH_DIR): a video of every test, the token picker's among them.
if (process.env.INSPA_POLISH_DIR) test.use({ video: "on" });

const inspector = (page: Page) => page.getByTestId("editor-inspector");

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  for (const id of ["s1", "s3"]) {
    const frame = page.locator(`[data-frame="${id}"] iframe.ed-app`);
    await expect(frame).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
    await expect(page.frameLocator(`[data-frame="${id}"] iframe.ed-app`).locator(".pill").first()).toBeVisible({ timeout: 60_000 });
  }
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(inspector(page)).toBeHidden();
}

/** The on-screen rect of the `n`th `.pill` in frame `id`. */
async function pillRect(page: Page, id: string, n: number) {
  const f = await page.locator(`[data-frame="${id}"] iframe.ed-app`).evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await page
    .frameLocator(`[data-frame="${id}"] iframe.ed-app`)
    .locator(".pill")
    .nth(n)
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k, width: r.width * f.k, height: r.height * f.k };
}

/** The on-screen centre of the `n`th `.pill` in frame `id`. */
async function pillAt(page: Page, id: string, n: number) {
  const r = await pillRect(page, id, n);
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

/** Hovers then clicks the `n`th pill of frame `id` (the overlay hit-tests on the pointer's moves). */
async function clickPill(page: Page, id: string, n: number, shift = false) {
  const p = await pillAt(page, id, n);
  await page.mouse.move(p.x, p.y);
  await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", "StatusPill");
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.up();
  if (shift) await page.keyboard.up("Shift");
}

const pill = () => readFileSync(join(app, "src/components/StatusPill.css"), "utf8");

test("IN-7, IN-13: Spacing reads the source's tokens; ↑ steps and previews on the frame; Esc reverts; ↵ writes the file", async ({ page }) => {
  await open(page);
  await clickPill(page, "s1", 0);
  const x = page.getByTestId("editor-field-pad-x");
  await expect(page.getByTestId("editor-design-spacing")).toBeVisible();
  await expect(page.getByTestId("editor-design-layout")).toBeVisible();
  await expect(page.getByTestId("editor-design-colour")).toBeVisible();
  const input = x.getByRole("textbox", { name: "Padding X" });
  await expect(input).toHaveValue("--space-3", { timeout: 15_000 });
  await expect(page.getByTestId("editor-field-pad-y").getByRole("textbox")).toHaveValue("--space-1");
  const frame = page.frameLocator(`[data-frame="s1"] iframe.ed-app`).locator(".pill").first();
  const padLeft = () => frame.evaluate((el) => getComputedStyle(el).paddingLeft);
  expect(await padLeft()).toBe("12px");

  // Esc mid-edit: the frame previews the step, then goes back, and nothing is written.
  const before = pill();
  await input.focus();
  await page.keyboard.press("ArrowUp");
  await expect(input).toHaveValue("--space-4");
  await expect.poll(padLeft).toBe("16px");
  await page.keyboard.press("Escape");
  await expect(input).toHaveValue("--space-3");
  await expect.poll(padLeft).toBe("12px");
  expect(pill()).toBe(before);

  // ↑ then ↵: the edit goes to the direct write as the token. StatusPill's className is a template
  // (`pill pill--${status}`), so the server can't find its rule for certain and refuses ("no-class": the agent's job,
  // not wired in the new editor yet, #547): the field springs back with a note, the frame drops the preview, and the
  // file is untouched.
  await page.keyboard.press("ArrowUp");
  await expect.poll(padLeft).toBe("16px");
  const wrote = page.waitForResponse((r) => r.url().includes("/api/style-edit"));
  await page.keyboard.press("Enter");
  const res = await wrote;
  expect(JSON.parse(res.request().postData() ?? "{}")).toMatchObject({
    src: expect.stringContaining("src/components/StatusPill.tsx"),
    changes: [{ prop: "padding", value: "var(--space-1) var(--space-4)", token: "--space-4", from: "4px 12px" }],
    route: "/invoices",
  });
  expect(((await res.json()) as { reason?: string }).reason).toBe("no-class");
  await expect(page.getByTestId("editor-field-pad-x-note")).toContainText("back as it was");
  await expect(input).toHaveValue("--space-3");
  await expect.poll(padLeft).toBe("12px");
  expect(pill()).toBe(before);
});

test("IN-9: Colour shows the fill and text as tokens with a swatch", async ({ page }) => {
  await open(page);
  await clickPill(page, "s1", 0);
  const fill = page.getByTestId("editor-field-fill").getByRole("textbox", { name: "Fill" });
  await expect(fill).toHaveValue(/^--color-/, { timeout: 15_000 });
  await expect(page.getByTestId("editor-design-colour").locator(".v-sw")).toHaveCount(2);
});

test("IN-9: an off-token value warns with the nearest token, and Match writes it", async ({ page }) => {
  // The page title's className is plain, so a direct write lands in PageHeader.css. A raw 23px is off the type scale;
  // its nearest token is --font-size-xl (24px), the size the source had, so Match puts the file back as it was.
  await open(page);
  const title = page.frameLocator(`[data-frame="s1"] iframe.ed-app`).locator(".page-header__title");
  const f = await page.locator(`[data-frame="s1"] iframe.ed-app`).evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const b = await title.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + Math.min(20, r.width / 2), y: r.top + r.height / 2 };
  });
  await page.keyboard.down("Control");
  await page.mouse.move(f.x + b.x * f.k, f.y + b.y * f.k);
  await expect(page.getByTestId("editor-hover")).toBeVisible();
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Control");
  await expect(page.getByTestId("editor-inspector-src")).toHaveText(/^src\/layout\/PageHeader\.tsx:14 /);

  const field = page.getByTestId("editor-field-size");
  const size = field.getByRole("textbox", { name: "Font size" });
  await expect(size).toHaveValue("--font-size-xl", { timeout: 15_000 });
  const match = page.getByTestId("editor-field-size-match");
  await expect(match).toBeHidden();
  const css = () => readFileSync(join(app, "src/layout/PageHeader.css"), "utf8");
  const original = css();

  // A raw value: written as typed, and the field reads it back off-token, in amber, with the nearest token.
  await size.fill("23px");
  const raw = page.waitForResponse((r) => r.url().includes("/api/style-edit"));
  await size.press("Enter");
  expect(JSON.parse((await raw).request().postData() ?? "{}")).toMatchObject({ changes: [{ prop: "font-size", value: "23px" }] });
  await expect.poll(css).toContain("font-size: 23px;");
  await size.blur();
  await expect(field).toHaveAttribute("data-state", "off-token", { timeout: 15_000 });
  await expect(field).toHaveClass(/v-f--warn/);
  await expect(size).toHaveValue("23px");
  await expect(match).toContainText("Nearest token --font-size-xl");
  if (process.env.INSPA_POLISH_DIR) {
    await page.waitForTimeout(300);
    await inspector(page).screenshot({ path: `${process.env.INSPA_POLISH_DIR}/inspector-off-token-match-light.png` });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(300);
    await inspector(page).screenshot({ path: `${process.env.INSPA_POLISH_DIR}/inspector-off-token-match-dark.png` });
    await page.emulateMedia({ colorScheme: "light" });
  }

  // Match: the token goes to the frame and the file, and the warning goes away.
  const tok = page.waitForResponse((r) => r.url().includes("/api/style-edit"));
  await match.getByRole("button", { name: "Match --font-size-xl" }).click();
  const res = await tok;
  expect(JSON.parse(res.request().postData() ?? "{}")).toMatchObject({
    changes: [{ prop: "font-size", value: "var(--font-size-xl)", token: "--font-size-xl" }],
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  await expect(size).toHaveValue("--font-size-xl", { timeout: 15_000 });
  await expect(field).toHaveAttribute("data-state", "token");
  await expect(match).toBeHidden();
  await expect.poll(css).toBe(original);
});

test("IN-8, IN-10: Type shows the size, line height, weight and case; Border, radius, effects is folded until used", async ({ page }) => {
  await open(page);
  await clickPill(page, "s1", 0);
  await expect(page.getByTestId("editor-design-type")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("editor-field-size").getByRole("textbox", { name: "Font size" })).not.toHaveValue("");
  await expect(page.getByTestId("editor-field-weight").getByRole("textbox", { name: "Weight" })).not.toHaveValue("");
  // StatusPill is rounded (a pill), so its Border section opens by itself with the radius.
  const border = page.getByTestId("editor-design-border");
  await expect(border.getByTestId("editor-design-border-toggle")).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId("editor-field-radius").getByRole("textbox", { name: "Radius" })).toBeVisible();
  await border.getByTestId("editor-design-border-toggle").click();
  await expect(page.getByTestId("editor-field-radius")).toBeHidden();
});

test("IN-13, IN-14: the token is a pill; a click on it opens the picker, Esc closes it and the field keeps its focus", async ({ page }) => {
  await open(page);
  await clickPill(page, "s1", 0);
  const fill = page.getByTestId("editor-field-fill").getByRole("textbox", { name: "Fill" });
  await expect(fill).toHaveValue(/^--color-/, { timeout: 15_000 });
  const value = await fill.inputValue();
  await fill.click();
  const picker = page.getByTestId("editor-tokpick");
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("combobox", { name: "Search tokens" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(fill).toBeFocused();
  await expect(fill).toHaveValue(value);
  // Once the field has focus, a click edits the text in place.
  await fill.click();
  await expect(picker).toBeHidden();
});

test("IN-14: ⌥-click Fill opens the token picker; 'dang' lists the danger tokens with uses; ↓ previews; ↵ writes the token", async ({ page }) => {
  await open(page);
  await clickPill(page, "s1", 0);
  const fill = page.getByTestId("editor-field-fill");
  await expect(fill.getByRole("textbox", { name: "Fill" })).toHaveValue(/^--color-/, { timeout: 15_000 });
  await fill.click({ modifiers: ["Alt"] });
  const picker = page.getByTestId("editor-tokpick");
  await expect(picker).toBeVisible();
  // It sits beside the field, left of the inspector.
  const pickBox = (await picker.boundingBox())!;
  const panel = (await inspector(page).boundingBox())!;
  expect(pickBox.x + pickBox.width).toBeLessThanOrEqual(panel.x);
  const search = picker.getByRole("combobox", { name: "Search tokens" });
  await expect(search).toBeFocused();
  await search.fill("dang");
  const rows = picker.getByTestId("editor-tokpick-token");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator(".n")).toHaveText("--color-danger");
  await expect(rows.nth(1).locator(".n")).toHaveText("--color-danger-bg");
  await expect(rows.nth(0).locator(".r")).toContainText(/\d+ uses?/);
  await expect(picker.getByTestId("editor-tokpick-propose")).toHaveAttribute("aria-disabled", "true");

  // ↓ previews the highlighted token on the frame in the same frame; ↵ writes it.
  const frame = page.frameLocator(`[data-frame="s1"] iframe.ed-app`).locator(".pill").first();
  const bg = () => frame.evaluate((el) => getComputedStyle(el).backgroundColor);
  const before = await bg();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await expect.poll(bg).toBe("rgb(180, 35, 24)");
  const wrote = page.waitForResponse((r) => r.url().includes("/api/style-edit"));
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  const res = await wrote;
  expect(JSON.parse(res.request().postData() ?? "{}")).toMatchObject({
    src: expect.stringContaining("src/components/StatusPill.tsx"),
    changes: [{ prop: "background-color", value: "var(--color-danger)", token: "--color-danger" }],
  });
  // StatusPill's className is a template, so the direct write is refused (#547 part 1): the frame goes back with a note.
  expect(((await res.json()) as { reason?: string }).reason).toBe("no-class");
  await expect(page.getByTestId("editor-field-fill-note")).toContainText("back as it was");
  await expect.poll(bg).toBe(before);
  await expect(fill.getByRole("textbox", { name: "Fill" })).toBeFocused();

  // Esc closes the picker and puts the frame back.
  await fill.click({ modifiers: ["Alt"] });
  await expect(picker).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect.poll(bg).toBe(before);
  await expect(inspector(page)).toBeVisible();
});

test("IN-3: in a Tailwind project the scope chip's 'lg only' writes the class under lg:max-xl", async ({ page }) => {
  // Ledgerly is styled with CSS tokens, so its config says so; this test reads it as a Tailwind project (the session's
  // Styling fact) to drive the Tailwind write. The server still refuses the write ("not-tailwind"): what this shows is
  // the request the scope chip makes. core puts such a state on the utility (classes.ts), as `lg:max-xl:px-4`.
  await page.route("**/api/config", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...((await res.json()) as object), styling: "Tailwind v4" } });
  });
  await open(page);
  await clickPill(page, "s3", 0);
  const chip = page.getByTestId("editor-inspector-scope");
  // 1024 px wide is lg (Tailwind's default screens: ledgerly declares no breakpoints); the default is lg and up.
  await expect(chip).toHaveText("lg · light");
  await chip.click();
  await page.getByTestId("editor-scope-size-only").click();
  await expect(chip).toHaveText("lg only · light");
  const input = page.getByTestId("editor-field-pad-x").getByRole("textbox", { name: "Padding X" });
  await expect(input).toHaveValue("--space-3", { timeout: 15_000 });
  await input.focus();
  await page.keyboard.press("ArrowUp");
  const wrote = page.waitForRequest((r) => r.url().includes("/api/tailwind-edit"));
  await page.keyboard.press("Enter");
  const body = JSON.parse((await wrote).postData() ?? "{}") as { items: Array<{ src: string; changes: unknown[] }> };
  expect(body.items).toHaveLength(1);
  expect(body.items[0]!.src).toContain("src/components/StatusPill.tsx");
  expect(body.items[0]!.changes).toEqual([{ prop: "padding", value: "var(--space-1) var(--space-4)", token: "--space-4", state: "lg:max-xl" }]);
  // Refused, so the field springs back.
  await expect(page.getByTestId("editor-field-pad-x-note")).toContainText("back as it was");
  await expect(input).toHaveValue("--space-3");
});

test("IN-3: in a CSS project the scope chip's 'xl only' writes the rule into a media query", async ({ page }) => {
  // Ledgerly declares no width breakpoints, so the chip defaults to All sizes (an edit writes the element's own rule)
  // and names Tailwind's default screens: a 1280 px frame is xl, and 'xl only' is 1280 to 1535 px. The page title's
  // className is plain (`page-header__title`), so the direct write lands in PageHeader.css (#703).
  await open(page);
  const title = page.frameLocator(`[data-frame="s1"] iframe.ed-app`).locator(".page-header__title");
  const f = await page.locator(`[data-frame="s1"] iframe.ed-app`).evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const b = await title.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + Math.min(20, r.width / 2), y: r.top + r.height / 2 };
  });
  // ⌘ (Ctrl) reaches the deepest element: the title, not PageHeader's root.
  await page.keyboard.down("Control");
  await page.mouse.move(f.x + b.x * f.k, f.y + b.y * f.k);
  await expect(page.getByTestId("editor-hover")).toBeVisible();
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Control");
  await expect(page.getByTestId("editor-inspector-src")).toHaveText(/^src\/layout\/PageHeader\.tsx:14 /);
  const chip = page.getByTestId("editor-inspector-scope");
  await expect(chip).toHaveText("all sizes · light");
  await chip.click();
  await page.getByTestId("editor-scope-size-only").click();
  await expect(chip).toHaveText("xl only · light");

  const size = page.getByTestId("editor-field-size").getByRole("textbox", { name: "Font size" });
  await expect(size).toHaveValue("--font-size-xl", { timeout: 15_000 });
  const css = () => readFileSync(join(app, "src/layout/PageHeader.css"), "utf8");
  const before = css();
  await size.focus();
  // xl is the top of the type scale, so ↓ steps to lg.
  await page.keyboard.press("ArrowDown");
  const next = "--font-size-lg";
  await expect(size).toHaveValue(next);
  const wrote = page.waitForResponse((r) => r.url().includes("/api/style-edit"));
  await page.keyboard.press("Enter");
  const res = await wrote;
  const body = JSON.parse(res.request().postData() ?? "{}") as { media?: string; themes?: string[]; changes: Array<{ prop: string; value: string }> };
  expect(body.media).toBe("(min-width: 1280px) and (max-width: 1535px)");
  expect(body.themes).toBeUndefined();
  expect(body.changes).toMatchObject([{ prop: "font-size", value: `var(${next})` }]);
  expect(res.ok(), await res.text()).toBeTruthy();
  // The base rule keeps its size; the new size sits in the media query, after it.
  await expect.poll(css).not.toBe(before);
  const after = css();
  expect(after).toContain(".page-header__title {\n  margin: 0;\n  font-size: var(--font-size-xl);");
  expect(after).toMatch(
    new RegExp(`@media \\(min-width: 1280px\\) and \\(max-width: 1535px\\) \\{\\s*\\.page-header__title \\{\\s*font-size: var\\(${next}\\);`),
  );
});

test("IN-7: '4 sides' shows padding's four sides; a side steps and previews on the frame, and Esc reverts", async ({ page }) => {
  await open(page);
  await clickPill(page, "s1", 0);
  await expect(page.getByTestId("editor-field-pad-x").getByRole("textbox")).toHaveValue("--space-3", { timeout: 15_000 });
  const sides = page.getByTestId("editor-design-sides");
  // StatusPill's padding is even (Y space-1, X space-3), so it opens on X and Y.
  await expect(sides).toHaveAttribute("aria-pressed", "false");
  await sides.click();
  await expect(sides).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("editor-field-pad-x")).toBeHidden();
  const want = { t: "--space-1", r: "--space-3", b: "--space-1", l: "--space-3" };
  for (const [k, v] of Object.entries(want)) await expect(page.getByTestId(`editor-field-pad-${k}`).getByRole("textbox")).toHaveValue(v);
  if (process.env.INSPA_POLISH_DIR) {
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.waitForTimeout(300);
      await inspector(page).screenshot({ path: `${process.env.INSPA_POLISH_DIR}/inspector-four-sides-${theme}.png` });
    }
    await page.emulateMedia({ colorScheme: "light" });
  }
  const bottom = page.getByTestId("editor-field-pad-b").getByRole("textbox", { name: "Padding bottom" });
  const frame = page.frameLocator(`[data-frame="s1"] iframe.ed-app`).locator(".pill").first();
  const pad = () => frame.evaluate((el) => getComputedStyle(el).padding);
  const before = pill();
  await bottom.focus();
  await page.keyboard.press("ArrowUp");
  await expect(bottom).toHaveValue("--space-2");
  // Only the bottom moves: the other three sides keep their values.
  await expect.poll(pad).toBe("4px 12px 8px");
  await page.keyboard.press("Escape");
  await expect(bottom).toHaveValue("--space-1");
  await expect.poll(pad).toBe("4px 12px");
  expect(pill()).toBe(before);
  await sides.click();
  await expect(page.getByTestId("editor-field-pad-x")).toBeVisible();
});

test("IN-7: margin is folded until used; a side writes the margin into the file", async ({ page }) => {
  // The page title's className is plain and its rule says `margin: 0`, so the fold starts closed and a write lands.
  await open(page);
  const title = page.frameLocator(`[data-frame="s1"] iframe.ed-app`).locator(".page-header__title");
  const f = await page.locator(`[data-frame="s1"] iframe.ed-app`).evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const b = await title.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + Math.min(20, r.width / 2), y: r.top + r.height / 2 };
  });
  await page.keyboard.down("Control");
  await page.mouse.move(f.x + b.x * f.k, f.y + b.y * f.k);
  await expect(page.getByTestId("editor-hover")).toBeVisible();
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Control");
  await expect(page.getByTestId("editor-inspector-src")).toHaveText(/^src\/layout\/PageHeader\.tsx:14 /);

  const toggle = page.getByTestId("editor-design-margin-toggle");
  await expect(toggle).toHaveAttribute("aria-expanded", "false", { timeout: 15_000 });
  await expect(page.getByTestId("editor-field-mar-b")).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const bottom = page.getByTestId("editor-field-mar-b").getByRole("textbox", { name: "Margin bottom" });
  await expect(bottom).toHaveValue("0px");
  const css = () => readFileSync(join(app, "src/layout/PageHeader.css"), "utf8");
  const mb = () => title.evaluate((el) => getComputedStyle(el).marginBottom);

  await bottom.focus();
  await page.keyboard.press("ArrowUp");
  await expect(bottom).toHaveValue("--space-1");
  await expect.poll(mb).toBe("4px");
  const wrote = page.waitForResponse((r) => r.url().includes("/api/style-edit"));
  await page.keyboard.press("Enter");
  const res = await wrote;
  expect(JSON.parse(res.request().postData() ?? "{}")).toMatchObject({
    changes: [{ prop: "margin", value: "0px 0px var(--space-1) 0px", token: "--space-1", from: "0px" }],
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  await expect.poll(css).toMatch(/\.page-header__title \{\s*margin: 0px 0px var\(--space-1\) 0px;/);
  await expect(bottom).toHaveValue("--space-1", { timeout: 15_000 });
  // A set margin keeps its fold open.
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  if (process.env.INSPA_POLISH_DIR) {
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.waitForTimeout(300);
      await inspector(page).screenshot({ path: `${process.env.INSPA_POLISH_DIR}/inspector-margin-${theme}.png` });
    }
    await page.emulateMedia({ colorScheme: "light" });
  }
});

test("polish: the Design tab in light and dark", async ({ page }) => {
  const out = process.env.INSPA_POLISH_DIR;
  test.skip(!out, "set INSPA_POLISH_DIR to save the screenshots");
  for (const theme of ["light", "dark"]) {
    await page.addInitScript((t) => localStorage.setItem("inspa:chrome-theme", t), theme);
    await open(page);
    await clickPill(page, "s1", 0);
    await expect(page.getByTestId("editor-field-pad-x").getByRole("textbox")).toHaveValue("--space-3", { timeout: 15_000 });
    await page.getByTestId("editor-field-pad-x").getByRole("textbox").focus();
    await page.waitForTimeout(300);
    await inspector(page).screenshot({ path: `${out}/inspector-design-${theme}.png` });
    await page.screenshot({ path: `${out}/editor-design-${theme}.png` });
    // A click on the Fill token pill opens the picker (IN-13, IN-14).
    await page.getByTestId("editor-field-fill").getByRole("textbox", { name: "Fill" }).click();
    await expect(page.getByTestId("editor-tokpick")).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${out}/editor-tokpick-${theme}.png` });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    await inspector(page).screenshot({ path: `${out}/inspector-fill-focused-${theme}.png` });
  }
});
