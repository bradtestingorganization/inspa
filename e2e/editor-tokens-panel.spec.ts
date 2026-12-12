// Playwright project `editor-tokens-panel` (derived from this file, see e2e/projects.mjs): token editing in the
// Design system sheet (TK-2, #1534, master doc › PM-Specs-TK), on the tokens-cssvars and tokens-tailwind4 fixtures
// with the fake agent:
// - the Tokens tab lists --color-brand-600 with its light and dark values;
// - typing a new Dark value previews it on the live frame at once, before anything is written (instant preview);
// - Keep writes it: the only diff is that token's dark line, and the frame keeps the colour from source;
// - light mode still shows the light value (only that mode changed).
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const FIXTURES = [
  { name: "tokens-cssvars", file: "src/tokens.css", dark: (el: HTMLElement) => void (el.dataset.theme = "dark"), light: (el: HTMLElement) => void delete el.dataset.theme },
  { name: "tokens-tailwind4", file: "src/app.css", dark: (el: HTMLElement) => el.classList.add("dark"), light: (el: HTMLElement) => el.classList.remove("dark") },
];
const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s2", route: "/settings", label: "Settings", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  sections: [],
  flows: [],
};
/** --color-brand-600: light #2f4ac0, dark #91a7ff; Save's background reaches it through --color-accent. */
const LIGHT = "rgb(47, 74, 192)";
const DARK = "rgb(145, 167, 255)";
const NEW = "#e8590c";
const NEW_RGB = "rgb(232, 89, 12)";

async function openSettings(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  const frame = page.locator('[data-frame="s2"]');
  await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
  await page.keyboard.press("ControlOrMeta+p");
  await page.keyboard.type("Settings");
  await page.keyboard.press("Enter");
  await expect(frame.getByTestId("editor-frame-body")).toHaveAttribute("data-detail", "live", { timeout: 20_000 });
  await expect(frame.locator("iframe")).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  const doc = frame.locator("iframe").contentFrame();
  const save = doc.getByRole("button", { name: "Save changes" });
  await expect(save).toBeVisible({ timeout: 30_000 });
  return { doc, save };
}

for (const f of FIXTURES) {
  test.describe(f.name, () => {
    let app = "";
    let inspa: ChildProcess | undefined;
    let baseUrl = "";

    test.beforeAll(async () => {
      test.setTimeout(120_000);
      app = makeDemoCopy(`.e2e-tokens-panel-${f.name}-`, join(product, "e2e", "fixtures", f.name));
      seedWorkspace(app, WORKSPACE);
      const started = await startInspa(app);
      inspa = started.child;
      baseUrl = started.url;
    });

    test.afterAll(async () => {
      if (inspa) await killTree(inspa);
      if (app) await removeDir(app);
    });

    const git = (...args: string[]) => execFileSync("git", args, { cwd: app, stdio: "pipe" }).toString();

    test(`${f.name}: a dark-mode brand edit in the Design system sheet previews live, then changes only that line`, async ({ page }, info) => {
      test.setTimeout(180_000);
      await page.goto(baseUrl);
      const { doc, save } = await openSettings(page);
      await doc.locator("html").evaluate(f.dark);
      await expect(save).toHaveCSS("background-color", DARK);

      // Mark menu › Design system › Tokens.
      await page.getByTestId("editor-mark").click();
      await page.getByTestId("editor-menu-system").click();
      const sheet = page.getByTestId("system-sheet");
      await expect(sheet).toBeVisible();
      const row = sheet.getByTestId("system-token").filter({ has: page.locator(".ed-sys-name", { hasText: /^brand-600$/ }) });
      await expect(row).toHaveCount(1, { timeout: 20_000 });
      await expect(row).toContainText("#2f4ac0");
      await expect(row).toContainText("#91a7ff");
      await row.click();
      const detail = sheet.getByTestId("system-token-detail");
      await expect(detail).toContainText("--color-brand-600");
      await expect(detail.getByTestId("system-token-pick")).toHaveCount(2);

      // Instant preview: the frame shows the typed value before anything is written.
      const darkField = detail.getByLabel("--color-brand-600 Dark", { exact: true });
      const t0 = Date.now();
      await darkField.fill(NEW);
      await expect(save).toHaveCSS("background-color", NEW_RGB, { timeout: 2_000 });
      const previewMs = Date.now() - t0;
      expect(git("diff", "--numstat").trim(), "nothing is written while previewing").toBe("");
      await page.screenshot({ path: info.outputPath(`${f.name}-preview.png`) });

      // Keep: one line in source, that mode only.
      await sheet.getByTestId("system-token-keep").click();
      await expect.poll(() => git("diff", "--numstat").trim(), { timeout: 20_000 }).toBe(`1\t1\t${f.file}`);
      const lines = git("diff", "-U0", "--", f.file)
        .split("\n")
        .filter((l) => /^[+-]\s/.test(l))
        .map((l) => l.replace(/\s+/g, " "));
      expect(lines).toEqual(["- --color-brand-600: #91a7ff;", `+ --color-brand-600: ${NEW};`]);

      // The preview steps aside; the colour now comes from source, and light mode is untouched.
      const inline = () => doc.locator("html").evaluate((el) => el.style.getPropertyValue("--color-brand-600"));
      await expect.poll(inline, { timeout: 5_000 }).toBe("");
      await expect(save).toHaveCSS("background-color", NEW_RGB, { timeout: 20_000 });
      await doc.locator("html").evaluate(f.light);
      await expect(save).toHaveCSS("background-color", LIGHT);
      await page.screenshot({ path: info.outputPath(`${f.name}-kept.png`) });
      info.annotations.push({ type: "preview-ms", description: String(previewMs) });
      console.log(`${f.name}: typed → frame colour in ${previewMs} ms (includes Playwright's poll)`);
    });

    if (f.name !== "tokens-cssvars") return;

    test(`${f.name}: add a token as an alias, and point an existing token at another`, async ({ page }, info) => {
      test.setTimeout(180_000);
      git("checkout", "--", ".");
      await page.goto(baseUrl);
      const { doc, save } = await openSettings(page);
      await expect(save).toHaveCSS("background-color", LIGHT, { timeout: 20_000 });
      await page.getByTestId("editor-mark").click();
      await page.getByTestId("editor-menu-system").click();
      const sheet = page.getByTestId("system-sheet");

      // + New token: --color-brand-700, an alias of --color-brand-600.
      await sheet.getByTestId("system-token-new").click();
      const form = sheet.getByTestId("system-token-new-form");
      await form.getByLabel("New token name").fill("color-brand-700");
      await form.getByLabel("New token alias of").selectOption("--color-brand-600");
      await expect(form.getByLabel("New token value")).toHaveValue("var(--color-brand-600)");
      await form.getByTestId("system-token-add").click();
      await expect.poll(() => git("diff", "--numstat").trim(), { timeout: 20_000 }).toBe(`1\t0\t${f.file}`);
      expect(git("diff", "-U0", "--", f.file)).toMatch(/^\+\s+--color-brand-700: var\(--color-brand-600\);$/m);
      await expect(sheet.getByTestId("system-token-detail")).toContainText("--color-brand-700", { timeout: 20_000 });
      git("checkout", "--", ".");

      // Alias: point --color-accent's light value at --color-brand-500; the frame previews it, Keep writes one line.
      await expect(sheet.getByTestId("system-token").filter({ has: page.locator(".ed-sys-name", { hasText: /^brand-700$/ }) })).toHaveCount(0, { timeout: 20_000 }).catch(() => undefined);
      await sheet.getByTestId("system-token").filter({ has: page.locator(".ed-sys-name", { hasText: /^accent$/ }) }).click();
      const detail = sheet.getByTestId("system-token-detail");
      await expect(detail).toContainText("--color-accent");
      await detail.getByTestId("system-token-alias").selectOption("--color-brand-500");
      await expect(save).toHaveCSS("background-color", "rgb(59, 91, 219)", { timeout: 2_000 });
      await page.screenshot({ path: info.outputPath(`${f.name}-alias.png`) });
      await sheet.getByTestId("system-token-keep").click();
      await expect.poll(() => git("diff", "--numstat").trim(), { timeout: 20_000 }).toBe(`1\t1\t${f.file}`);
      const lines = git("diff", "-U0", "--", f.file)
        .split("\n")
        .filter((l) => /^[+-]\s/.test(l))
        .map((l) => l.replace(/\s+/g, " "));
      expect(lines).toEqual(["- --color-accent: var(--color-brand-600);", "+ --color-accent: var(--color-brand-500);"]);
      await expect(save).toHaveCSS("background-color", "rgb(59, 91, 219)", { timeout: 20_000 });
    });
  });
}
