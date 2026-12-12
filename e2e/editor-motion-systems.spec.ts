// Playwright project `editor-motion-systems` (derived from this file, see e2e/projects.mjs): the inspector's Motion
// section (MO-1, #1507, AC1 and AC3; master doc › Product plan › PM-Specs-MO) writes in the styling system the
// element already uses, on examples/ledgerly with INSPA_AGENT=fake. The demo copy gets two buttons at the top of the
// Invoices page: one styled by a CSS module (`styles.cta`) and one by Tailwind utilities (Tailwind v4 through
// @tailwindcss/vite, theme and utilities only, so Ledgerly's own styles are untouched). The same inspector edit,
// a 200 ms ease-out colour transition and a hover fill, writes a `transition` rule and a `:hover` rule into the
// module's CSS for the first, and `transition-colors duration-200 ease-out` plus a `hover:` utility into the
// className for the second; the frame picks both up live, and one ⌘Z takes back one step.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const MODULE_TSX = "src/motion/ModuleButton.tsx";
const MODULE_CSS = "src/motion/ModuleButton.module.css";
const TW_TSX = "src/motion/TailwindButton.tsx";
const TW_CLASSES = "rounded-md bg-blue-600 px-4 py-2 text-white";
let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

/** Two buttons, each its own component so a plain click selects the button itself. */
function addFixtures(dir: string) {
  const w = (f: string, text: string) => writeFileSync(join(dir, f), text);
  mkdirSync(join(dir, "src/motion"), { recursive: true });
  w(
    MODULE_TSX,
    `import styles from "./ModuleButton.module.css";\n\nexport function ModuleButton() {\n  return (\n    <button type="button" className={styles.cta} data-demo="module">\n      Module button\n    </button>\n  );\n}\n`,
  );
  w(MODULE_CSS, `.cta {\n  padding: 8px 16px;\n  border: 0;\n  border-radius: 8px;\n  background-color: #e7e5df;\n}\n`);
  w(
    TW_TSX,
    `export function TailwindButton() {\n  return (\n    <button type="button" className="${TW_CLASSES}" data-demo="tailwind">\n      Tailwind button\n    </button>\n  );\n}\n`,
  );
  w("src/motion/tailwind.css", `@import "tailwindcss/theme.css" layer(theme);\n@import "tailwindcss/utilities.css" layer(utilities);\n`);
  const main = readFileSync(join(dir, "src/main.tsx"), "utf8");
  w("src/main.tsx", main.replace(`import "./tokens.css";`, `import "./tokens.css";\nimport "./motion/tailwind.css";`));
  const appTsx = readFileSync(join(dir, "src/App.tsx"), "utf8");
  const mainOpen = `<main className="app__main">`;
  expect(appTsx).toContain(mainOpen);
  w(
    "src/App.tsx",
    `import { ModuleButton } from "./motion/ModuleButton.js";\nimport { TailwindButton } from "./motion/TailwindButton.js";\n${appTsx.replace(
      mainOpen,
      `${mainOpen}\n        <div style={{ display: "flex", gap: 12, padding: "16px 0" }}>\n          <ModuleButton />\n          <TailwindButton />\n        </div>`,
    )}`,
  );
  const vite = readFileSync(join(dir, "vite.config.ts"), "utf8");
  w(
    "vite.config.ts",
    `import tailwindcss from "@tailwindcss/vite";\n${vite.replace("plugins: [react(), ", "plugins: [tailwindcss(), react(), ")}`,
  );
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...args], { cwd: dir });
  git("add", "-A");
  git("commit", "-q", "-m", "motion fixtures", "--no-gpg-sign");
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-motion-systems-");
  addFixtures(app);
  seedWorkspace(app, { schemaVersion: 1, screens: [{ id: "s1", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const read = (f: string) => () => readFileSync(join(app, f), "utf8");
const IFRAME = `[data-frame="s1"] iframe.ed-app`;

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(IFRAME)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator(IFRAME).locator("[data-demo=tailwind]")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
}

/** Hovers the demo button until the overlay names it, clicks it, and opens the Motion section. */
async function select(page: Page, demo: "module" | "tailwind", name: RegExp) {
  await expect(async () => {
    const f = await page.locator(IFRAME).evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await page
      .frameLocator(IFRAME)
      .locator(`[data-demo=${demo}]`)
      .evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.left + 6, y: b.top + 6 };
      });
    await page.mouse.move(5, 5);
    await page.mouse.move(f.x + r.x * f.k, f.y + r.y * f.k);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", name, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await page.mouse.down();
  await page.mouse.up();
  const head = page.getByTestId("editor-design-motion-head");
  await expect(head).toBeVisible({ timeout: 15_000 });
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
}

/** Add transition, then a colour transition of 200 ms ease-out and a hover fill, all from the inspector. */
async function editMotion(page: Page, property: string, file: () => string, expectAfterAdd: string | RegExp, expectAfterProp: string | RegExp) {
  const add = page.getByTestId("editor-motion-add");
  await expect(add).toBeVisible({ timeout: 15_000 });
  await add.click();
  await expect.poll(file, { timeout: 15_000 }).toMatch(expectAfterAdd);
  await page.getByTestId("editor-motion-property").locator("select").selectOption(property);
  await expect.poll(file, { timeout: 15_000 }).toMatch(expectAfterProp);
  const dur = page.getByTestId("editor-motion-duration").locator("input");
  await dur.fill("200");
  await dur.press("Enter");
  await expect(dur).toHaveValue("200");
  await expect(page.getByTestId("editor-motion-easing").locator("select")).toHaveValue("ease-out");
}

/** The demo button's computed transition in the frame. */
const live = (page: Page, demo: string) =>
  page
    .frameLocator(IFRAME)
    .locator(`[data-demo=${demo}]`)
    .evaluate((el) => {
      const cs = getComputedStyle(el);
      return { duration: cs.transitionDuration, property: cs.transitionProperty, easing: cs.transitionTimingFunction };
    });

/** Whether the frame's live stylesheets hold a rule whose selector matches `re` (walking into @media and layers). */
const hasRule = (page: Page, re: string) =>
  page
    .frameLocator(IFRAME)
    .locator("body")
    .evaluate((_, src) => {
      const re = new RegExp(src);
      const walk = (rules: CSSRuleList): boolean =>
        Array.from(rules).some((r) => {
          if (r instanceof CSSStyleRule && re.test(r.selectorText)) return true;
          const inner = (r as CSSGroupingRule).cssRules;
          return inner ? walk(inner) : false;
        });
      return Array.from(document.styleSheets).some((s) => {
        try {
          return walk(s.cssRules);
        } catch {
          return false;
        }
      });
    }, re);

test("MO-1 AC3: on a CSS module the inspector writes a transition rule and a :hover rule, not Tailwind", async ({ page }, info) => {
  test.setTimeout(240_000);
  const tsxBefore = read(MODULE_TSX)();
  await open(page);
  await select(page, "module", /^(ModuleButton|button)$/);
  expect(await live(page, "module")).toMatchObject({ duration: "0s" });
  const css = read(MODULE_CSS);
  await editMotion(page, "background-color", css, "transition: all 140ms ease-out;", "transition: background-color 140ms ease-out;");
  await expect.poll(css, { timeout: 15_000 }).toContain("transition: background-color 200ms ease-out;");

  // Hover fill: a `.cta:hover` rule in the module, written on the value change (pinning alone writes nothing).
  const beforeHover = css();
  await page.getByTestId("editor-motion-pin-hover").click();
  await expect(page.getByTestId("editor-motion-pinned")).toHaveText("Showing hover on the frame");
  expect(css()).toBe(beforeHover);
  const fill = page.getByTestId("editor-motion-hover-background-color").locator("input");
  await fill.fill("var(--color-accent)");
  await fill.press("Enter");
  await expect.poll(css, { timeout: 15_000 }).toContain(".cta:hover {\n  background-color: var(--color-accent);\n}");
  await page.getByTestId("editor-motion-pin-hover").click();

  // The component file keeps its className: no Tailwind utilities, no inline style.
  expect(read(MODULE_TSX)()).toBe(tsxBefore);
  // Live: hot reload brings the module's transition into the frame, and the hashed `:hover` rule is in its sheets.
  await expect.poll(async () => (await live(page, "module")).duration, { timeout: 30_000 }).toBe("0.2s");
  expect(await live(page, "module")).toMatchObject({ property: "background-color", easing: "ease-out" });
  await expect.poll(() => hasRule(page, "cta.*:hover"), { timeout: 15_000 }).toBe(true);
  await page.screenshot({ path: info.outputPath("motion-css-module.png") });

  // One ⌘Z takes back the hover fill only.
  await page.mouse.move(5, 5);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(css, { timeout: 15_000 }).toBe(beforeHover);
});

test("MO-1 AC1: on a Tailwind button the inspector writes transition-, duration-, ease- and hover: utilities", async ({ page }, info) => {
  test.setTimeout(240_000);
  await open(page);
  await select(page, "tailwind", /^(TailwindButton|button)$/);
  expect(await live(page, "tailwind")).toMatchObject({ duration: "0s" });
  const tsx = read(TW_TSX);
  const twCss = read("src/motion/tailwind.css")();
  await editMotion(
    page,
    "colors",
    tsx,
    `className="${TW_CLASSES} transition-all duration-140 ease-out"`,
    `className="${TW_CLASSES} transition-colors duration-140 ease-out"`,
  );
  await expect.poll(tsx, { timeout: 15_000 }).toContain(`className="${TW_CLASSES} transition-colors duration-200 ease-out"`);

  const beforeHover = tsx();
  await page.getByTestId("editor-motion-pin-hover").click();
  await expect(page.getByTestId("editor-motion-pinned")).toHaveText("Showing hover on the frame");
  expect(tsx()).toBe(beforeHover);
  const fill = page.getByTestId("editor-motion-hover-background-color").locator("input");
  await fill.fill("var(--color-accent)");
  await fill.press("Enter");
  await expect.poll(tsx, { timeout: 15_000 }).toMatch(/className="[^"]*\bhover:bg-[^\s"]+/);
  await page.getByTestId("editor-motion-pin-hover").click();
  // No stylesheet was written for it: the utilities are the whole change.
  expect(read("src/motion/tailwind.css")()).toBe(twCss);

  // Live: Tailwind compiles the new utilities and the frame's button has the 200 ms ease-out colour transition.
  await expect.poll(async () => (await live(page, "tailwind")).duration, { timeout: 30_000 }).toMatch(/^0\.2s/);
  const got = await live(page, "tailwind");
  expect(got.property).toContain("background-color");
  expect(got.easing).toMatch(/^ease-out|^cubic-bezier\(0, 0, 0\.2, 1\)/);
  await expect.poll(() => hasRule(page, "hover\\\\:bg-"), { timeout: 15_000 }).toBe(true);
  await page.screenshot({ path: info.outputPath("motion-tailwind.png") });

  // One ⌘Z takes back the hover utility only.
  await page.mouse.move(5, 5);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(tsx, { timeout: 15_000 }).toBe(beforeHover);
});
