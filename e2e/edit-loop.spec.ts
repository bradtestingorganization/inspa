// Playwright project `edit-loop` (derived from this file, see e2e/projects.mjs): the spec starts `inspa` itself (fake agent) on a temp copy of the demo
//
// E2E for Milestone 1 criteria 1–3 (#112): `inspa` attaches to the demo's dev server,
// hover shows the outline + label, click selects, a prompt runs the fake agent, and the
// iframe hot-reloads with the edit — no full page reload.
//
// Runs against a throwaway copy of examples/invoices, never the checked-in demo. The copy
// lives at examples/.e2e-edit-loop-<random>/ (gitignored) so node_modules resolution keeps
// working; the demo's predev finds the plugin by walking up to node_modules (#150).
import { spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectInApp, killTree, makeDemoCopy, menuClick, openChangeDetails, openPanel, openSystemComponent, removeDir, startInspa } from "./helpers";

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  // The temp dir is gitignored in this repo, so git can't see the agent's changes there:
  // makeDemoCopy makes it its own repo with a baseline commit, so the edit reports its changed files (#113).
  tmp = makeDemoCopy(".e2e-edit-loop-");
  const started = await startInspa(tmp, {}, { screenshots: true });
  inspa = started.child;
  // The editor directly; the canvas home view (#327) has its own spec.
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("hover, select, prompt → fake agent edits InvoiceTable and the app hot-reloads", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(tmp, "src", "billing", "InvoiceTable.tsx");
  const before = readFileSync(file, "utf8");
  // The table uses border-collapse, so cells cover it: target the "Customer" header cell,
  // an element InvoiceTable renders. Its line comes from the real source, so the test follows edits to the file.
  const thLine = before.split(/\r?\n/).findIndex((l) => l.includes('<th scope="col">Customer</th>')) + 1;
  expect(thLine).toBeGreaterThan(0);
  const where = `src/billing/InvoiceTable.tsx:${thLine}`;

  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const table = app.getByRole("table");
  await expectInApp(page, () => expect(table).toBeVisible({ timeout: 30_000 }));
  const target = table.getByRole("columnheader", { name: "Customer" });
  await expect(target).toBeVisible();
  await expect(page.getByRole("button", { name: "Select", exact: true })).toHaveAttribute("aria-pressed", "true");

  // Hover: dashed outline + `<InvoiceTable> src/billing/InvoiceTable.tsx:<line>` label.
  const hoverBox = app.locator('[data-inspa-overlay="hover"]');
  // The overlay layer holds [hoverBox, selectBox, hoverLabel, selectLabel]: the first label is the hover one.
  const hoverLabel = app.locator('[data-inspa-overlay="label"]').first();
  await expect(async () => {
    await target.hover();
    await expect(hoverLabel).toHaveText(`<InvoiceTable> ${where}`, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(hoverBox).toBeVisible();
  // The canvas kit's hover (#63): 1 px dashed in the inspa --sel, from the kit's sheet in the overlay layer.
  expect(
    await hoverBox.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { style: cs.borderTopStyle, width: cs.borderTopWidth, color: cs.borderTopColor };
    }),
  ).toEqual({ style: "dashed", width: "1px", color: "rgb(47, 91, 255)" });

  // Mark the iframe's window: a full reload would wipe it, hot reload keeps it.
  await app.locator("html").evaluate(() => ((window as unknown as { __e2eNoReload: boolean }).__e2eNoReload = true));

  // Click selects; the chip shows the same component + location.
  await target.click();
  // In the app: the kit's selection (#63), four handles and the component's name on a --sel chip.
  await expect(app.locator('[data-inspa-overlay="select"]').first().locator(":scope > i")).toHaveCount(4);
  const selChip = app.locator('[data-inspa-overlay="selchip"]');
  await expect(selChip).toHaveText("InvoiceTable");
  await expect(selChip).toHaveCSS("background-color", "rgb(47, 91, 255)");
  await expect(selChip).toHaveCSS("height", "20px");
  // …and it can be read: the editor's element bar, placed above the selection, keeps clear of it (QA of #77).
  const bar = page.getByTestId("element-bar");
  await expect(bar).toBeVisible();
  let chipBox = await selChip.boundingBox();
  let barBox = await bar.boundingBox();
  await expect(async () => {
    // Read until both have stopped moving, then compare.
    const [c, b] = [await selChip.boundingBox(), await bar.boundingBox()];
    const same = JSON.stringify([c, b]) === JSON.stringify([chipBox, barBox]);
    [chipBox, barBox] = [c, b];
    expect(same && c && b).toBeTruthy();
  }).toPass({ timeout: 5_000 });
  const [c, b] = [chipBox!, barBox!];
  const overlaps = c.x < b.x + b.width && b.x < c.x + c.width && c.y < b.y + b.height && b.y < c.y + c.height;
  expect(overlaps, `selection chip ${JSON.stringify(c)} is under the element bar ${JSON.stringify(b)}`).toBe(false);
  const chip = page.getByTestId("selection-chip");
  await expect(chip).toContainText(`<InvoiceTable> ${where}`);

  // Prompt → fake agent → progress → done.
  await page.getByLabel("Describe the change").fill("make the table stand out");
  // Record every progress line the status bar shows while the edit runs.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __e2eProgress: string[] }).__e2eProgress = seen;
    const el = document.querySelector('[role="status"]')!;
    new MutationObserver(() => {
      if (el.getAttribute("data-state") === "pending" && el.textContent) seen.push(el.textContent);
    }).observe(el, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  const status = page.getByRole("status");
  await expect(status).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  await expect(status).not.toBeEmpty();
  // #113: the result lists the changed file, relative to the repo.
  await expect(page.getByTestId("edit-result")).toContainText("src/billing/InvoiceTable.tsx");
  // #127/#213: the changed file's diff is one click away, in the diff viewer (Ink v8: in the change's Details).
  await openChangeDetails(page, 1);
  await page.getByTestId("view-changes").click();
  await expect(page.getByLabel("Diff of src/billing/InvoiceTable.tsx")).toContainText('data-inspa-edit="a"');
  await page.getByRole("button", { name: "Close changes" }).click();

  // The agent's streamed progress events (started / context / agent-output / files-changed) reached the UI.
  const progress = await page.evaluate(() => (window as unknown as { __e2eProgress: string[] }).__e2eProgress);
  expect(progress.length, "progress lines shown while editing").toBeGreaterThan(0);
  expect(progress.some((t) => /Starting your agent|Context:|FakeAgent|Changed /.test(t)), progress.join(" | ")).toBe(true);

  // The fake agent's documented edit landed in the real (temp) file…
  const after = readFileSync(file, "utf8");
  expect(after).not.toBe(before);
  expect(after).toContain('data-inspa-edit="a"');

  // …and in the live DOM via HMR, without a full page reload.
  await expect(target).toHaveAttribute("data-inspa-edit", "a", { timeout: 45_000 });
  const bg = await target.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).not.toMatch(/^(rgba\(0, 0, 0, 0\)|transparent)$/);
  expect(
    await app.locator("html").evaluate(() => (window as unknown as { __e2eNoReload?: boolean }).__e2eNoReload),
  ).toBe(true);

  // #128: the selection survives the hot reload: the outline is still on the edited cell and the chip is still set.
  const selectBox = app.locator('[data-inspa-overlay="select"]');
  await expect(selectBox).toBeVisible();
  await expect(async () => {
    const box = await selectBox.boundingBox();
    const cell = await target.boundingBox();
    expect(box && cell).toBeTruthy();
    expect(Math.abs(box!.x - cell!.x)).toBeLessThan(2);
    expect(Math.abs(box!.y - cell!.y)).toBeLessThan(2);
  }).toPass({ timeout: 5_000 });
  await expect(chip).toContainText("<InvoiceTable> src/billing/InvoiceTable.tsx:");
  await expect(page.getByLabel("Describe the change")).toBeEnabled();
});

test("shared <Button>: the UI offers this instance vs the component, and 'this instance' edits the call site (#118)", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const pageFile = join(tmp, "src", "billing", "InvoicesPage.tsx");
  const buttonFile = join(tmp, "src", "components", "Button.tsx");
  const pageBefore = readFileSync(pageFile, "utf8");
  const buttonBefore = readFileSync(buttonFile, "utf8");
  const useLine = pageBefore.split(/\r?\n/).findIndex((l) => l.includes("<Button>New invoice</Button>")) + 1;
  expect(useLine).toBeGreaterThan(0);

  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const target = app.getByRole("button", { name: "New invoice" }).first();
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
  await expect(async () => {
    await target.click();
    await expect(page.getByTestId("scope-choice")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  const instance = page.getByRole("radio", { name: `This instance (InvoicesPage.tsx:${useLine})` });
  await expect(instance).toBeChecked();
  await expect(page.getByRole("radio", { name: /<Button> component/ })).not.toBeChecked();
  await expect(page.getByTestId("scope-choice")).toContainText("shared component, affects 4 uses");
  await expect(page.getByTestId("selection-chip")).toContainText(`<Button> src/billing/InvoicesPage.tsx:${useLine}`);

  await page.getByLabel("Describe the change").fill("make it green");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByRole("status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  // #117: the guardrail warns about the fake agent's raw inline fallback colour.
  const guard = page.getByTestId("guardrail");
  await expect(guard).toContainText("off-system");
  await expect(guard).toContainText(`src/billing/InvoicesPage.tsx:${useLine}`);
  await expect(guard).toContainText("#fde68a");

  expect(readFileSync(buttonFile, "utf8")).toBe(buttonBefore);
  const pageAfter = readFileSync(pageFile, "utf8");
  expect(pageAfter.split(/\r?\n/)[useLine - 1]).toContain('data-inspa-edit="a"');
});

test("Components tab (#210): the catalog lists <Button> with its props, and a call site selects it in the canvas", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  await expectInApp(page, () => expect(app.getByRole("button", { name: "New invoice" }).first()).toBeVisible({ timeout: 30_000 }));
  await openPanel(page, "components");
  await openSystemComponent(page, "Button");
  const detail = page.getByRole("region", { name: "Component details" });
  await expect(detail.getByTestId("props-table")).toContainText("variant?");
  await expect(detail.getByTestId("props-table")).toContainText("secondary");
  const site = detail.locator(".ip-site").nth(1);
  const where = (await site.locator(".ip-site-where").textContent())!; // e.g. InvoicesPage.tsx:33
  const chip = page.getByTestId("selection-chip");
  await expect(async () => {
    await site.click();
    await expect(chip).toContainText(`<Button> src/billing/${where}`, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await expect(app.locator('[data-inspa-overlay="select"]')).toBeVisible();
});

test("Layers tab (#235): click the InvoiceTable row and the inspector shows it; canvas clicks follow in the tree", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  await expectInApp(page, () => expect(app.getByRole("table")).toBeVisible({ timeout: 30_000 }));
  await openPanel(page, "layers");
  const tree = page.getByRole("tree", { name: "Page layers" });
  const row = tree.getByRole("treeitem", { name: "InvoiceTable", exact: true });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row).toHaveAttribute("data-kind", "component");

  // Hovering the row outlines the table in the canvas.
  await row.hover();
  await expect(app.locator('[data-inspa-overlay="hover"]')).toBeVisible();

  await row.click();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable> src/billing/InvoiceTable.tsx");
  await expect(app.locator('[data-inspa-overlay="select"]')).toBeVisible();
  const crumbs = page.getByTestId("layer-breadcrumbs");
  await expect(crumbs).toContainText("InvoiceTable");
  await openPanel(page, "inspector");
  await expect(page.getByRole("complementary", { name: "Inspector" })).toContainText("InvoiceTable.tsx");

  // A canvas click selects the matching row; a crumb selects an ancestor.
  await openPanel(page, "layers");
  await expect(async () => {
    await app.getByRole("columnheader", { name: "Customer" }).click();
    await expect(tree.getByRole("treeitem", { name: 'th "Customer"' })).toHaveAttribute("aria-selected", "true", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await menuClick(crumbs.getByRole("button", { name: "InvoiceTable" }), "crumb-selection");
  await expect(row).toHaveAttribute("aria-selected", "true");
});

test("workspace viewports (#209): presets resize the app and click-to-select works at each size", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const target = app.getByRole("button", { name: "New invoice" }).first();
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
  const chip = page.getByTestId("selection-chip");
  const sizes: Array<{ preset: string; width?: number; zoomOut?: boolean }> = [
    { preset: "Desktop", width: 1280, zoomOut: true },
    { preset: "Tablet", width: 768 },
    { preset: "Phone", width: 390 },
    { preset: "Fit" },
  ];
  for (const { preset, width, zoomOut } of sizes) {
    await menuClick(page.getByRole("button", { name: preset, exact: true }), "viewport-menu");
    if (zoomOut) {
      await menuClick(page.getByRole("button", { name: "Zoom out" }), "view-menu");
      await expect(page.getByTestId("zoom-value")).toHaveText("75%");
    }
    if (width) await expect.poll(() => app.locator("body").evaluate(() => window.innerWidth)).toBe(width);
    if (await page.getByRole("button", { name: "Clear selection" }).isVisible()) {
      await page.getByRole("button", { name: "Clear selection" }).click();
    }
    await expect(chip).toContainText("Click an element");
    await expect(async () => {
      await target.click();
      await expect(chip).toContainText("<Button> src/billing/InvoicesPage.tsx", { timeout: 1000 });
    }, `select at ${preset}`).toPass({ timeout: 30_000 });
    // The overlay's selection box sits on the element, at this size and zoom.
    const box = (await app.locator('[data-inspa-overlay="select"]').boundingBox())!;
    const el = (await target.boundingBox())!;
    expect(Math.abs(box.x - el.x)).toBeLessThan(4);
    expect(Math.abs(box.width - el.width)).toBeLessThan(6);
    if (zoomOut) await menuClick(page.getByRole("button", { name: "Reset zoom" }), "view-menu");
  }
});

test("breakpoints (#263): three live frames side by side; a click in one selects it everywhere", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto(inspaUrl);
  await expectInApp(page, () =>
    expect(page.frameLocator('iframe[title="Your app"]').getByRole("button", { name: "New invoice" }).first()).toBeVisible({
      timeout: 30_000,
    }),
  );
  await menuClick(page.getByRole("button", { name: "Breakpoints", exact: true }), "viewport-menu");
  const frames = [
    { name: "Phone", width: 390 },
    { name: "Tablet", width: 834 },
    { name: "Desktop", width: 1440 },
  ];
  // Each frame is the live app at its real width (media queries see it), scaled to fit.
  for (const { name, width } of frames) {
    const sel = `iframe[title="Your app at ${name} ${width}px"]`;
    const app = page.frameLocator(sel);
    await expectInApp(page, () => expect(app.getByRole("button", { name: "New invoice" }).first()).toBeVisible({ timeout: 30_000 }), 90_000, sel);
    await expect.poll(() => app.locator("body").evaluate(() => window.innerWidth)).toBe(width);
  }
  const boxes = await Promise.all(frames.map((f) => page.locator(`iframe[title^="Your app at ${f.name}"]`).boundingBox()));
  const canvas = (await page.getByTestId("breakpoints").boundingBox())!;
  expect(boxes[0]!.x + boxes[0]!.width).toBeLessThanOrEqual(boxes[1]!.x);
  expect(boxes[1]!.x + boxes[1]!.width).toBeLessThanOrEqual(boxes[2]!.x);
  expect(boxes[2]!.x + boxes[2]!.width).toBeLessThanOrEqual(canvas.x + canvas.width + 1);

  // Click in the tablet frame: the Inspector shows it, and every frame draws the selection.
  const tablet = page.frameLocator('iframe[title="Your app at Tablet 834px"]');
  const target = tablet.getByRole("button", { name: "New invoice" }).first();
  await expect(async () => {
    await target.click();
    await expect(page.getByTestId("selection-chip")).toContainText("<Button> src/billing/InvoicesPage.tsx", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await openPanel(page, "inspector");
  await expect(page.getByRole("complementary", { name: "Inspector" })).toContainText("InvoicesPage.tsx");
  for (const { name, width } of frames) {
    const app = page.frameLocator(`iframe[title="Your app at ${name} ${width}px"]`);
    await expect(app.locator('[data-inspa-overlay="select"]'), `selection drawn at ${name}`).toBeVisible();
  }

  // Back to one viewport: unchanged.
  await menuClick(page.getByRole("button", { name: "Breakpoints", exact: true }), "viewport-menu");
  await expect(page.locator('iframe[title="Your app"]')).toHaveCount(1);
  await expect(page.locator('iframe[title^="Your app at"]')).toHaveCount(0);
});

test("style inspector (#189): change padding live, Apply, and the source file changes", async ({ page }) => {
  test.setTimeout(150_000);
  const pageFile = join(tmp, "src", "billing", "InvoicesPage.tsx");
  const lineOf = (text: string) => text.split(/\r?\n/).findIndex((l) => l.includes(">New invoice</Button>")) + 1;
  const useLine = lineOf(readFileSync(pageFile, "utf8"));
  expect(useLine).toBeGreaterThan(0);

  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const target = app.getByRole("button", { name: "New invoice" }).first();
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
  await openPanel(page, "inspector");
  const panel = page.getByRole("complementary", { name: "Inspector" });
  await expect(async () => {
    await target.click();
    await expect(panel).toContainText(`InvoicesPage.tsx:${useLine}`, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  // Computed values from the overlay.
  const padding = panel.getByLabel("Padding", { exact: true });
  await expect(padding).toHaveValue(/px/);
  const paddingTop = () => target.evaluate((el) => getComputedStyle(el).paddingTop);
  const before = await paddingTop();
  expect(before).not.toBe("12px");

  // + on a two-value padding (8px 16px) steps both sides up the scale (QA on #216), then Discard.
  await panel.getByRole("button", { name: "Larger padding" }).click();
  await expect(padding).toHaveValue("var(--space-3) var(--space-5)");
  await expect.poll(paddingTop).toBe("12px");
  expect(await target.evaluate((el) => getComputedStyle(el).paddingLeft)).toBe("24px");
  await panel.getByRole("button", { name: "Discard" }).click();
  await expect.poll(paddingTop).toBe(before);

  // Token value → live preview in the app, before any code changes.
  await padding.fill("var(--space-3)");
  await expect.poll(paddingTop).toBe("12px");
  await expect(target).toHaveAttribute("data-inspa-preview", /.+/);
  await expect(page.getByTestId("inspector-pending")).toHaveText("1 change previewing");
  expect(readFileSync(pageFile, "utf8").split(/\r?\n/)[useLine - 1]).not.toContain("var(--space-3)");

  // A raw value is marked off-system with the nearest token.
  await padding.fill("13px");
  await expect(page.getByTestId("off-padding")).toContainText("off-system");
  await page.getByTestId("off-padding").getByRole("button", { name: "use --space-3" }).click();
  await expect(padding).toHaveValue("var(--space-3)");

  // Apply → the fake agent writes it into the real call site; the preview is cleared after the hot reload.
  await panel.getByRole("button", { name: "Apply styles" }).click();
  await expect(page.getByRole("status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  await expect(page.getByTestId("edit-result")).toContainText("src/billing/InvoicesPage.tsx");
  expect(readFileSync(pageFile, "utf8").split(/\r?\n/)[useLine - 1]).toContain('padding: "var(--space-3)"');
  await expect(target).not.toHaveAttribute("data-inspa-preview", { timeout: 10_000 });
  // Now from the code, not the preview. Under parallel load Vite can miss the hot update (#298).
  await expectInApp(page, () => expect.poll(paddingTop, { timeout: 20_000 }).toBe("12px"), 75_000);
});

test("removing the selected element says the selection was lost instead of jumping to a neighbour (#128)", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(tmp, "src", "billing", "InvoiceTable.tsx");
  const before = readFileSync(file, "utf8");
  const dueLine = before.split(/\r?\n/).findIndex((l) => l.includes('<th scope="col">Due</th>')) + 1;
  expect(dueLine).toBeGreaterThan(0);

  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const due = app.getByRole("columnheader", { name: "Due" });
  await expectInApp(page, () => expect(due).toBeVisible({ timeout: 30_000 }));
  const chip = page.getByTestId("selection-chip");
  await expect(async () => {
    await due.click();
    await expect(chip).toContainText(`<InvoiceTable> src/billing/InvoiceTable.tsx:${dueLine}`, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  try {
    // Delete the 'Due' header line: 'Status' now sits on that same line (QA repro on PR #130).
    writeFileSync(file, before.replace(/^.*<th scope="col">Due<\/th>\r?\n/m, ""));
    await expectInApp(page, () => expect(app.getByRole("columnheader", { name: "Due" })).toHaveCount(0, { timeout: 20_000 }), 75_000);
    await expect(chip).toHaveText("Selection changed after the edit, click to reselect", { timeout: 10_000 });
    await expect(app.locator('[data-inspa-overlay="select"]')).toBeHidden();
    await expect(page.getByLabel("Describe the change")).toBeDisabled();
  } finally {
    writeFileSync(file, before);
  }
});

test("board view (#10): readable A · branch chips, live tiles, Pick shows the handoff result in view", async ({
  page,
}) => {
  // Two retried iframe waits (the app, then Variant B's preview) can each take most of their budget under load (#359).
  test.setTimeout(240_000);
  // /api/variants and /api/handoff are mocked here (the real flow is covered by the API tests and #150):
  // this checks the built UI — the board's real CSS, tiles and handoff result.
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  // Wait for the real dev-server URL: right after load the label still says "connecting…", and
  // mocked tiles pointed at that would never render (#159: ~1 in 4 runs).
  const appUrlLabel = page.getByTestId("app-url");
  await expect(appUrlLabel).toHaveText(/^https?:\/\//, { timeout: 30_000 });
  const appUrl = (await appUrlLabel.textContent())!;
  let created: { n?: number; slug?: string; selection?: { src?: string } } = {};
  // Hold the mocked agent until the running tile's chip has been checked (#359): with a fixed delay
  // the "pending-a" tile could be swapped for the finished tile between the text and colour checks.
  let releaseVariants!: () => void;
  const variantsGate = new Promise<void>((r) => (releaseVariants = r));
  await page.route("**/api/variants", async (route) => {
    created = route.request().postDataJSON();
    const variants = ["a", "b"].map((l) => ({
      id: `${created.slug}-${l}`,
      letter: l,
      branch: `inspa/${created.slug}-${l}`,
      url: appUrl,
    }));
    await variantsGate; // the running tiles stay until the test has looked at them
    await route.fulfill({ json: { variants } });
  });
  await page.route("**/api/handoff", (route) =>
    route.fulfill({
      json: {
        kept: `inspa/${created.slug}-a`,
        handoff: { branch: `inspa/${created.slug}-a`, prUrl: "https://github.test/acme/app/pull/7", screenshots: [] },
      },
    }),
  );

  const target = app.getByRole("columnheader", { name: "Customer" });
  // The iframe's first render is a cold Vite dev-server load (dependency pre-bundling + transforms);
  // on a loaded shared CI machine that took >30s (#239). The app-url wait above means the iframe points
  // at the real dev server. Retry through the #298 helper: its reload never hangs (the old inline
  // `location.reload()` evaluate could wait out the whole budget on a stuck frame, #359) and falls
  // back to re-setting the iframe's src.
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }), 110_000);
  await expect(async () => {
    await target.click();
    await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable>", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await page.getByLabel("Describe the change").fill("Bolder header, 2 options");
  await page.getByRole("button", { name: "Create 2" }).click();

  // Running tiles: the chip text is there and readable (QA on #151: it was near-white on white).
  const pendingChip = page.getByTestId("pending-a").locator(".ip-tile-chip");
  await expect(pendingChip).toHaveText("A · inspa/bolder-header-a");
  // The element chip is ink text on the neutral control fill (Ink #1324, now the inspa tokens of #47): blue is for
  // selection only. Compare with the tokens resolved in the page, not literals, so a palette change in tokens.css
  // does not turn this red (#66); a chip that falls back to the prompt bar's near-white `.ip-chip` still fails.
  const colors = (el: Element) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--ink)";
    probe.style.backgroundColor = "var(--fill)";
    el.parentElement!.appendChild(probe);
    const want = getComputedStyle(probe);
    const cs = getComputedStyle(el);
    const out = {
      got: { color: cs.color, background: cs.backgroundColor },
      want: { color: want.color, background: want.backgroundColor },
    };
    probe.remove();
    return out;
  };
  type Colors = { color: string; background: string };
  const expectInkOnFill = ({ got, want }: { got: Colors; want: Colors }) => {
    expect(want.color).not.toBe(want.background);
    expect(got).toEqual(want);
  };
  try {
    expectInkOnFill(await pendingChip.evaluate(colors));
  } finally {
    releaseVariants();
  }

  const tileA = page.getByTestId("variant-bolder-header-a");
  await expect(tileA).toBeVisible();
  expect(created).toMatchObject({
    n: 2,
    slug: "bolder-header",
    selection: { src: expect.stringContaining("InvoiceTable.tsx") },
  });
  const chip = tileA.locator(".ip-tile-chip");
  await expect(chip).toHaveText("A · inspa/bolder-header-a");
  expectInkOnFill(await chip.evaluate(colors));
  await expectInApp(
    page,
    () => expect(page.frameLocator('iframe[title="Variant B preview"]').getByRole("table")).toBeVisible({ timeout: 30_000 }),
    90_000,
    'iframe[title="Variant B preview"]',
  );

  // Each preview renders at a 1280px desktop viewport scaled into its tile (#154), so the app shows its
  // desktop layout and the "New invoice" button sits inside the visible (scaled) preview, not off-screen.
  const previewB = page.frameLocator('iframe[title="Variant B preview"]');
  expect(await previewB.locator("body").evaluate(() => window.innerWidth)).toBe(1280);
  const viewportB = page.getByTestId("variant-bolder-header-b").locator(".ip-tile-viewport");
  const tileBox = (await viewportB.boundingBox())!;
  const frameBox = (await page.locator('iframe[title="Variant B preview"]').boundingBox())!;
  expect(Math.abs(frameBox.width - tileBox.width)).toBeLessThan(2); // scaled to exactly the tile's width
  const newInvoice = previewB.getByRole("button", { name: "New invoice" }).first();
  await expect(newInvoice).toBeVisible();
  const btn = (await newInvoice.boundingBox())!; // page coordinates, after the scale transform
  expect(btn.x).toBeGreaterThanOrEqual(tileBox.x - 1);
  expect(btn.x + btn.width).toBeLessThanOrEqual(tileBox.x + tileBox.width + 1);
  expect(btn.y + btn.height).toBeLessThanOrEqual(tileBox.y + tileBox.height + 1);

  await tileA.getByLabel("Notes for A").fill("A reads best");
  await tileA.getByRole("button", { name: "Pick and hand off" }).click();
  const link = page.getByTestId("pr-url");
  await expect(link).toHaveAttribute("href", "https://github.test/acme/app/pull/7");
  await expect(link).toBeInViewport();
});

test("“2 options” opens the board with a live preview per variant; Pick and hand off hands off the winner (#10, #150, #335)", async ({
  page,
}) => {
  test.setTimeout(180_000);
  // Real /api/variants: two worktrees of the temp repo under <app>/.inspa/worktrees/, the fake agent in each,
  // and a real dev server per worktree (the demo's predev must work from that depth, #150).
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  const target = app.getByRole("columnheader", { name: "Customer" });
  await expectInApp(page, () => expect(target).toBeVisible({ timeout: 30_000 }));
  await expect(async () => {
    await target.click();
    await expect(page.getByTestId("selection-chip")).toContainText("<InvoiceTable>", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  await page.getByLabel("Describe the change").fill("Bolder header, give me 2 options");
  await expect(page.getByTestId("options-x3")).toHaveAttribute("data-value", "2");
  await page.getByRole("button", { name: "Create 2" }).click();
  // Running tiles show the branch chips while the agents and dev servers start.
  await expect(page.getByTestId("pending-a")).toContainText("A · inspa/bolder-header-a");

  const board = page.getByTestId("board-view");
  const tileA = board.getByTestId("variant-bolder-header-a");
  const tileB = board.getByTestId("variant-bolder-header-b");
  await expect(tileA).toBeVisible({ timeout: 120_000 });
  await expect(tileB).toBeVisible();
  // Each tile is that variant's own dev server, showing the fake agent's edit.
  for (const letter of ["A", "B"]) {
    const sel = `iframe[title="Variant ${letter} preview"]`;
    const frame = page.frameLocator(sel);
    await expectInApp(
      page,
      () =>
        expect(frame.getByRole("columnheader", { name: "Customer" })).toHaveAttribute("data-inspa-edit", letter.toLowerCase(), {
          timeout: 30_000,
        }),
      90_000,
      sel,
    );
  }

  await board.getByLabel("Notes for A").fill("A reads best");
  // "Pick and hand off" (#335) is the one-option PR path; plain Pick applies to the session (full-loop e2e).
  await board.getByTestId("handoff-bolder-header-a").click();
  // No remote and no gh in the temp repo: the handoff keeps the branch and shows the manual steps.
  // The board's status only, not the uncommitted/plan notes (also role=status, #294).
  const status = board.locator('.ip-board-status[role="status"]');
  await expect(status).toHaveAttribute("data-state", "done", { timeout: 120_000 });
  await expect(status).toContainText("inspa/bolder-header-a");

  // The winner's branch is kept with the agent's commit; the unpicked worktrees and branch are gone.
  const git = (...args: string[]) => spawnSync("git", args, { cwd: tmp, encoding: "utf8" }).stdout.trim();
  expect(git("branch", "--list", "inspa/*")).toBe("inspa/bolder-header-a");
  expect(git("worktree", "list").split("\n")).toHaveLength(1);
});

// Last in this file: it edits Button.tsx, which earlier tests read.
test("component view (#211): Components → Button shows its real variants on the canvas; select one, prompt, Button.tsx changes", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const buttonFile = join(tmp, "src", "components", "Button.tsx");
  const before = readFileSync(buttonFile, "utf8");
  await page.goto(inspaUrl);
  const app = page.frameLocator('iframe[title="Your app"]');
  await expectInApp(page, () => expect(app.getByRole("button", { name: "New invoice" }).first()).toBeVisible({ timeout: 30_000 }));

  await openPanel(page, "components");
  await openSystemComponent(page, "Button");
  await expect(page.getByTestId("component-view-bar")).toContainText("<Button>");
  await expect(page.locator('iframe[title="Your app"]')).toHaveAttribute("src", /\/__inspa\/component\?name=Button&/);

  // One labelled cell per distinct real use (plus the defaults).
  const cells = app.getByTestId("harness-cell");
  await expect(cells.first()).toBeVisible({ timeout: 30_000 });
  expect(await cells.count()).toBeGreaterThanOrEqual(2);
  await expect(cells.first().locator(".ip-harness-label")).toHaveText(/^defaults/);
  const secondary = app.getByRole("region", { name: /variant="secondary"/ }).first();
  await expect(secondary.locator(".ip-harness-label")).toContainText('variant="secondary"');
  const target = secondary.getByRole("button");
  await expect(target).toHaveClass(/btn--secondary/);

  // Select it in the canvas: the chip points at Button's own source.
  const chip = page.getByTestId("selection-chip");
  await expect(async () => {
    await target.click();
    await expect(chip).toContainText("<Button> src/components/Button.tsx", { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  // Prompt → the fake agent edits Button.tsx, and the cell hot-reloads.
  await page.getByLabel("Describe the change").fill("make the button stand out");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  const status = page.getByRole("status");
  await expect(status).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  await expect(page.getByTestId("edit-result")).toContainText("src/components/Button.tsx");
  const after = readFileSync(buttonFile, "utf8");
  expect(after).not.toBe(before);
  expect(after).toContain("data-inspa-edit=");
  await expect(target).toHaveAttribute("data-inspa-edit", /[a-c]/, { timeout: 20_000 });

  // Back to the app.
  await page.getByTestId("component-view-bar").getByRole("button", { name: "Back to app" }).click();
  await expectInApp(page, () => expect(app.getByRole("button", { name: "New invoice" }).first()).toBeVisible({ timeout: 30_000 }), 90_000);
});
