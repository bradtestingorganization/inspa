// Playwright project `editor-motion-enter-exit` (derived from this file, see e2e/projects.mjs): the Motion section's
// Enter and Exit rows (MO-3 editor, #1754; master doc › Product plan › PM-Specs-MO) on examples/ledgerly with an
// invoice <dialog>, INSPA_AGENT=fake. AC1: Enter = Rise, 220 ms ease-out picked in the inspector lands in source
// (`@starting-style`), Replay plays it on the frame, ⌘Z reverts in one step. AC2: Exit on the dialog writes.
// AC3: keyboard reaches the rows, Space on Replay plays; reduced motion says so instead.
import { execFileSync, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const TSX = "src/billing/InvoiceDialog.tsx";
const CSS = "src/billing/InvoiceDialog.css";
const DIALOG_TSX = `import "./InvoiceDialog.css";
export function InvoiceDialog({ saved = false }: { saved?: boolean }) {
  return (
    <>
      <dialog className="invoice-dialog" open>
        Invoice INV-1042
      </dialog>
      {saved && <div className="invoice-toast">Saved</div>}
    </>
  );
}
`;
// `top` keeps the dialog clear of the editor's Pages bar, which sits over the top of the frame.
const DIALOG_CSS = `.invoice-dialog {\n  top: 320px;\n  padding: 24px;\n}\n\n.invoice-toast {\n  position: fixed;\n  top: 560px;\n  left: 640px;\n  padding: 12px;\n}\n`;

// The config defaults to reduced motion; Replay is about motion (the reduced-motion test sets it back).
test.use({ contextOptions: { reducedMotion: "no-preference" } });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-motion-ee-");
  writeFileSync(join(app, TSX), DIALOG_TSX);
  writeFileSync(join(app, CSS), DIALOG_CSS);
  const appTsx = join(app, "src/App.tsx");
  const src = readFileSync(appTsx, "utf8");
  writeFileSync(
    appTsx,
    src
      .replace(`import "./App.css";`, `import { InvoiceDialog } from "./billing/InvoiceDialog.js";\nimport "./App.css";`)
      // After <main>, so it is the last box drawn where it sits: the overlay's hit test takes the later sibling on top.
      .replace(`      </main>\n`, `      </main>\n      <InvoiceDialog saved />\n`),
  );
  execFileSync("git", ["add", "-A"], { cwd: app });
  execFileSync("git", ["commit", "-q", "-m", "invoice dialog", "--no-gpg-sign"], { cwd: app });
  seedWorkspace(app, { schemaVersion: 1, screens: [{ id: "s1", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

if (process.env.INSPA_POLISH_DIR) test.use({ video: "on" });

/** Polish evidence (POL-Motion): the inspector at this step, when INSPA_POLISH_DIR is set. */
const shot = async (page: Page, name: string) => {
  const dir = process.env.INSPA_POLISH_DIR;
  if (dir) await page.screenshot({ path: join(dir, `mo3-${name}.png`) });
};
const read = () => readFileSync(join(app, CSS), "utf8");
const IFRAME = `[data-frame="s1"] iframe.ed-app`;

async function openAndSelect(page: Page, sel = ".invoice-dialog") {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(IFRAME)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator(IFRAME).locator(sel)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(async () => {
    const f = await page.locator(IFRAME).evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await page
      .frameLocator(IFRAME)
      .locator(sel)
      .evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.left + 12, y: b.top + b.height / 2 };
      });
    await page.mouse.move(5, 5);
    await page.mouse.move(f.x + r.x * f.k, f.y + r.y * f.k);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", /./, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await page.mouse.down();
  await page.mouse.up();
  const head = page.getByTestId("editor-design-motion-head");
  await expect(head).toBeVisible({ timeout: 15_000 });
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
  await expect(page.getByTestId("editor-motion-anims")).toBeVisible({ timeout: 15_000 });
}

/** Counts the replays the overlay is sent (the frame's own window sees each `inspa:motion-replay`). */
async function spyReplays(page: Page) {
  await page
    .frameLocator(IFRAME)
    .locator("body")
    .evaluate(() => {
      const w = window as unknown as { __replays?: string[] };
      w.__replays = [];
      window.addEventListener("message", (e) => {
        const d = e.data as { type?: string; which?: string };
        if (d && d.type === "inspa:motion-replay") w.__replays!.push(String(d.which));
      });
    });
}
const replays = (page: Page) =>
  page
    .frameLocator(IFRAME)
    .locator("body")
    .evaluate(() => (window as unknown as { __replays?: string[] }).__replays ?? []);

test("MO-3 editor: Enter = Rise 220 ms ease-out lands in source, Replay plays it, one ⌘Z reverts; Exit writes", async ({ page }) => {
  test.setTimeout(240_000);
  const before = read();
  await openAndSelect(page);
  const enter = page.getByTestId("editor-motion-enter");
  await expect(enter).toHaveAttribute("data-folded", "true");
  await shot(page, "1-folded");

  await page.getByLabel("Enter animation").selectOption("rise");
  await expect(enter).toHaveAttribute("data-folded", "false", { timeout: 15_000 });
  await expect.poll(read, { timeout: 15_000 }).toContain("@starting-style");
  await expect(page.getByLabel("Enter duration")).toHaveValue("220");
  await expect(page.getByLabel("Enter easing")).toHaveValue("ease-out");
  expect(read()).toMatch(/220ms|0\.22s/);
  // The timing fields glide in on opacity and transform only (never height).
  const anim = await page
    .getByTestId("editor-motion-enter")
    .locator(".v-g2")
    .first()
    .evaluate((el) => getComputedStyle(el).animationName);
  expect(anim).toBe("ed-motion-row-in");
  await page.waitForTimeout(500);
  await shot(page, "2-enter-rise");

  // Replay (Space from the keyboard) sends the enter to the frame and writes nothing.
  await spyReplays(page);
  const written = read();
  const replay = page.getByTestId("editor-motion-replay");
  await replay.focus();
  await page.keyboard.press("Space");
  await expect.poll(() => replays(page), { timeout: 5000 }).toContain("enter");
  expect(read()).toBe(written);

  // One ⌘Z takes the enter back out of source.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(5, 5);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(read, { timeout: 15_000 }).toBe(before);

  // AC2: Exit on the dialog (a CSS-hidden <dialog>) writes too; the dialog is still selected after the undo.
  await expect(page.getByTestId("editor-motion-anims")).toBeVisible({ timeout: 15_000 });
  const exitRow = page.getByTestId("editor-motion-exit");
  await expect(exitRow.getByTestId("editor-motion-exit-why")).toHaveCount(0);
  await page.getByLabel("Exit animation").selectOption("fade");
  await expect(exitRow).toHaveAttribute("data-folded", "false", { timeout: 15_000 });
  await expect.poll(read, { timeout: 15_000 }).toContain("allow-discrete");
  await spyReplays(page);
  await page.getByTestId("editor-motion-replay").click();
  await expect.poll(() => replays(page), { timeout: 5000 }).toContain("exit");
  await page.waitForTimeout(500);
  await shot(page, "3-exit-fade");

  // AC3: the section is axe clean, and Tab walks the Enter and Exit fields to Replay.
  const axe = await new AxeBuilder({ page }).include('[data-testid="editor-motion-anims"]').analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  await page.getByLabel("Enter animation").focus();
  const seen: string[] = [];
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    seen.push(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? ""));
    if (seen[seen.length - 1] === "Replay enter and exit on the frame") break;
  }
  expect(seen).toContain("Exit animation");
  expect(seen[seen.length - 1]).toBe("Replay enter and exit on the frame");
});

test("MO-3 editor: Exit on an element React unmounts is disabled with the reason", async ({ page }) => {
  test.setTimeout(180_000);
  await openAndSelect(page, ".invoice-toast");
  const exitRow = page.getByTestId("editor-motion-exit");
  await expect(exitRow.getByTestId("editor-motion-exit-why")).toContainText("removed by React", { timeout: 15_000 });
  await expect(page.getByLabel("Exit animation")).toBeDisabled();
  await shot(page, "5-unmounted-exit");
});

test("MO-3 editor: under reduced motion Replay says so and sends nothing", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openAndSelect(page);
  if ((await page.getByTestId("editor-motion-replay").count()) === 0) {
    await page.getByLabel("Enter animation").selectOption("fade");
  }
  await spyReplays(page);
  await page.getByTestId("editor-motion-replay").click();
  await expect(page.getByTestId("editor-motion-replay-note")).toHaveText("Reduced motion is on");
  await shot(page, "4-reduced");
  expect(await replays(page)).toEqual([]);
});
