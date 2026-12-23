// E2E for #1755: prompts on a project without the Inspa build plugin, opened through inspa's proxy (a runtime session,
// zero config), land. Before #1657 both were refused `409 { reason: "stale-source", why: "no-token" }`: Editor 2 selects
// through the overlay's boxes, so the editor held no selection token and sent the frame's plain location.
//
// A demo copy without the Vite plugin, its dev server started first, `inspa --url <vite> --proxy` with the fake agent,
// one /dashboard screen. Driven as a designer does (and as scripts/compat/lib/real-world-prompt.mjs drives real apps):
// 1. Selected: ⌘/Ctrl-press on `.dashboard__stats` in the frame, type a prompt in the composer, Enter. The fake's
//    selected-run edit writes `data-inspa-edit` on the element's own source, and the frame shows it.
// 2. Nothing selected: Escape, the screen's header then F (focus), ⌘K, type, Enter. The run is about that screen, so it
//    lands in the screen's page file.
// No `POST /api/edit` is answered 409, and each prompt lands in src/dashboard/DashboardPage.tsx.
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const PAGE_FILE = "src/dashboard/DashboardPage.tsx";
const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "d1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
};

let app = "";
let inspa: ChildProcess | undefined;
let vite: ChildProcess | undefined;
let base = "";

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-proxy-prompt-");
  seedWorkspace(app, WORKSPACE);
  const configFile = join(app, "vite.config.ts");
  let config = readFileSync(configFile, "utf8");
  // No Inspa plugin: the page has no stamps of the build plugin, and inspa opens it through its proxy.
  config = config.replace(/^import inspa from "@inspa\/vite-plugin";\n/m, "");
  config = config.replace(/inspa\(\{[^\n]*?\}\), /, "");
  expect(config).not.toContain("@inspa/vite-plugin");
  expect(config).toContain("plugins: [react(), invoicesApi()]");
  writeFileSync(configFile, config);
  const port = await freePort();
  vite = spawn(process.execPath, [join(product, "node_modules", "vite", "bin", "vite.js"), "--host", "127.0.0.1", "--port", String(port), "--strictPort"], {
    cwd: app,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`vite did not start in 60s:\n${out}`)), 60_000);
    const on = (b: Buffer) => {
      out += b.toString();
      if (/Local:\s+http/.test(out)) {
        clearTimeout(timer);
        resolve();
      }
    };
    vite!.stdout!.on("data", on);
    vite!.stderr!.on("data", on);
  });
  const started = await startInspa(app, {}, { args: ["--url", `http://127.0.0.1:${port}`, "--proxy"] });
  inspa = started.child;
  base = started.url;
  expect(started.log(), "the app should be opened through inspa's proxy").not.toMatch(/Opening your app directly/);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (vite && vite.exitCode === null) await killTree(vite);
  if (app) await removeDir(app);
});

/** How many messages of the open chat landed, and how many failed. */
async function runCounts(page: Page): Promise<{ landed: number; failed: number }> {
  const count = (status: string) => page.locator(`[data-testid="chat-entry"][data-status="${status}"]`).count();
  return { landed: await count("landed"), failed: await count("failed") };
}

/** Wait until one more run landed than `before` (failing the test, with the run card's words, if one failed instead). */
async function expectLanded(page: Page, before: { landed: number; failed: number }): Promise<void> {
  await expect
    .poll(
      async () => {
        const now = await runCounts(page);
        if (now.failed > before.failed) {
          const why = await page
            .getByTestId("run-failure")
            .last()
            .innerText({ timeout: 1000 })
            .catch(() => "");
          return `failed: ${why.replace(/\s+/g, " ")}`;
        }
        return now.landed > before.landed ? "landed" : "running";
      },
      { timeout: 60_000, intervals: [250] },
    )
    .toBe("landed");
}

test("a project without the build plugin, through the proxy: a prompt lands with an element selected and with nothing selected", async ({ page }) => {
  test.setTimeout(180_000);
  const original = readFileSync(join(designDir(app), PAGE_FILE), "utf8");
  const refused: string[] = [];
  page.on("response", async (r) => {
    if (r.request().method() !== "POST" || new URL(r.url()).pathname !== "/api/edit" || r.status() !== 409) return;
    refused.push(JSON.stringify(await r.json().catch(() => null)));
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  // Past the first run: its welcome toast would sit over the composer.
  await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
  await page.goto(new URL("/?view=editor", base).toString());
  const screen = page.locator('[data-testid="editor-frame"]').first();
  await expect(screen).toHaveCount(1, { timeout: 30_000 });
  const frameSel = '[data-testid="editor-frame"] iframe.ed-app';
  const frame = page.frameLocator(frameSel).first();
  const stats = frame.locator(".dashboard__stats").first();
  await expect(stats).toBeVisible({ timeout: 30_000 });
  // The runtime session stamps the page from React's fibers (no build plugin stamps).
  await expect(stats).toHaveAttribute("data-inspa-src", new RegExp(`^${PAGE_FILE.replace(/\./g, "\\.")}:\\d+:\\d+$`), { timeout: 30_000 });

  await page.keyboard.press("e"); // the starting tool is Move
  // 1. Selected: a ⌘/Ctrl-press at the element's place (the frames are shielded), then the composer.
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  await expect(async () => {
    const f = await page.locator(frameSel).first().boundingBox();
    const inner = await stats.evaluate((e) => {
      e.scrollIntoView({ block: "center" });
      const b = e.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: e.ownerDocument.defaultView?.innerWidth ?? 1 };
    });
    const k = f!.width / inner.w;
    // The editor asks the frame for its boxes when the pointer comes in: come in from outside the frame, then wait
    // for the outline those boxes draw (the signal that the press will hit-test fresh boxes), not a fixed pause.
    const at = { x: f!.x + inner.x * k, y: f!.y + inner.y * k };
    await page.mouse.move(at.x, 4);
    await page.mouse.move(at.x, at.y, { steps: 4 });
    await expect(page.getByTestId("editor-hover").first()).toBeVisible({ timeout: 1000 });
    await page.keyboard.down(mod);
    await page.mouse.down();
    await page.mouse.up();
    await page.keyboard.up(mod);
    await expect(page.getByTestId("editor-sel").first()).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  let before = await runCounts(page);
  await page.getByTestId("composer-input").first().click();
  await page.keyboard.type("Make this stand out");
  await page.keyboard.press("Enter");
  await expectLanded(page, before);
  expect(refused, "no prompt request refused for its location").toEqual([]);
  await expect.poll(() => readFileSync(join(designDir(app), PAGE_FILE), "utf8"), { timeout: 15_000 }).toContain("data-inspa-edit");
  await expect(frame.locator("[data-inspa-edit]")).not.toHaveCount(0, { timeout: 30_000 });

  // Back to the page as it was, for the second prompt (the frame hot-reloads it).
  writeFileSync(join(designDir(app), PAGE_FILE), original);
  await expect(frame.locator("[data-inspa-edit]")).toHaveCount(0, { timeout: 30_000 });

  // 2. Nothing selected, the screen focused (its header, then F): the prompt is about that screen.
  for (let i = 0; i < 3; i++) await page.keyboard.press("Escape");
  await expect(async () => {
    await screen
      .getByTestId("editor-frame-header")
      .first()
      .click({ position: { x: 30, y: 8 }, timeout: 5000 });
    await page.keyboard.press("f");
    await expect(screen).toHaveAttribute("data-focused", /.*/, { timeout: 3000 });
  }).toPass({ timeout: 20_000 });
  before = await runCounts(page);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("make the main heading say Hello");
  await page.keyboard.press("Enter");
  await expectLanded(page, before);
  expect(refused, "no prompt request refused for its location").toEqual([]);
  await expect.poll(() => readFileSync(join(designDir(app), PAGE_FILE), "utf8"), { timeout: 15_000 }).not.toBe(original);
});
