// Playwright project `inspector-text-no-plugin` (derived from this file, see e2e/projects.mjs): #1399, the inspector's
// IN-5 Replace text (master doc › E09 Inspector) on a project opened without the Inspa build plugin.
// Through the desktop launcher (`inspa desktop`, e2e/launcher-helpers.ts) with the fake agent: open a copy of the Vite
// fixture (react-router-app, no plugin, so the editor reads its locations from the running app) → ⌘-click the page's
// heading (Editor 2 selects through the overlay's boxes, with no `inspa:select`) → the Design tab shows Replace text
// with the heading's words → type new words, ↵ → the source file has them.
// The inspector's `GET /api/text` must reach the server with the selection token (`src=file:line:col#rev.mark`): a
// plain location is refused there (`409 stale-source`, `why: no-token`), and before #1399 that refusal hid the field.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { designDir, makeDemoCopy, product, removeDir, seedWorkspace } from "./helpers";
import { openFolder, startLauncher, type E2eLauncher } from "./launcher-helpers";

const FILE = "src/screens/HomePage.tsx";

test.describe.configure({ retries: 0 });

let launcher: E2eLauncher | undefined;
let dir = "";

test.afterAll(async () => {
  if (launcher) await launcher.close();
  if (dir) await removeDir(dir);
});

/** The page-space centre of `selector`'s first match inside the canvas frame. */
async function appPoint(page: Page, selector: string) {
  const frame = page.locator("[data-frame] iframe").first();
  const f = await frame.evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await frame
    .contentFrame()
    .locator(selector)
    .first()
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
  return { x: f.x + r.x * f.k, y: f.y + r.y * f.k };
}

test("a project without the build plugin: selecting a heading shows Replace text, and its edit lands in the file", async ({ page }) => {
  test.setTimeout(420_000);
  dir = makeDemoCopy(".e2e-inspector-text-", join(product, "e2e", "fixtures", "react-router-app"));
  seedWorkspace(dir, {
    schemaVersion: 1,
    screens: [
      {
        id: "s1",
        route: "/",
        viewport: "desktop",
        x: 0,
        y: 0,
        w: 1280,
        h: 800,
      },
    ],
  });
  expect(readFileSync(join(designDir(dir), FILE), "utf8")).toContain(">Home<");

  launcher = await startLauncher();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(launcher.url);
  const launcherOrigin = new URL(launcher.url).origin;
  const onEditor = page.waitForURL((to) => to.origin !== launcherOrigin, {
    timeout: 240_000,
    waitUntil: "commit",
  });
  await openFolder(page, dir);
  await onEditor;

  // Every answer of the inspector's text read, to show what went.
  const reads: { status: number; src: string | null; token: string | undefined }[] = [];
  page.on("response", (r) => {
    const url = new URL(r.url());
    if (url.pathname !== "/api/text" || r.request().method() !== "GET") return;
    const src = url.searchParams.get("src");
    // The selection's tokens go in a header, by location; a location the page proved for this read is its own token.
    const held = JSON.parse(decodeURIComponent(r.request().headers()["x-inspa-selection-tokens"] ?? "%7B%7D")) as Record<string, string>;
    reads.push({ status: r.status(), src, token: held[src ?? ""] ?? src ?? undefined });
  });

  const doc = page.locator("[data-frame] iframe").first().contentFrame();
  const heading = doc.locator("h1").first();
  await expect(heading).toHaveText("Home", { timeout: 180_000 });
  await expect(heading).toHaveAttribute("data-inspa-src", /:\d+:\d+$/, {
    timeout: 60_000,
  });
  // No build plugin: the page runs on locations read from React, so the server needs a token for each.
  expect(await doc.locator("body").evaluate(() => (window as unknown as { __INSPA__?: { runtimeSource?: boolean } }).__INSPA__?.runtimeSource)).toBe(true);

  await page.keyboard.press("e"); // the starting tool is Move
  const p = await appPoint(page, "h1");
  await page.mouse.move(p.x, p.y);
  await expect(page.getByTestId("editor-hover")).toBeVisible({
    timeout: 15_000,
  });
  // ⌘/Ctrl-click selects the deepest element under the pointer (the heading, not its screen component).
  await page.keyboard.down("Control");
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up("Control");
  await expect(page.getByTestId("editor-sel")).toHaveCount(1, {
    timeout: 15_000,
  });
  await expect(page.getByRole("complementary", { name: "Inspector" })).toContainText("Heading", { timeout: 15_000 });

  // IN-5: the Design tab's Replace text, with the heading's words.
  await page.locator("[data-testid=editor-design-more]:not([open]) > summary").click();
  const replace = page.getByTestId("editor-design-text").getByLabel("Replace text");
  await expect(replace).toBeVisible({ timeout: 20_000 });
  await expect(replace).toHaveValue("Home");
  // The read that answered went with the selection's token for the heading's location.
  const answered = reads.filter((r) => r.status === 200);
  expect(answered.length, JSON.stringify(reads)).toBeGreaterThan(0);
  expect(
    answered.every((r) => /:\d+:\d+#[0-9a-f]{16}\.[0-9a-f]{16}$/.test(r.token ?? "")),
    JSON.stringify(reads),
  ).toBe(true);

  await replace.fill("Welcome");
  const written = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/text-edit");
  await replace.press("Enter");
  expect((await written).status()).toBe(200);
  await expect.poll(() => readFileSync(join(designDir(dir), FILE), "utf8"), { timeout: 15_000 }).toContain(">Welcome<");
  await expect(heading).toHaveText("Welcome", { timeout: 15_000 });
});
