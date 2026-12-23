// Playwright project `editor-frame-status` (derived from this file, see e2e/projects.mjs): frame status in the frame
// (#560 FR-8; master doc › E04 Frames › "FR-8 Frame status") on examples/ledgerly, behind ?editor=2, INSPA_AGENT=fake:
//   1. a route whose component really throws (`TypeError: items is undefined`, written into the demo copy's
//      InvoiceTable.tsx before inspa starts) shows "This screen crashed" in the frame, with the message and the file and
//      line, and the header chip in danger; its neighbour stays live.
//   2. in Simple (a draft file), the crashed card is a plain sentence with no file path, message or stack.
//   3. through inspa's proxy (a demo copy without the Vite plugin): a route answering 302 → /login shows the sign-in
//      card and says so in the polite live region (SY-2), and Sign in in this frame lets the app through;
//   4. through the proxy: a compile error dims every frame and shows exactly one banner; fixing it brings them back.
//   5. through the proxy, with a dev server inspa attached to: stopping it turns a live frame into a snapshot ("Snapshot"
//      chip, said in the live region), and a frame waiting for a sign-in keeps its sign-in card.
// Not here yet (#560 is landing in parts): the no-white-frame pixel check at 100 ms.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { type AddressInfo, createServer } from "node:net";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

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
      viewport: "desktop",
      x: 1440,
      y: 0,
      w: 1280,
      h: 800,
    },
  ],
};
const FILE = "src/billing/InvoiceTable.tsx";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let line = 0;

// One inspa for the file; the Simple case runs last (see it).
test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-editor-frame-status-");
  seedWorkspace(app, WORKSPACE);
  // The Invoices table throws as it renders; the Dashboard doesn't use it.
  const lines = readFileSync(join(designDir(app), FILE), "utf8").split("\n");
  const at = lines.findIndex((l) => l.startsWith("export function InvoiceTable("));
  expect(at).toBeGreaterThanOrEqual(0);
  lines.splice(at + 1, 0, '  throw new TypeError("items is undefined");');
  line = at + 2;
  writeFileSync(join(designDir(app), FILE), lines.join("\n"));
  // Committed, so the design the agent's fix makes (Simple) has it too.
  execFileSync("git", ["commit", "-qam", "a table that throws", "--no-gpg-sign"], { cwd: app });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

const frame = (page: Page, id: string) => page.locator(`[data-frame="${id}"]`);

test("a route that throws says 'This screen crashed' in its frame, with the message and the file and line", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, {
    timeout: 30_000,
  });
  await page.keyboard.press("Shift+!");

  const card = frame(page, "s2").getByTestId("editor-frame-status-card");
  await expect(card).toHaveAttribute("data-status", "crashed", {
    timeout: 30_000,
  });
  await expect(card).toHaveAttribute("role", "alert");
  await expect(card.locator("b")).toHaveText("This screen crashed");
  const detail = card.getByTestId("editor-frame-status-detail");
  await expect(detail).toContainText("items is undefined");
  await expect(detail).toContainText(`InvoiceTable.tsx:${line}`);
  // AU-4 (#1193): one fix action, Ask to fix (Open file is not a fix).
  await expect(card.getByRole("button", { name: /fix/i })).toHaveCount(1);
  await expect(card.getByRole("button", { name: "Ask to fix" })).toBeVisible();
  const chip = frame(page, "s2").getByTestId("editor-frame-status");
  await expect(chip).toBeVisible();
  await expect(chip).toHaveClass(/v-chip--err/);
  // The neighbour is live: no card, no status chip.
  await expect(frame(page, "s1").getByTestId("editor-frame-status-card")).toHaveCount(0);
  await expect(frame(page, "s1").getByTestId("editor-frame-status")).toHaveCount(0);
  if (process.env.INSPA_SHOTS)
    await page.screenshot({
      path: join(process.env.INSPA_SHOTS, "frame-crashed.png"),
    });
});

// FR-8 loading (#560): while a frame's app is still loading, its body is the editor's paper, not the app's white,
// so a dark editor shows no white block at 100 ms. And engine's `frameUpdates.message` (`GET /api/config`, #851)
// shows once over the frames, only when the daemon sends it. These use the Dashboard (s1), which doesn't crash.
const body = (page: Page, id: string) => page.locator(`[data-frame="${id}"] [data-testid="editor-frame-body"]`);
const bg = (page: Page, id: string) => body(page, id).evaluate((el) => getComputedStyle(el).backgroundColor);
const WHITE = "rgb(255, 255, 255)";

for (const scheme of ["dark", "light"] as const) {
  test(`${scheme}: a frame still loading is paper, not white, at 100 ms and under the skeleton; white once the app is in`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1920, height: 1080 });
    // Hold every frame's page (a document request from an iframe) until the test lets it go.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.context().route("**/*", async (route: Route) => {
      const req = route.request();
      if (req.resourceType() === "document" && req.frame() !== page.mainFrame()) await held;
      await route.fallback();
    });
    await page.goto(new URL("/?editor=2", baseUrl).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
    await page.keyboard.press("Shift+!");
    await expect(body(page, "s1")).toHaveAttribute("data-detail", "live", { timeout: 10_000 });
    await page.waitForTimeout(100);
    const paper = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.background = "var(--paper)";
      document.body.append(probe);
      const c = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return c;
    });
    const shape = await body(page, "s1").evaluate((el) =>
      Array.from(el.children)
        .map((c) => `${c.tagName}.${c.className}${c.hasAttribute("data-loaded") ? "[loaded]" : ""}`)
        .join(" "),
    );
    expect(await bg(page, "s1"), shape).toBe(paper);
    if (scheme === "dark") expect(await bg(page, "s1")).not.toBe(WHITE);
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, `frame-loading-100ms-${scheme}.png`) });
    // Still loading at 400 ms: still paper. With no snapshot tile the skeleton shows from 300 ms, on the same ground.
    await page.waitForTimeout(300);
    expect(await bg(page, "s1")).toBe(paper);
    const skel = body(page, "s1").getByTestId("editor-frame-skeleton");
    if (await body(page, "s1").locator(".ed-snap").count()) await expect(skel).toHaveCount(0);
    else expect(await skel.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(paper);
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, `frame-loading-skeleton-${scheme}.png`) });
    release();
    await expect(body(page, "s1").locator("iframe.ed-app")).toHaveAttribute("data-loaded", "", { timeout: 30_000 });
    await expect.poll(() => bg(page, "s1"), { timeout: 5_000 }).toBe(WHITE);
    await page.context().unrouteAll({ behavior: "ignoreErrors" });
  });
}

test("frameUpdates.message from /api/config shows once over the frames; without it nothing shows", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  // A normal dev server: the field is absent, so nothing is said.
  await page.waitForTimeout(500);
  await expect(page.getByTestId("editor-frame-updates")).toHaveCount(0);

  const message = "Your edits show in the frames after the preview is deployed again.";
  await page.route("**/api/config", async (route) => {
    const res = await route.fetch();
    const json = (await res.json()) as Record<string, unknown>;
    await route.fulfill({ response: res, json: { ...json, frameUpdates: { via: "redeploy", preview: "https://preview.invalid", message } } });
  });
  await page.reload();
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
  const note = page.getByTestId("editor-frame-updates");
  await expect(note).toHaveCount(1);
  await expect(note).toHaveText(message);
  await expect(note).toHaveAttribute("role", "status");
  // Said once for the project, not in each frame.
  await expect(page.locator('[data-frame] [data-testid="editor-frame-updates"]')).toHaveCount(0);
  if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "frame-updates.png") });
});

// Last: on a draft file a crash also starts the agent's one fix by itself (E04 FR-8 Simple column), which may write
// to the demo copy.
test("in Simple (a draft file) the crashed card is a plain sentence: no file path, no message, no stack", async ({ page }) => {
  test.setTimeout(90_000);
  // A canvas with no repo linked is shown as a draft file: depth follows the file (Simple; #722, GET /api/drafts/file).
  await page.route("**/api/drafts/file", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ repoLinked: false }),
    }),
  );
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.getByTestId("editor-frame")).toHaveCount(2, {
    timeout: 30_000,
  });
  // The depth arrives from GET /api/drafts/file after the first paint: wait until the editor shows a draft.
  await expect(page.getByTestId("editor-make-real")).toHaveText("Make it real", { timeout: 15_000 });
  await page.keyboard.press("Shift+!");

  const card = frame(page, "s2").getByTestId("editor-frame-status-card");
  await expect(card).toHaveAttribute("data-status", "crashed", {
    timeout: 30_000,
  });
  await expect(card.locator("b")).toHaveText("This screen ran into a problem");
  await expect(card.getByTestId("editor-frame-status-detail")).toHaveCount(0);
  const text = await card.innerText();
  expect(text).not.toContain("InvoiceTable");
  expect(text).not.toMatch(/\.tsx|:\d+\b/);
  expect(text).not.toContain("items is undefined");
  // AU-4 (#1193): one fix action, Ask to fix. It comes once the agent's own fix has run and had its 6 s to bring the page
  // back (hostFrameFix.ts), and that fix is a design's first change, so the design is made first.
  await expect(card.getByRole("button", { name: /fix/i })).toHaveCount(1, { timeout: 40_000 });
  await expect(card.getByRole("button", { name: "Ask to fix" })).toBeVisible();
  await expect(frame(page, "s1").getByTestId("editor-frame-status-card")).toHaveCount(0);
  if (process.env.INSPA_SHOTS)
    await page.screenshot({
      path: join(process.env.INSPA_SHOTS, "frame-crashed-simple.png"),
    });
});

// Sign-in and build broken come from what the daemon's proxy sees of the app (packages/cli/src/frame-status.ts): a
// page navigation answered with a redirect to a sign-in route, and the dev server's hot-reload error. So this block
// runs its own demo copy without the Inspa Vite plugin, which inspa then opens through its proxy (zero config), with
// a dev-only `/account` route that answers 302 → /login.
test.describe("through the proxy", () => {
  const PROXY_WORKSPACE = {
    schemaVersion: 2,
    screens: [
      { id: "p1", route: "/dashboard", label: "Dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "p2", route: "/account", label: "Account", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
    ],
  };
  const SIGN_IN_WALL = `function signInWall(): Plugin {
  const wall: Connect.NextHandleFunction = (req, res, next) => {
    if ((req.url ?? "").split("?")[0] !== "/account") return next();
    res.statusCode = 302;
    res.setHeader("Location", "/login?next=%2Faccount");
    res.end();
  };
  return { name: "sign-in-wall", configureServer: (server) => void server.middlewares.use(wall) };
}
`;
  let papp = "";
  let pinspa: ChildProcess | undefined;
  let pvite: ChildProcess | undefined;
  let pbase = "";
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
    papp = makeDemoCopy(".e2e-editor-frame-status-proxy-");
    seedWorkspace(papp, PROXY_WORKSPACE);
    const configFile = join(papp, "vite.config.ts");
    let config = readFileSync(configFile, "utf8");
    // No Inspa plugin: inspa opens the app through its proxy (packages/cli/src/app-proxy.ts, rule 3).
    config = config.replace(/^import inspa from "@inspa\/vite-plugin";\n/m, "");
    config = config.replace(/inspa\(\{[^\n]*?\}\), /, "signInWall(), ");
    config = config.replace("export default defineConfig(", `${SIGN_IN_WALL}\nexport default defineConfig(`);
    expect(config).not.toContain("@inspa/vite-plugin");
    expect(config).toContain("plugins: [react(), signInWall(), invoicesApi()]");
    writeFileSync(configFile, config);
    // The dev server runs before inspa, so inspa attaches to it and leaves it running (a dev server inspa started
    // itself takes inspa down with it): stopping it is then the app stopping, which the last test does.
    pvite = spawn(
      process.execPath,
      [join(product, "node_modules", "vite", "bin", "vite.js"), "--host", "127.0.0.1", "--port", String(await freePort()), "--strictPort"],
      {
        cwd: papp,
        env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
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
      pvite!.stdout!.on("data", on);
      pvite!.stderr!.on("data", on);
    });
    const started = await startInspa(papp);
    pinspa = started.child;
    pbase = started.url;
    expect(started.log(), "the app should be opened through inspa's proxy").not.toMatch(/Opening your app directly/);
  });

  test.afterAll(async () => {
    if (pinspa) await killTree(pinspa);
    if (pvite && pvite.exitCode === null) await killTree(pvite);
    if (papp) await removeDir(papp);
  });

  const open = async (page: Page) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(new URL("/?editor=2", pbase).toString());
    await expect(page.getByTestId("editor-frame")).toHaveCount(2, { timeout: 30_000 });
    await page.keyboard.press("Shift+!");
  };

  test("a route answering 302 → /login shows the sign-in card, says so politely, and Sign in in this frame lets the app through", async ({ page }) => {
    await open(page);
    const card = frame(page, "p2").getByTestId("editor-frame-status-card");
    await expect(card).toHaveAttribute("data-status", "sign-in", { timeout: 30_000 });
    await expect(card.locator("b")).toHaveText("This page needs a sign-in");
    await expect(card).toContainText("Sign in once here; inspa keeps the session for this project only.");
    await expect(frame(page, "p2").getByTestId("editor-frame-status")).toHaveText("Sign in");
    // SY-2: the change is said in a polite live region.
    const live = frame(page, "p2").getByTestId("editor-frame-status-live");
    await expect(live).toHaveAttribute("aria-live", "polite");
    await expect(live).toHaveText("Account needs a sign-in");
    // The neighbour isn't behind a sign-in.
    await expect(frame(page, "p1").getByTestId("editor-frame-status-card")).toHaveCount(0);
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "frame-sign-in.png") });

    await card.getByRole("button", { name: "Sign in in this frame" }).click();
    await expect(frame(page, "p2").getByTestId("editor-frame-status-card")).toHaveCount(0);
    await expect(frame(page, "p2").getByTestId("editor-frame-status")).toHaveCount(0);
    // It stays away through the next status reads (the host reads them every 3 s).
    await page.waitForTimeout(4_000);
    await expect(frame(page, "p2").getByTestId("editor-frame-status-card")).toHaveCount(0);
  });

  // #1728 (E12 SF-6, E04 FR-8): one SF-6 banner, first in priority, "Build broken · <kind> in <file>:<line>" with Show
  // and Fix it; every frame dims to 40%; the island says Build broken, not Running.
  test("a compile error dims every frame and shows exactly one Build broken banner with Show and Fix it; fixing it brings them back", async ({ page }) => {
    await open(page);
    const banner = page.locator('[data-testid="editor-banner"][data-kind="build"]');
    const pill = page.getByTestId("editor-app-state").locator(".ed-status-l");
    await expect(banner).toHaveCount(0);
    await expect(pill).toHaveCount(0, { timeout: 30_000 });
    // A syntax error in a module every frame loads (the app's root).
    const file = join(papp, "src/App.tsx");
    const good = readFileSync(file, "utf8");
    try {
      writeFileSync(file, `${good}\nexport const broken = ;\n`);
      await expect(banner).toHaveCount(1, { timeout: 30_000 });
      await expect(banner).toHaveAttribute("role", "alert");
      await expect(banner).toContainText(/^Build broken · SyntaxError in App\.tsx:\d+/);
      // Exactly one banner: no second build banner, no quiet line beside it.
      await expect(page.locator('[data-testid="editor-banner"]')).toHaveCount(1);
      await expect(page.getByTestId("editor-build-banner")).toHaveCount(0);
      // The island says Build broken, not Running.
      await expect(pill).toHaveText("Build broken");
      for (const id of ["p1", "p2"]) {
        await expect(frame(page, id).getByTestId("editor-frame-body")).toHaveClass(/v-frame--dim/);
        // Frames don't repeat it: no card about the build in any frame.
        await expect(frame(page, id).locator('[data-testid="editor-frame-status-card"][data-status="crashed"]')).toHaveCount(0);
      }
      if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "frame-build-broken.png") });
      // Show: the whole error under the banner, with the file and line.
      const show = banner.getByTestId("editor-build-show");
      await expect(show).toHaveText("Show");
      await show.click();
      const detail = page.getByTestId("editor-build-detail");
      await expect(detail).toBeVisible();
      await expect(show).toHaveAttribute("aria-expanded", "true");
      await expect(detail).toContainText(/src\/App\.tsx:\d+/);
      if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "frame-build-broken-show.png") });
      await show.click();
      await expect(detail).toHaveCount(0);
      // Fix it: the error and its file and line go into the composer, for the person to read and send.
      await banner.getByTestId("editor-build-fix").click();
      const input = page.getByTestId("composer-input");
      await expect(input).toBeFocused();
      await expect(input).toHaveValue(/Fix the build error in src\/App\.tsx:\d+/);
      if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "frame-build-broken-fix.png") });
      await input.fill("");
    } finally {
      writeFileSync(file, good);
    }
    await expect(banner).toHaveCount(0, { timeout: 30_000 });
    await expect(pill).toHaveCount(0);
    for (const id of ["p1", "p2"]) await expect(frame(page, id).getByTestId("editor-frame-body")).not.toHaveClass(/v-frame--dim/);
  });

  // Last: it stops the app's dev server.
  test("stopping the app turns a live frame into a snapshot, said in the header and the live region", async ({ page }) => {
    await open(page);
    await expect(frame(page, "p1").getByTestId("editor-frame-body")).not.toHaveClass(/v-frame--snap/);
    await expect(frame(page, "p2").getByTestId("editor-frame-status-card")).toHaveAttribute("data-status", "sign-in", { timeout: 30_000 });
    await killTree(pvite!);
    await expect(frame(page, "p1").getByTestId("editor-frame-body")).toHaveClass(/v-frame--snap/, { timeout: 30_000 });
    // "Snapshot", with its age when the frame has a canvas shot ("Snapshot · 2 min").
    await expect(frame(page, "p1").getByTestId("editor-frame-status")).toHaveText(/^Snapshot( · .+)?$/);
    await expect(frame(page, "p1").getByTestId("editor-frame-status-live")).toHaveText("Dashboard shows a snapshot");
    // A frame waiting for a sign-in keeps it (packages/cli/src/frame-status.ts): it still needs one when the app is back.
    await expect(frame(page, "p2").getByTestId("editor-frame-status-card")).toHaveAttribute("data-status", "sign-in");
    if (process.env.INSPA_SHOTS) await page.screenshot({ path: join(process.env.INSPA_SHOTS, "frame-snapshot.png") });
  });
});
