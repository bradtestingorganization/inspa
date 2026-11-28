// Revamp guard (#953, milestone #894 rule 5 "keyboard access stays green"): the workspace used with
// the keyboard alone, on a throwaway copy of examples/invoices with the fake agent. After the page
// load nothing is clicked:
//   1. Tab from the top of the page reaches the top bar, the sidebar, the canvas toolbar, the canvas's
//      scroll area and then the canvas (the app iframe), in that order; every control on the way shows a focus ring.
//      Shift+Tab from the canvas goes back to its scroll area (no keyboard trap, #1037).
//   2. ⌘K/Ctrl+K from the canvas opens the palette, Esc closes it and focus is back on the canvas;
//      ⌘K → "find layer" → Enter runs the command (focus lands in Find layer); ⌘K → Esc there
//      returns focus to the field.
//   3. Find layer → "New invoice" → Enter selects it → Tab to the canvas → ↓ nudges its top margin
//      (#305) → Enter writes it → ⌘Z/Ctrl+Z puts the file back.
//   4. The canvas top bar's "+ New screen": Enter opens the omnibar on the session (#1358: it replaced
//      the form), Esc closes it, focus returns. Then `/` opens the omnibar there (#1357), Esc closes
//      it and focus returns. The resting bar (#1358) is a Tab stop after the canvas, before nothing else.
//
// Everything is found by role and accessible name, so the revamp (#901-#906) keeps this green by
// keeping names stable, not class names or DOM shape. If a revamp ticket renames a control on
// purpose, update the expected stops below in the same PR.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type JSHandle, type Page } from "@playwright/test";
import { APP_FRAME, expectInApp, git, killTree, makeDemoCopy, readText, removeDir, reveal, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-ui-keyboard-");
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

interface Stop {
  role: string;
  name: string;
}

/** Role and accessible name of what has focus on the Inspa page (the iframe when focus is in the app). */
async function focused(page: Page): Promise<Stop> {
  const frameTitle = await page.evaluate(() => {
    const el = document.activeElement;
    return el instanceof HTMLIFrameElement ? el.title : null;
  });
  if (frameTitle !== null) return { role: "iframe", name: frameTitle };
  // Playwright's own accessibility engine: `- button "Canvas"`, `- searchbox "Find layer"`, …
  const snap = await page.locator(":focus").ariaSnapshot({ timeout: 2_000 }).catch(() => "");
  // A control with children (the logo image in the home button) snapshots as `- 'button "…"':`.
  const m = /^- '?(\w+)(?: "((?:[^"\\]|\\.)*)")?/.exec(snap.split("\n")[0] ?? "");
  return m ? { role: m[1]!, name: (m[2] ?? "").replace(/\\"/g, '"') } : { role: "none", name: snap };
}

const show = (s: Stop) => `${s.role} "${s.name}"`;

interface Ring {
  outline: string;
  shadow: string;
}

const ringOf = (el: JSHandle) =>
  el.evaluate((e) => {
    const cs = getComputedStyle(e as Element);
    return { outline: cs.outlineStyle === "none" || parseFloat(cs.outlineWidth) === 0 ? "none" : `${cs.outlineStyle} ${cs.outlineWidth}`, shadow: cs.boxShadow };
  });

/**
 * Press Tab until `done` says stop, at most `max` times. Returns every stop, and fails (softly, so
 * one run lists them all) on a control without a visible focus indicator: a computed outline, or a
 * box-shadow that is not `none` and is not just the shadow it has unfocused (a bevel is not a ring).
 * The app iframe is the user's app: its own focus styles are not ours to check.
 */
async function tabUntil(page: Page, done: (s: Stop) => boolean, max: number): Promise<Stop[]> {
  const stops: Stop[] = [];
  let prev: { stop: Stop; el: JSHandle; ring: Ring } | null = null;
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    if (prev) {
      const blurred = await ringOf(prev.el);
      const visible = prev.ring.outline !== "none" || (prev.ring.shadow !== "none" && prev.ring.shadow !== blurred.shadow);
      expect
        .soft(visible, `${show(prev.stop)} has no visible focus indicator (focused ${JSON.stringify(prev.ring)}, unfocused ${JSON.stringify(blurred)})`)
        .toBe(true);
    }
    const stop = await focused(page);
    stops.push(stop);
    if (done(stop)) return stops;
    const el = await page.evaluateHandle(() => document.activeElement);
    prev = { stop, el, ring: await ringOf(el) };
  }
  throw new Error(`Tab never reached the target in ${max} presses; stops: ${stops.map(show).join(" → ")}`);
}

const isCanvas = (s: Stop) => s.role === "iframe" && s.name === "Your app";

test("the workspace by keyboard: focus order, palette, nudge and undo", async ({ page }) => {
  test.setTimeout(150_000);
  const file = join(app, "src", "billing", "InvoicesPage.tsx");
  const original = readFileSync(file, "utf8");
  const line = original.split("\n").findIndex((l) => l.includes("<Button>New invoice</Button>")) + 1;
  expect(line).toBeGreaterThan(0);
  const frame = page.frameLocator(APP_FRAME);
  const button = frame.getByRole("button", { name: "New invoice" }).first();
  const marginTop = () => button.evaluate((el) => getComputedStyle(el).marginTop);
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const findLayer = page.getByRole("searchbox", { name: "Find layer" });
  const iframeFocused = () => page.evaluate(() => (document.activeElement instanceof HTMLIFrameElement ? document.activeElement.title : null));

  await page.goto(new URL("/?view=editor", baseUrl).toString());
  await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
  // The demo redirects / to /invoices: wait for the route the app reports, so the crumb's name is settled.
  await expect(page.getByTestId("current-route")).toHaveText("/invoices", { timeout: 30_000 });

  await test.step("Tab: top bar → sidebar → frame header → canvas, each with a focus ring", async () => {
    const stops = await tabUntil(page, isCanvas, 60);
    const label = stops.map(show).join(" → ");
    // The first stops, exactly: the top bar, then the sidebar (its active tab, its controls, the Layers
    // tree, its resize edge), then the canvas toolbar.
    const expected: Array<[string, string | RegExp]> = [
      ["button", "Inspa home: your projects"], // the logo: back to the projects
      ["button", /^Agent status/], // the live mark opens the agent's status (ui-revamp §10.4)
      ["button", /back to the canvas$/],
      ["button", "Sessions"], // beside the session name: every session with its status (#1378)
      ["button", /^\//], // the page on the canvas, e.g. /invoices
      ["button", /^(Simple|Pro)$/], // the Simple and Pro switch (#31)
      ["button", /^View /], // the view menu: zoom and overlays (ui-revamp §10.1)
      ["button", "Settings"], // the top bar's gear (#524)
      ["button", "Terminal"], // the agent's activity pane, before Share (master doc "Ask the agent", #117)
      ["button", /^Share/], // Share: Inspa Cloud review links (ui-revamp §12.12)
      ["tab", "Layers"],
      ["button", "Hide sidebar"],
      ["searchbox", "Find layer"],
      ["button", /^Layer filters/], // Hidden only is in this menu (Select matching is the card under the tree, #279)
      ["treeitem", /^App\b/],
      ["button", "Watch the tour"],
      ["button", "Show every step"], // Try the loop, at the foot of the left panel (ui-revamp §12.9)
      ["button", "Close the tour"],
      ["separator", "Resize sidebar"],
      ["button", /^Viewport/], // the frame header (ui-revamp §10.2) comes before the floating tools
    ];
    expected.forEach(([role, name], i) => {
      expect(stops[i]?.role, `stop ${i + 1} in ${label}`).toBe(role);
      if (typeof name === "string") expect(stops[i]?.name, `stop ${i + 1} in ${label}`).toBe(name);
      else expect(stops[i]?.name, `stop ${i + 1} in ${label}`).toMatch(name);
    });
    // Then the rest of the canvas toolbar, ending with the zoom controls, the canvas's scroll area
    // (focusable so arrow keys scroll it, #1003), and the canvas last.
    const names = stops.map((s) => s.name);
    // The frame header's menus (viewport, theme, data, check); zoom is in the top bar's view menu. The dock (the tools
    // and the composer, ui-revamp §12.1) floats over the canvas and comes after it in the tab order.
    for (const n of ["Select", "Interact"]) expect(names, label).not.toContain(n);
    await expect(page.getByTestId("dock").getByRole("button", { name: "Select" })).toBeVisible();
    expect(names.some((n) => n.startsWith("Viewport")), label).toBe(true);
    expect(names.some((n) => n.startsWith("Design check")), label).toBe(true);
    expect(show(stops.at(-2)!), label).toBe('region "App canvas"');
    expect(isCanvas(stops.at(-1)!), label).toBe(true);
  });

  await test.step("no keyboard trap (#1037): Shift+Tab from the canvas returns to its scroll area, Tab goes back", async () => {
    await page.keyboard.press("Shift+Tab");
    await expect.poll(iframeFocused).toBeNull();
    expect(show(await focused(page))).toBe('region "App canvas"');
    await page.keyboard.press("Tab");
    await expect.poll(iframeFocused).toBe("Your app");
  });

  await test.step("⌘K from the canvas → palette → Esc → focus back on the canvas", async () => {
    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette).toBeVisible();
    await expect(palette.getByRole("combobox", { name: "Ask, find or run a command" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();
    await expect.poll(iframeFocused).toBe("Your app");
  });

  await test.step("⌘K → type a command → Enter runs it (Find layer) → ⌘K → Esc → focus back in the field", async () => {
    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette).toBeVisible();
    await page.keyboard.type("find layer");
    await expect(palette.getByRole("option", { selected: true })).toContainText("Find layer");
    await page.keyboard.press("Enter");
    await expect(palette).toBeHidden();
    await expect(findLayer).toBeFocused();

    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();
    await expect(findLayer).toBeFocused();
  });

  await test.step("Find layer → New invoice → Enter selects it", async () => {
    await page.keyboard.type("New invoice");
    // The layer tree arrives from the overlay: Enter again until the match is there.
    await expect(async () => {
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("selection-chip")).toContainText(`InvoicesPage.tsx:${line}`, { timeout: 1_000 });
    }).toPass({ timeout: 20_000 });
  });

  await test.step("Tab to the canvas → ↓ nudges the top margin one spacing token, previewed, file untouched", async () => {
    await tabUntil(page, isCanvas, 60);
    expect(await marginTop()).toBe("0px");
    await page.keyboard.press("ArrowDown");
    await expect.poll(marginTop).toBe("4px");
    expect(git(app, "status", "--porcelain")).toBe("");
  });

  await test.step("Enter writes the nudge → ⌘Z/Ctrl+Z puts the file back", async () => {
    await page.keyboard.press("Enter");
    await expect.poll(() => readText(file), { timeout: 60_000 }).toContain('margin: "var(--space-1) 0px 0px"');
    await expect(page.locator('[role="status"][data-state]').first()).toHaveAttribute("data-state", "done", { timeout: 60_000 });
    await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeEnabled({ timeout: 30_000 });
    expect(await iframeFocused(), "focus stays on the canvas after applying").toBe("Your app");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => readText(file), { timeout: 60_000 }).toBe(original);
  });
});

test("the canvas dock: + New screen opens the omnibar with Enter, Esc closes it and returns focus", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(baseUrl);
  const toggle = page.getByRole("button", { name: "+ New screen" });
  // Ink v8 (change list B6, B14): the dock's Insert menu holds the "Add a screen" controls.
  await reveal(toggle, "canvas-insert");
  const omnibar = page.getByRole("dialog", { name: "Command palette" });

  // From the Insert menu's first control, Tab walks its "Add a screen" controls in order.
  await page.getByRole("combobox", { name: "Page to add" }).focus();
  const stops = await tabUntil(page, (s) => s.role === "button" && s.name === "+ New screen", 8);
  expect(stops.map(show)).toEqual([
    'combobox "Viewport for the new screen"',
    'button "+ Screen"',
    'button "Add all pages"',
    'button "+ New screen"',
  ]);

  // #1358: the omnibar on the session is where a new screen is described; the form is gone.
  await page.keyboard.press("Enter");
  await expect(omnibar).toBeVisible();
  await expect(omnibar.getByRole("combobox", { name: "Ask, find or run a command" })).toBeFocused();
  await expect(omnibar.getByRole("combobox")).toHaveAttribute("placeholder", /^Describe a new screen/);
  await expect(page.getByRole("group", { name: "New screen" })).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(omnibar).toBeHidden();
  // Focus goes back where it came from: + New screen, or the Insert menu's trigger once the menu has closed.
  await expect.poll(() => page.evaluate(() => document.activeElement?.textContent?.trim() ?? "")).toMatch(/\+ New screen|Insert/);

  // The resting bar (#1358) is a field plus its ⌘K key cap, at the end of the canvas home. Focusing the field opens the
  // dock's Ask tray (Esc folds it); the key cap is a button, and Enter on it opens the omnibar.
  const field = page.getByRole("textbox", { name: /^Ask about / });
  await field.focus();
  await expect(field).toBeFocused();
  await expect(page.locator(".ip-dock")).toHaveAttribute("data-open", "");
  await page.keyboard.press("Escape");
  await expect(page.locator(".ip-dock")).not.toHaveAttribute("data-open", "");
  const bar = page.getByRole("button", { name: "Open the omnibar: commands and search" });
  await bar.focus();
  await expect(bar).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(omnibar).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(omnibar).toBeHidden();
  await expect(bar).toBeFocused();
  // Any control will do: the dock's Select tool (Ink v8).
  const select = page.getByTestId("canvas-tools").getByRole("button", { name: "Select" });
  await select.focus();

  // The omnibar on the canvas home (#1357): `/` opens it from a control (not from a field), on the
  // session; the two fixed rows are there; Esc closes it and focus is back on the control.
  await page.keyboard.press("/");
  await expect(omnibar).toBeVisible();
  await expect(omnibar.getByRole("combobox", { name: "Ask, find or run a command" })).toBeFocused();
  await expect(omnibar.getByRole("group", { name: "Acts on" }).getByRole("button")).toHaveCount(1);
  await expect(omnibar.getByRole("option").nth(0)).toContainText("Ask the agent");
  await expect(omnibar.getByRole("option").nth(1)).toContainText("Create a ticket from this selection…");
  await page.keyboard.type(">zoom to fit");
  await expect(omnibar.getByRole("option", { selected: true })).toContainText("Zoom to fit");
  await page.keyboard.press("Escape");
  await expect(omnibar).toBeHidden();
  await expect(select).toBeFocused();
});
