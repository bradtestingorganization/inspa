// Screens are routes on every router SR-1 resolves (SR-9, #1347), not only react-router (screen-edit.spec.ts, SR-7).
// Three fixtures, each with a Sidebar shell on every screen and an Invoices page with a table:
// - e2e/fixtures/next-app-routes: Next App Router, app/layout.tsx + app/**/page.tsx;
// - e2e/fixtures/next-pages-routes: Next Pages Router, pages/_app.tsx + pages/*.tsx;
// - e2e/fixtures/tanstack-router-routes: TanStack Router file routes, src/routes/__root.tsx + src/routes/*.tsx.
// On each, with the fake agent: route discovery finds the Invoices page, and "Overdue rows louder" aimed at the
// Invoices screen changes that page file and nothing else (git diff names one file), even when the request's
// own-files hint names the shell too; a click on the Invoices screen's blank area selects the screen, and ⌘-click on
// the Sidebar selects it "on every screen". With nothing selected (OP-4, #1387), "make the invoices table header bold"
// plans and changes that page file alone, and "add a footer to every screen" plans and changes the shell's first file
// (the layout, `_app` or root route) alone (OP-6, #1453; the other routers are in open-run-routers.spec.ts). Next and TanStack run for real (root devDependencies, the versions the
// compat fixtures use). A fixture where a case fails has a bug ticket and runs that case as `test.fail` (AC3).
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, openDesign, product, removeDir, seedWorkspace, startInspa } from "./helpers";

interface Fixture {
  name: string;
  /** A known failure of this fixture's UI case, by its bug ticket: the case still runs, as `test.fail` (AC3). */
  uiBug?: string;
  /** What /api/routes reports as `router`. */
  router: string;
  /** The Invoices page file, project-relative. */
  page: string;
  /** The shell every screen shares (the layout, `_app` or root route) and its Sidebar. */
  shell: string[];
}

export const FIXTURES: Fixture[] = [
  { name: "next-app-routes", router: "file-routes", page: "app/invoices/page.tsx", shell: ["app/layout.tsx", "components/Sidebar.tsx"] },
  { name: "next-pages-routes", router: "file-routes", page: "pages/invoices.tsx", shell: ["pages/_app.tsx", "components/Sidebar.tsx"] },
  {
    name: "tanstack-router-routes",
    router: "file-routes",
    page: "src/routes/invoices.tsx",
    shell: ["src/routes/__root.tsx", "src/components/Sidebar.tsx", "src/routeTree.gen.ts"],
  },
];

/** Two screens, Home and Invoices, side by side (as editor-shell-select.spec.ts on Ledgerly). */
const WORKSPACE = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/", label: "Home", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices", label: "Invoices", viewport: "desktop", x: 1440, y: 0, w: 1280, h: 800 },
  ],
  flows: [],
};
const appFrame = (page: Page) => page.locator('[data-frame="s2"] iframe.ed-app');
const appDoc = (page: Page) => page.frameLocator('[data-frame="s2"] iframe.ed-app');

async function open(page: Page, baseUrl: string) {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
      localStorage.removeItem("inspa:last-selection");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(baseUrl);
  for (const id of ["s1", "s2"]) await expect(page.locator(`[data-frame="${id}"] iframe.ed-app`)).toHaveAttribute("data-loaded", "", { timeout: 90_000 });
  await expect(appDoc(page).getByRole("heading", { level: 1, name: "Invoices" })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-boxes", /[1-9]/, { timeout: 60_000 });
  // Both frames reported their page's sources: the shell (layout / _app / root route and the Sidebar) is known.
  await expect(page.getByTestId("editor-overlay")).toHaveAttribute("data-shell", /[1-9]/, { timeout: 30_000 });
  // The camera's first fit may still be easing: wait until the Invoices frame stops moving.
  await settle(page);
}

/** A screen point on `selector`'s element in the Invoices frame where the element itself is the topmost thing. */
async function blankOf(page: Page, selector: string): Promise<{ x: number; y: number }> {
  const f = await appFrame(page).evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const p = await appDoc(page)
    .locator(selector)
    .first()
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      const bottom = Math.min(b.bottom, window.innerHeight);
      for (let y = bottom - 60; y > b.top; y -= 8)
        for (let x = b.left + 24; x < b.right; x += 24) if (el.ownerDocument.elementFromPoint(x, y) === el) return { x, y };
      throw new Error(`no blank point on ${el.tagName}`);
    });
  return { x: f.x + p.x * f.k, y: f.y + p.y * f.k };
}

/** The camera may ease after a selection: wait until the Invoices frame stops moving. */
async function settle(page: Page) {
  await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
  // Two painted frames apart, in the page itself: a frame that is still moving moves between them, whatever the CPU.
  await expect
    .poll(() =>
      appFrame(page).evaluate(
        (el) =>
          new Promise<number>((done) => {
            const a = el.getBoundingClientRect();
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                const b = el.getBoundingClientRect();
                done(Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.width - b.width));
              }),
            );
          }),
      ),
    )
    .toBeLessThan(0.5);
}

async function clickAt(page: Page, p: { x: number; y: number }, meta = false) {
  await page.mouse.move(p.x, p.y);
  if (meta) await page.keyboard.down("ControlOrMeta");
  await page.mouse.down();
  await page.mouse.up();
  if (meta) await page.keyboard.up("ControlOrMeta");
}

interface Reply {
  files: string[];
  message?: string;
}

for (const fx of FIXTURES) {
  test.describe(fx.name, () => {
    let app = "";
    let inspa: ChildProcess | undefined;
    let baseUrl = "";

    test.beforeAll(async () => {
      test.setTimeout(120_000);
      app = makeDemoCopy(`.e2e-${fx.name}-`, join(product, "e2e", "fixtures", fx.name));
      seedWorkspace(app, WORKSPACE);
      const started = await startInspa(app);
      inspa = started.child;
      baseUrl = await openDesign(started.url);
    });

    test.afterAll(async () => {
      if (inspa) await killTree(inspa);
      if (app) await removeDir(app);
    });

    const git = (...args: string[]) => execFileSync("git", args, { cwd: designDir(app), stdio: "pipe" }).toString();
    /** The files the run changed since the baseline, from git (tracked and untracked, whole project). */
    const changed = () =>
      git("status", "--porcelain", "--untracked-files=all")
        .split("\n")
        .filter(Boolean)
        .map((l) => l.slice(3))
        // The dev server's own caches (Vite's prebundle, Next's build dir) are not the run's.
        .filter((f) => !/^(?:\.inspa|node_modules|\.next)\//.test(f) && f !== "next-env.d.ts")
        .sort();

    test("route discovery finds the Invoices page", async ({ request }) => {
      const res = await request.get(new URL("/api/routes", baseUrl).toString(), { headers: { origin: new URL(baseUrl).origin } });
      expect(res.status()).toBe(200);
      const body = (await res.json()) as { router: string; routes: Array<{ path: string; file: string; page?: { file: string } }> };
      expect(body.router).toBe(fx.router);
      const invoices = body.routes.find((r) => r.path === "/invoices");
      expect(invoices, JSON.stringify(body.routes)).toBeTruthy();
      expect(invoices!.page?.file ?? invoices!.file).toBe(fx.page);
    });

    test("a prompt on the Invoices screen edits only its page file", async ({ request }) => {
      test.setTimeout(120_000);
      const headers = { origin: new URL(baseUrl).origin };
      const res = await request.post(new URL("/api/edit", baseUrl).toString(), {
        headers,
        data: { prompt: "Overdue rows louder", screen: { route: "/invoices", own: [fx.page, ...fx.shell] } },
        timeout: 90_000,
      });
      expect(res.status(), await res.text()).toBe(200);
      const reply = (await res.json()) as Reply;
      expect(reply.files).toEqual([fx.page]);
      expect(changed()).toEqual([fx.page]);
      expect(git("diff", "--name-only").trim().split("\n")).toEqual([fx.page]);
      expect(git("diff", "--", fx.page)).toContain('data-inspa-edit="a"');
      git("checkout", "--", ".");
    });

    test("nothing selected: 'make the invoices table header bold' plans and edits only the Invoices page (OP-4, #1387)", async ({ request }) => {
      test.setTimeout(120_000);
      const res = await request.post(new URL("/api/edit", baseUrl).toString(), {
        headers: { origin: new URL(baseUrl).origin },
        data: { prompt: "make the invoices table header bold", target: { kind: "open", visible: ["/invoices"] } },
        timeout: 90_000,
      });
      expect(res.status(), await res.text()).toBe(200);
      const reply = (await res.json()) as Reply;
      expect(reply.files.filter((f) => !/^(?:\.inspa|node_modules|\.next)\//.test(f))).toEqual([fx.page]);
      expect(changed()).toEqual([fx.page]);
      expect(git("diff", "--", fx.page)).toContain("+// FakeAgent open run: make the invoices table header bold");
      git("checkout", "--", ".");
    });

    test("nothing selected: 'add a footer to every screen' plans and edits only the shared shell (OP-6, #1453)", async ({ request }) => {
      test.setTimeout(120_000);
      const res = await request.post(new URL("/api/edit", baseUrl).toString(), {
        headers: { origin: new URL(baseUrl).origin },
        data: { prompt: "add a footer to every screen", target: { kind: "open", visible: ["/", "/invoices"] } },
        timeout: 90_000,
      });
      expect(res.status(), await res.text()).toBe(200);
      const reply = (await res.json()) as Reply;
      // The layout, `_app` or root route: the file every screen renders through (never a generated route tree).
      expect(reply.files.filter((f) => !/^(?:\.inspa|node_modules|\.next)\//.test(f))).toEqual([fx.shell[0]]);
      expect(reply.message ?? "").toContain(`plan: ${fx.shell[0]} (every screen)`);
      expect(changed()).toEqual([fx.shell[0]]);
      expect(git("diff", "--", fx.shell[0]!)).toContain("+// FakeAgent open run: add a footer to every screen");
      git("checkout", "--", ".");
    });

    test("a click on the Invoices screen's blank area selects the screen; ⌘-click on the Sidebar is 'on every screen'", async ({ page }, info) => {
      test.setTimeout(180_000);
      // Never skipped: a known failure runs and is expected to fail, so the fix turns it red until this goes.
      test.fail(!!fx.uiBug, fx.uiBug);
      await open(page, baseUrl);
      await clickAt(page, await blankOf(page, "main"));
      await expect(page.getByTestId("editor-sel")).toHaveCount(0);
      await expect(page.locator('.ed-fr[data-frame="s2"]')).toHaveAttribute("data-selected", "");
      await expect(page.getByTestId("composer-target")).toHaveText("Invoices");
      await page.screenshot({ path: info.outputPath(`${fx.name}-1-blank-selects-screen.png`) });
      await settle(page);
      await clickAt(page, await blankOf(page, 'nav[aria-label="Main"]'), true);
      await expect(page.getByTestId("editor-sel")).toHaveCount(1);
      await expect(page.getByTestId("editor-selbar-tag")).toHaveText("Sidebar · on every screen");
      await expect(page.getByTestId("composer-target")).not.toHaveText("Invoices");
      await page.screenshot({ path: info.outputPath(`${fx.name}-2-cmd-click-sidebar.png`) });
    });
  });
}
