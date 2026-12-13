// Explore project starts from your design system (#1794; master doc › PF-Explore, P0-12; audit #1782), on the Ledgerly
// demo with INSPA_AGENT=fake:
//   1. Home › Explore from your design system › Start exploring draws one drawn frame, "Explore · <project>", holding
//      every component the card counted (each the app's own render of it) and a token strip (colour, type, spacing).
//   2. Its tag shows the name once, unclipped.
//   3. Nothing in the project changes: the working tree's status is the same before and after (it is kept on the
//      design's explore ref).
//   4. Polish: the seeded draft in light and dark (test-results/explore-seed-shots/).
import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
  sections: [],
};

test.describe.configure({ mode: "serial" });

test.describe("explore project seeded from the design system (#1794)", () => {
  let app = "";
  let inspa: ChildProcess | undefined;
  let baseUrl = "";

  test.beforeAll(async () => {
    test.setTimeout(120_000);
    app = makeDemoCopy(".e2e-explore-seed-");
    seedWorkspace(app, WORKSPACE);
    const started = await startInspa(app);
    inspa = started.child;
    baseUrl = started.url;
  });

  test.afterAll(async () => {
    if (inspa) await killTree(inspa);
    if (app) await removeDir(app);
  });

  async function open(page: Page): Promise<void> {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL("/", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
    await expect(page.getByTestId("editor-pages-bar")).toBeVisible({ timeout: 15_000 });
  }

  test("Start exploring lays out every component and the token strip, named once, with the project unchanged", async ({ page }) => {
    test.setTimeout(120_000);
    await open(page);
    const before = git(app, "status", "--porcelain", "-uall");
    await page.keyboard.press("ControlOrMeta+Shift+KeyH");
    const home = page.getByRole("dialog", { name: "Home" });
    await expect(home).toBeVisible();
    await page.getByTestId("editor-home-start-explore").click();
    const from = page.getByTestId("editor-home-explore-from");
    await expect(from).toContainText(/\d+ components? and \d+ tokens? from your design system/, { timeout: 15_000 });
    const count = Number(/(\d+) components?/.exec((await from.textContent()) ?? "")![1]);
    expect(count).toBeGreaterThan(0);
    const project = /^In (.+?): /
      .exec((await from.textContent()) ?? "")![1]!
      .split(/[\\/]/)
      .pop()!;
    await page.getByTestId("editor-home-explore-start").click();
    await expect(home).toHaveCount(0);

    // One drawn frame, no new live frame (no empty "blank-draft").
    await expect(page.getByTestId("editor-frame")).toHaveCount(2);
    const frame = page.locator('[data-scene] [data-kind="frame"][data-sketch]');
    await expect(frame).toHaveCount(1, { timeout: 10_000 });
    const tag = frame.getByTestId("scene-sketch-tag");
    await expect(tag).toHaveText(`Sketch · Explore · ${project}`);
    expect(await tag.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    // At 100% zoom its words fit a 240 px frame: the tag's full width, in canvas px at zoom 1, is under 240.
    const atZoom1 = await tag.evaluate((el) => el.scrollWidth / (parseFloat(getComputedStyle(el).getPropertyValue("--ed-px")) || 1));
    expect(atZoom1).toBeLessThan(240);
    await expect(page.getByText(`Explore · ${project}`, { exact: false })).toHaveCount(1);

    // Every component the card counted, each once, as the app renders it.
    const comps = frame.locator("iframe[data-scene-component]");
    await expect(comps).toHaveCount(count);
    const names = await comps.evaluateAll((els) => els.map((e) => e.getAttribute("data-scene-component")));
    expect(new Set(names).size).toBe(count);
    const first = page.frameLocator("iframe[data-scene-component]").first();
    await expect(first.locator("body")).not.toBeEmpty({ timeout: 15_000 });

    // The token strip: colour swatches painted with the project's tokens, type sizes, spacing steps.
    for (const h of ["Components", "Colour", "Type", "Spacing"])
      await expect(frame.locator('[data-kind="text"]', { hasText: new RegExp(`^${h}$`) })).toHaveCount(1);
    const swatch = frame.locator('[data-kind="rect"]').first();
    const bg = await swatch.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).not.toMatch(/^rgba\(0, 0, 0, 0\)$|^transparent$/);

    // Polish evidence, light and dark.
    const out = join("test-results", "explore-seed-shots");
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
      await page.waitForTimeout(800);
      await page.screenshot({ path: join(out, `explore-seed-${theme}.png`) });
    }

    // Saved where the design keeps drawings, not in the project's files.
    // Wait for the save itself: the design's drawing (GET /api/draft-scene) holds the frame.
    const sceneUrl = new URL("/api/draft-scene", baseUrl).toString();
    const origin = new URL(baseUrl).origin;
    await expect
      .poll(async () => JSON.stringify(await (await page.request.get(sceneUrl, { headers: { origin } })).json()), { timeout: 15_000 })
      .toContain(`Explore · ${project}`);
    const saved = (await (await page.request.get(sceneUrl, { headers: { origin } })).json()) as { where?: string };
    expect(saved.where).toBe("explore");
    expect(git(app, "status", "--porcelain", "-uall")).toBe(before);

    // A reload keeps it.
    await open(page);
    await expect(page.locator('[data-scene] [data-kind="frame"][data-sketch]')).toHaveCount(1, { timeout: 15_000 });
    expect(git(app, "status", "--porcelain", "-uall")).toBe(before);
  });
});
