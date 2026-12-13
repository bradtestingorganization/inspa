// Playwright project `home-blank-draft-canvas` (derived from this file, see e2e/projects.mjs): a blank draft in an open
// project starts on that project's canvas (#1932; master doc › PF-Explore › P0-7, PM-Roadmap › DX-19; Decisions ›
// "Drafts are drawn"). On a Ledgerly demo copy with INSPA_AGENT=fake:
//   1. Home › Blank draft puts one drawn draft frame on this canvas, right of the screens, at the desktop size chip when
//      no screen is focused; it is kept in the project's canvas document; no launcher is asked for (no new port), the
//      page never leaves; one ⌘Z takes it back.
//   2. With a phone-size screen selected, the draft takes that screen's size chip, and a Library Button dropped on it
//      lands inside it as a component layer (the repo's own component).
import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import {
  type APIRequestContext,
  expect,
  type Page,
  test,
} from "@playwright/test";
import {
  killTree,
  makeDemoCopy,
  removeDir,
  seedWorkspace,
  startInspa,
} from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    {
      id: "s1",
      route: "/dashboard",
      label: "Dashboard",
      viewport: "desktop",
      x: 0,
      y: 0,
      w: 1280,
      h: 800,
    },
    {
      id: "s2",
      route: "/invoices",
      label: "Invoices",
      viewport: "phone",
      x: 1440,
      y: 0,
      w: 390,
      h: 844,
    },
  ],
};

test.describe.configure({ mode: "serial" });

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-home-blank-draft-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

interface SavedLayer {
  id: string;
  kind: string;
  name?: string;
  parent: string | null;
  box: { x: number; y: number; w: number; h: number };
  component?: string;
}
const saved = async (request: APIRequestContext): Promise<SavedLayer[]> =>
  (
    (await (
      await request.get(new URL("/api/draft-scene", baseUrl).toString())
    ).json()) as { scene?: { layers?: SavedLayer[] } | null }
  ).scene?.layers ?? [];

test.beforeEach(async ({ request }) => {
  const cleared = await request.put(
    new URL("/api/draft-scene", baseUrl).toString(),
    {
      data: { scene: { version: 1, layers: [] } },
      headers: { origin: new URL(baseUrl).origin },
    },
  );
  expect(cleared.ok(), await cleared.text()).toBe(true);
});

async function open(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, {
    timeout: 30_000,
  });
}

async function blankDraftFromHome(page: Page) {
  await page.keyboard.press("ControlOrMeta+Shift+KeyH");
  const home = page.getByRole("dialog", { name: "Home" });
  await expect(home).toBeVisible();
  await page.getByTestId("editor-home-start-blank").click();
  await expect(home).toHaveCount(0);
}

const drafts = (page: Page) => page.locator('[data-layer][data-kind="frame"]');

test("Home › Blank draft puts a draft frame on this canvas, kept in the project, with no launcher; ⌘Z takes it back", async ({
  page,
  request,
}, info) => {
  const launcher: string[] = [];
  page.on(
    "request",
    (r) =>
      new URL(r.url()).pathname === "/api/launcher" &&
      launcher.push(r.method()),
  );
  const popups: string[] = [];
  page.on("popup", (p) => popups.push(p.url()));
  await open(page);
  const url = page.url();

  await blankDraftFromHome(page);
  await expect(drafts(page)).toHaveCount(1);
  await expect
    .poll(async () => (await saved(request)).length, { timeout: 10_000 })
    .toBe(1);
  const [draft] = await saved(request);
  expect(draft).toMatchObject({
    kind: "frame",
    name: "Draft",
    parent: null,
    box: { w: 1280, h: 800 },
  });
  // Beside the screens, never over one: right of the rightmost (s2 ends at 1830).
  expect(draft!.box.x).toBeGreaterThanOrEqual(1830);
  expect(draft!.box.y).toBe(0);
  // On this canvas: no launcher started (no new port), no navigation, no popup.
  expect(launcher).toEqual([]);
  expect(popups).toEqual([]);
  expect(page.url()).toBe(url);
  await info.attach("blank-draft-on-canvas.png", {
    body: await page.screenshot({
      path: join(
        "test-results",
        "home-blank-draft-shots",
        "blank-draft-on-canvas.png",
      ),
    }),
    contentType: "image/png",
  });

  // One ⌘Z takes it back.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(drafts(page)).toHaveCount(0);
  await expect
    .poll(async () => (await saved(request)).length, { timeout: 10_000 })
    .toBe(0);
});

test("the draft takes the selected screen's size chip and takes a Library Button inside it", async ({
  page,
  request,
}, info) => {
  await open(page);
  // Focus the phone screen (its header, then F), as a person does before starting a draft beside it.
  await page
    .locator('[data-frame="s2"]')
    .getByTestId("editor-frame-header")
    .click({ position: { x: 30, y: 8 } });
  await expect(page.locator('[data-frame="s2"]')).toHaveAttribute(
    "data-selected",
    /.*/,
  );
  await page.keyboard.press("f");
  await blankDraftFromHome(page);
  await expect
    .poll(async () => (await saved(request)).length, { timeout: 10_000 })
    .toBe(1);
  const [draft] = await saved(request);
  expect(draft!.box).toMatchObject({ w: 390, h: 844 });

  await page.keyboard.press("ControlOrMeta+4");
  const card = page
    .getByTestId("editor-panel")
    .locator('[data-testid="library-card"][data-name="Button"]');
  await expect(card).toBeVisible({ timeout: 15_000 });
  const box = await drafts(page).first().boundingBox();
  if (!box) throw new Error("the draft is not on screen");
  const canvas = await page.getByTestId("editor-canvas").boundingBox();
  await card.dragTo(page.getByTestId("editor-canvas"), {
    targetPosition: {
      x: Math.round(box.x - canvas!.x + box.width / 2),
      y: Math.round(box.y - canvas!.y + box.height / 3),
    },
  });
  await expect(page.locator('[data-layer][data-kind="component"]')).toHaveCount(
    1,
  );
  await expect
    .poll(
      async () => (await saved(request)).find((l) => l.kind === "component"),
      { timeout: 10_000 },
    )
    .toMatchObject({ component: "Button", parent: draft!.id });
  await info.attach("blank-draft-with-button.png", {
    body: await page.screenshot({
      path: join(
        "test-results",
        "home-blank-draft-shots",
        "blank-draft-with-button.png",
      ),
    }),
    contentType: "image/png",
  });
});
