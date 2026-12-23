// The inspector's Motion section writes in the styling the element already uses: on ledgerly (fake agent) with two
// buttons added to the Invoices page, one styled by a CSS module and one by Tailwind 4. The same picks write rules in
// the module for the first and classes for the second; the page shows both, and one undo takes back one of them.
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const MODULE_TSX = "src/motion/ModuleButton.tsx";
const MODULE_CSS = "src/motion/ModuleButton.module.css";
const TW_TSX = "src/motion/TailwindButton.tsx";
const TW_CLASSES = "rounded-md bg-blue-600 px-4 py-2 text-white";
// The config asks for less motion; this is about motion.
test.use({ contextOptions: { reducedMotion: "no-preference" } });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

/** Two buttons, each its own component so a plain click selects the button itself. */
function addFixtures(dir: string) {
  const w = (f: string, text: string) => writeFileSync(join(designDir(dir), f), text);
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
  const main = readFileSync(join(designDir(dir), "src/main.tsx"), "utf8");
  w("src/main.tsx", main.replace(`import "./tokens.css";`, `import "./tokens.css";\nimport "./motion/tailwind.css";`));
  const appTsx = readFileSync(join(designDir(dir), "src/App.tsx"), "utf8");
  const mainOpen = `<main className="app__main">`;
  expect(appTsx).toContain(mainOpen);
  w(
    "src/App.tsx",
    `import { ModuleButton } from "./motion/ModuleButton.js";\nimport { TailwindButton } from "./motion/TailwindButton.js";\n${appTsx.replace(
      mainOpen,
      `${mainOpen}\n        <div style={{ display: "flex", gap: 12, padding: "16px 0" }}>\n          <ModuleButton />\n          <TailwindButton />\n        </div>`,
    )}`,
  );
  const vite = readFileSync(join(designDir(dir), "vite.config.ts"), "utf8");
  w("vite.config.ts", `import tailwindcss from "@tailwindcss/vite";\n${vite.replace("plugins: [react(), ", "plugins: [tailwindcss(), react(), ")}`);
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

const read = (f: string) => () => readFileSync(join(designDir(app), f), "utf8");
const IFRAME = `[data-frame="s1"] iframe.ed-app`;

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(IFRAME)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await page.keyboard.press("e");
  await expect(page.frameLocator(IFRAME).locator("[data-demo=tailwind]")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 60_000 });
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
  }).toPass({ timeout: 60_000 });
  await page.mouse.down();
  await page.mouse.up();
}

/** Motion's +, then a slide up on arrival, a lift under the pointer, and 300 ms for what changes. */
async function editMotion(page: Page, file: () => string, appears: string | RegExp, hovers: string | RegExp, timed: string | RegExp): Promise<string> {
  await page.getByTestId("editor-motion-add").click({ timeout: 60_000 });
  await page.getByTestId("editor-motion-enter-look").selectOption({ label: "Slide up" });
  await expect.poll(file, { timeout: 60_000 }).toMatch(appears);
  await expect(page.getByTestId("editor-motion-enter-time")).toHaveValue("400", { timeout: 60_000 });
  await page.getByTestId("editor-motion-hover-look").selectOption({ label: "Lift" });
  await expect.poll(file, { timeout: 60_000 }).toMatch(hovers);
  // Lift's own replay is over, so what the row says is what is saved.
  await expect(page.getByTestId("editor-motion-smooth-time")).toHaveValue("200", { timeout: 60_000 });
  const before = file();
  const time = page.getByTestId("editor-motion-smooth-time");
  await time.fill("300");
  await time.press("Enter");
  await expect.poll(file, { timeout: 60_000 }).toMatch(timed);
  await expect(time).toHaveValue("300");
  return before;
}

/** The demo button's computed transition in the frame. */
const live = (page: Page, demo: string) =>
  page
    .frameLocator(IFRAME)
    .locator(`[data-demo=${demo}]`)
    .evaluate((el) => {
      const cs = getComputedStyle(el);
      return { duration: cs.transitionDuration, animation: cs.animationName, time: cs.animationDuration };
    });

test("a CSS module gets the rules, and its component stays as it was", async ({ page }, info) => {
  test.setTimeout(300_000);
  const tsxBefore = read(MODULE_TSX)();
  await open(page);
  await select(page, "module", /^(ModuleButton|button)$/);
  const css = read(MODULE_CSS);
  const before = await editMotion(
    page,
    css,
    /animation: appear-slide-up 400ms ease-out backwards;/,
    /\.cta:hover \{\s+translate: 0 -2px;/,
    /transition: all 300ms ease-out;/,
  );
  expect(read(MODULE_TSX)()).toBe(tsxBefore);
  await expect
    .poll(async () => await live(page, "module"), { timeout: 60_000 })
    .toMatchObject({ duration: "0.3s", time: "0.4s", animation: expect.stringContaining("appear-slide-up") });
  await page.screenshot({ path: info.outputPath("motion-css-module.png") });

  await page.mouse.move(5, 5);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(css, { timeout: 60_000 }).toBe(before);
});

test("a Tailwind button gets classes, and its keyframes go in the app's stylesheet", async ({ page }, info) => {
  test.setTimeout(300_000);
  await open(page);
  await select(page, "tailwind", /^(TailwindButton|button)$/);
  const tsx = read(TW_TSX);
  const before = await editMotion(
    page,
    tsx,
    /motion-safe:animate-\[appear-slide-up_400ms_ease-out_backwards\]/,
    /motion-safe:hover:-translate-y-0\.5/,
    /transition duration-300 ease-out/,
  );
  await expect
    .poll(async () => await live(page, "tailwind"), { timeout: 60_000 })
    .toMatchObject({ time: "0.4s", animation: "appear-slide-up", duration: expect.stringMatching(/^0\.3s/) });
  await page.screenshot({ path: info.outputPath("motion-tailwind.png") });

  await page.mouse.move(5, 5);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(tsx, { timeout: 60_000 }).toBe(before);
});
