// Playwright project `token-fixtures` (derived from this file, see e2e/projects.mjs): the token fixtures (TK-fx,
// #1529, master doc › PM-Specs-TK) start under the e2e harness. Each of tokens-tailwind4 (Tailwind v4 @theme, a
// `dark` variant), tokens-cssvars (:root and [data-theme="dark"], an alias chain) and tokens-json (W3C token JSON
// built to CSS) opens through the zero-config proxy with its shell and both screens, /invoices and /settings, live;
// dark mode reaches the screens through the alias chain (Save's background is --color-accent -> --color-brand-600);
// and GET /api/tokens lists every token of the fixture's tokens.golden.json, the contract TK-1 (#1505) tests against.
// TK-fx2 (#1691) adds tokens-dtcg2025 (DTCG 2025.10 object values) and tokens-resolver (a Resolver Module file),
// both built to CSS the same way. The goldens themselves are checked against the sources in e2e/token-fixtures.test.mjs.
import type { ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

interface Golden {
  tokens: Array<{ name: string; css?: string; modes: Record<string, { value: string; resolved: string }> }>;
}
/** Dark mode on <html>: Tailwind's `dark` variant is a class; the CSS-variable fixtures use data-theme. */
const darkClass = (el: HTMLElement): void => el.classList.add("dark");
const darkTheme = (el: HTMLElement): void => void (el.dataset.theme = "dark");
const FIXTURES = [
  { name: "tokens-tailwind4", dark: darkClass },
  { name: "tokens-cssvars", dark: darkTheme },
  { name: "tokens-json", dark: darkTheme },
  { name: "tokens-dtcg2025", dark: darkTheme },
  { name: "tokens-resolver", dark: darkTheme },
];
/** Golden tokens today's reader doesn't read yet: the :root/.dark variables behind @theme inline (#1885). */
const NOT_READ_YET: Record<string, string[]> = { "tokens-tailwind4": ["--surface"] };
const SCREENS = [
  { id: "s1", route: "/invoices", label: "Invoices" },
  { id: "s2", route: "/settings", label: "Settings" },
];
const WORKSPACE = {
  schemaVersion: 2,
  screens: SCREENS.map((s, i) => ({ id: s.id, route: s.route, label: s.label, viewport: "desktop", x: i * 1440, y: 0, w: 1280, h: 800 })),
};
/** #2f4ac0 and #91a7ff: --color-brand-600, light and dark, which Save's background reaches through --color-accent. */
const ACCENT = { light: "rgb(47, 74, 192)", dark: "rgb(145, 167, 255)" };

/** The camera has landed: not flying, and a frame's box the same on two reads in a row (as editor-frames.spec.ts). */
async function settle(page: Page) {
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  let prev = "";
  await expect
    .poll(
      async () => {
        const b = JSON.stringify(await page.locator("[data-frame] .ed-frame").first().boundingBox());
        const same = b === prev;
        prev = b;
        return same;
      },
      { intervals: [80] },
    )
    .toBe(true);
}

for (const f of FIXTURES) {
  test.describe(f.name, () => {
    const source = join(product, "e2e", "fixtures", f.name);
    const golden = JSON.parse(readFileSync(join(source, "tokens.golden.json"), "utf8")) as Golden;
    let app = "";
    let inspa: ChildProcess | undefined;
    let baseUrl = "";

    test.beforeAll(async () => {
      test.setTimeout(120_000);
      app = makeDemoCopy(`.e2e-${f.name}-`, source);
      seedWorkspace(app, WORKSPACE);
      const started = await startInspa(app);
      inspa = started.child;
      baseUrl = started.url;
    });

    test.afterAll(async () => {
      if (inspa) await killTree(inspa);
      if (app) await removeDir(app);
    });

    test(`${f.name}: the shell and both screens run live, and dark mode reaches them through the alias chain`, async ({ page }, info) => {
      test.setTimeout(150_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript(() => {
        try {
          localStorage.setItem("inspa.editor.welcomed", "1");
        } catch {
          // Storage blocked: the toast just shows.
        }
      });
      await page.goto(baseUrl);
      await expect(page.getByTestId("editor-frame")).toHaveCount(SCREENS.length, { timeout: 30_000 });
      for (const s of SCREENS) {
        const frame = page.locator(`[data-frame="${s.id}"]`);
        await page.keyboard.press("ControlOrMeta+p");
        await page.keyboard.type(s.label);
        await page.keyboard.press("Enter");
        await expect(page.getByTestId("composer-target")).toHaveText(s.label);
        await settle(page);
        await expect(frame.getByTestId("editor-frame-body")).toHaveAttribute("data-detail", "live", { timeout: 10_000 });
        await expect(frame.locator("iframe")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
        const doc = frame.locator("iframe").contentFrame();
        await expect(doc.getByRole("heading", { level: 1, name: s.label })).toBeVisible({ timeout: 30_000 });
        await expect(doc.getByRole("navigation")).toContainText("Tidewater");
        await page.screenshot({ path: info.outputPath(`${f.name}-${s.label.toLowerCase()}.png`) });
      }

      // Settings: Save is --button-bg / bg-accent, an alias of --color-brand-600. Dark mode on <html> changes it.
      const doc = page.locator('[data-frame="s2"] iframe').contentFrame();
      const save = doc.getByRole("button", { name: "Save changes" });
      await expect(save).toHaveCSS("background-color", ACCENT.light);
      // tokens-tailwind4: <main> is bg-surface, an @theme inline alias of :root's --surface; its dark value comes from .dark.
      const main = doc.locator("main");
      if (f.name === "tokens-tailwind4") await expect(main).toHaveCSS("background-color", "rgb(255, 255, 255)");
      const brand = golden.tokens.find((t) => (t.css ?? t.name) === "--color-brand-500")!;
      await doc.locator("html").evaluate(f.dark);
      await expect(save).toHaveCSS("background-color", ACCENT.dark);
      if (f.name === "tokens-tailwind4") await expect(main).toHaveCSS("background-color", "rgb(28, 29, 33)");
      const darkBrand = await doc.locator("html").evaluate((el) => getComputedStyle(el).getPropertyValue("--color-brand-500").trim());
      expect(darkBrand).toBe(brand.modes.dark!.value);
      await page.screenshot({ path: info.outputPath(`${f.name}-settings-dark.png`) });
    });

    test(`${f.name}: GET /api/tokens lists every token of the golden file`, async ({ request }) => {
      const res = await request.get(new URL("/api/tokens", baseUrl).toString(), { headers: { origin: new URL(baseUrl).origin } });
      expect(res.status()).toBe(200);
      const body = (await res.json()) as { tokens: Array<{ name: string; value: string; themes?: Record<string, string> }> };
      const byName = new Map(body.tokens.map((t) => [t.name, t]));
      for (const t of golden.tokens) {
        const name = t.css ?? t.name;
        if (NOT_READ_YET[f.name]?.includes(name)) continue;
        expect(byName.has(name), `${name} in /api/tokens`).toBe(true);
        if (t.modes.dark) expect(byName.get(name)!.themes?.dark, `${name} dark`).toBeDefined();
      }
    });
  });
}
