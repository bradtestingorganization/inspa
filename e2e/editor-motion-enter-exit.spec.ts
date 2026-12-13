// Playwright project `editor-motion-enter-exit` (derived from this file, see e2e/projects.mjs): the Motion section's
// Enter and Exit rows (MO-3 editor, #1754; master doc › Product plan › PM-Specs-MO) on examples/ledgerly with an
// invoice <dialog>, INSPA_AGENT=fake. AC1: Enter = Rise, 220 ms ease-out picked in the inspector lands in source
// (`@starting-style`), Replay plays it on the frame, ⌘Z reverts in one step. AC2: Exit on the dialog writes.
// AC3: keyboard reaches the rows, Space on Replay plays; reduced motion says so instead.
import { execFileSync, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
const DIALOG_CSS = `.invoice-dialog {\n  padding: 24px;\n}\n\n.invoice-toast {\n  position: fixed;\n}\n`;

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
      .replace(`<Sidebar currentPath={path} onNavigate={navigate} />`, `<Sidebar currentPath={path} onNavigate={navigate} />\n      <InvoiceDialog />`),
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

const read = () => readFileSync(join(app, CSS), "utf8");
const IFRAME = `[data-frame="s1"] iframe.ed-app`;

async function openAndSelectDialog(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(IFRAME)).toHaveAttribute("data-loaded", "", { timeout: 60_000 });
  await expect(page.frameLocator(IFRAME).locator(".invoice-dialog")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 30_000 });
  await expect(async () => {
    const f = await page.locator(IFRAME).evaluate((el: HTMLIFrameElement) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
    });
    const r = await page
      .frameLocator(IFRAME)
      .locator(".invoice-dialog")
      .evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { x: b.left + 12, y: b.top + b.height / 2 };
      });
    await page.mouse.move(5, 5);
    await page.mouse.move(f.x + r.x * f.k, f.y + r.y * f.k);
    await expect(page.getByTestId("editor-hover")).toHaveAttribute("data-name", /./, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  console.log("hover name:", await page.getByTestId("editor-hover").getAttribute("data-name"));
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
  await openAndSelectDialog(page);
  const enter = page.getByTestId("editor-motion-enter");
  await expect(enter).toHaveAttribute("data-folded", "true");

  await page.getByLabel("Enter animation").selectOption("rise");
  await expect(enter).toHaveAttribute("data-folded", "false", { timeout: 15_000 });
  await expect.poll(read, { timeout: 15_000 }).toContain("@starting-style");
  await expect(page.getByLabel("Enter duration")).toHaveValue("220");
  await expect(page.getByLabel("Enter easing")).toHaveValue("ease-out");
  expect(read()).toMatch(/220ms|0\.22s/);

  // Replay (Space from the keyboard) sends the enter to the frame and writes nothing.
  await spyReplays(page);
  const written = read();
  const replay = page.getByTestId("editor-motion-replay");
  await replay.focus();
  await page.keyboard.press("Space");
  await expect.poll(() => replays(page), { timeout: 5000 }).toContain("enter");
  expect(read()).toBe(written);

  // One ⌘Z takes the enter back out of source.
  await page.locator("body").click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  await expect.poll(read, { timeout: 15_000 }).toBe(before);

  // AC2: Exit on the dialog (a CSS-hidden <dialog>) writes too.
  await openAndSelectDialog(page);
  const exitRow = page.getByTestId("editor-motion-exit");
  await expect(exitRow.getByTestId("editor-motion-exit-why")).toHaveCount(0);
  await page.getByLabel("Exit animation").selectOption("fade");
  await expect(exitRow).toHaveAttribute("data-folded", "false", { timeout: 15_000 });
  await expect.poll(read, { timeout: 15_000 }).toContain("allow-discrete");
});

test("MO-3 editor: under reduced motion Replay says so and sends nothing", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openAndSelectDialog(page);
  if ((await page.getByTestId("editor-motion-replay").count()) === 0) {
    await page.getByLabel("Enter animation").selectOption("fade");
  }
  await spyReplays(page);
  await page.getByTestId("editor-motion-replay").click();
  await expect(page.getByTestId("editor-motion-replay-note")).toHaveText("Reduced motion is on");
  expect(await replays(page)).toEqual([]);
});
