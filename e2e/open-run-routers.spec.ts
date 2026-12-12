// Prompt with nothing selected on every router (OP-6, #1453), the way SR-9 proved "screens are routes"
// (screen-routers.spec.ts). With the fake agent, against a real `inspa` on a copy of each app:
// - e2e/fixtures/react-router-app (react-router 7, JSX routes; OP-4's own case, #1387, folded in from
//   open-run-pages.spec.ts): its list page is Projects, so "make the projects table header bold" plans
//   src/screens/ProjectsPage.tsx, the page SR-1 resolves for /projects (not ProjectPage.tsx, the detail page);
// - examples/ledgerly (links-only: no router config, the sidebar's links are the routes): "make the invoices table
//   header bold" plans src/billing/InvoicesPage.tsx;
// - e2e/fixtures/no-router-app (no router and no links: route discovery finds nothing): the same prompt plans
//   src/Invoices.tsx, the entry's component the prompt names (OP-1 AC3).
// On each, the plan (`POST /api/edit-plan`, the run's plan step alone) names that one file, the run
// (`POST /api/edit`) says the same plan and changes that file and nothing else (git status); "add a footer to every
// screen" plans the shared shell (the layout route; on Ledgerly and the no-router app the component the entry
// renders, src/App.tsx) and changes only it. Next App, Next Pages and TanStack get the same two cases in
// screen-routers.spec.ts, on the servers that spec already starts (two `next dev` side by side cross-wire, #1381).
// The no-router app in the editor: the first open is never blank (one frame, the app), a prompt with nothing selected
// from the composer runs and lands, editing only src/Invoices.tsx; and with no screen on the canvas, the canvas shows
// E03 SH-6's no-routes card, "No screens found in …" with its three ways in (audit #1417 had no app to check it on).
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { demo, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

interface Fixture {
  name: string;
  /** The app to copy. */
  source: string;
  /** What /api/routes reports as `router`. */
  router: string;
  /** The routes the canvas shows (the open target's `visible`). */
  visible: string[];
  /** The prompt aimed at one page, with nothing selected. */
  prompt: string;
  /** The file that page's plan names, project-relative, and its screen (none on an app with no routes). */
  page: string;
  screen?: string;
  /** The shared shell "every screen" plans. */
  shell: string;
}

const FIXTURES: Fixture[] = [
  {
    name: "react-router-app",
    source: join(product, "e2e", "fixtures", "react-router-app"),
    router: "react-router",
    visible: ["/", "/projects"],
    prompt: "make the projects table header bold",
    page: "src/screens/ProjectsPage.tsx",
    screen: "/projects",
    shell: "src/layout/Layout.tsx",
  },
  {
    name: "ledgerly",
    source: demo,
    router: "links",
    visible: ["/dashboard", "/invoices"],
    prompt: "make the invoices table header bold",
    page: "src/billing/InvoicesPage.tsx",
    screen: "/invoices",
    shell: "src/App.tsx",
  },
  {
    name: "no-router-app",
    source: join(product, "e2e", "fixtures", "no-router-app"),
    router: "none",
    visible: ["/"],
    prompt: "make the invoices table header bold",
    page: "src/Invoices.tsx",
    shell: "src/App.tsx",
  },
];

interface Reply {
  files: string[];
  message?: string;
}

interface PlanReply {
  plan: { files: string[]; open: { items: Array<{ file: string; screen?: string }> } };
}

/** The dev server's own caches are not the run's. */
const own = (f: string) => !/^(?:\.inspa|node_modules|\.next)\//.test(f);

// One worker, in order: one `inspa` per fixture for all its cases (CI time flat), and the no-routes card's empty canvas
// comes after the editor case that needs the app's frame.
test.describe.configure({ mode: "default" });

for (const fx of FIXTURES) {
  test.describe(fx.name, () => {
    let app = "";
    let inspa: ChildProcess | undefined;
    let baseUrl = "";

    test.beforeAll(async () => {
      test.setTimeout(120_000);
      app = makeDemoCopy(`.e2e-open-run-${fx.name}-`, fx.source);
      const started = await startInspa(app);
      inspa = started.child;
      baseUrl = started.url;
    });

    test.afterAll(async () => {
      if (inspa) await killTree(inspa);
      if (app) await removeDir(app);
    });

    const git = (...args: string[]) => execFileSync("git", args, { cwd: app, stdio: "pipe" }).toString();
    /** The files changed since the baseline, from git (tracked and untracked, whole project). */
    const changed = () =>
      git("status", "--porcelain", "--untracked-files=all")
        .split("\n")
        .filter(Boolean)
        .map((l) => l.slice(3))
        .filter(own)
        .sort();

    /** Plan, then run, one prompt with nothing selected; returns the plan's items and the run's reply. */
    async function openRun(request: import("@playwright/test").APIRequestContext, prompt: string) {
      const headers = { origin: new URL(baseUrl).origin };
      const data = { prompt, target: { kind: "open", visible: fx.visible } };
      const planned = await request.post(new URL("/api/edit-plan", baseUrl).toString(), { headers, data, timeout: 60_000 });
      expect(planned.status(), await planned.text()).toBe(200);
      const plan = ((await planned.json()) as PlanReply).plan;
      const ran = await request.post(new URL("/api/edit", baseUrl).toString(), { headers, data, timeout: 90_000 });
      expect(ran.status(), await ran.text()).toBe(200);
      return { plan, reply: (await ran.json()) as Reply };
    }

    test(`route discovery reads it as ${fx.router}`, async ({ request }) => {
      const res = await request.get(new URL("/api/routes", baseUrl).toString(), { headers: { origin: new URL(baseUrl).origin } });
      expect(res.status()).toBe(200);
      const body = (await res.json()) as { router: string; routes: Array<{ path: string }> };
      expect(body.router).toBe(fx.router);
      if (fx.screen) expect(body.routes.map((r) => r.path)).toContain(fx.screen);
      else expect(body.routes).toEqual([]);
    });

    test(`nothing selected: '${fx.prompt}' plans and edits only ${fx.page}`, async ({ request }) => {
      test.setTimeout(120_000);
      const { plan, reply } = await openRun(request, fx.prompt);
      expect(plan.open.items).toEqual([expect.objectContaining({ file: fx.page, ...(fx.screen ? { screen: fx.screen } : {}) })]);
      if (!fx.screen) expect(plan.open.items[0]!.screen).toBeUndefined();
      expect(reply.files.filter(own)).toEqual([fx.page]);
      expect(reply.message ?? "").toContain(`plan: ${fx.page}${fx.screen ? ` (${fx.screen})` : ""}`);
      expect(changed()).toEqual([fx.page]);
      expect(git("diff", "--", fx.page)).toContain(`+// FakeAgent open run: ${fx.prompt}`);
      git("checkout", "--", ".");
    });

    test(`nothing selected: 'add a footer to every screen' plans and edits only the shell, ${fx.shell}`, async ({ request }) => {
      test.setTimeout(120_000);
      const { plan, reply } = await openRun(request, "add a footer to every screen");
      expect(plan.open.items).toEqual([expect.objectContaining({ file: fx.shell })]);
      // An app with routes says the shell is for every screen; one with none has no screens to name.
      if (fx.screen) {
        expect(plan.open.items[0]!.screen).toBe("*");
        expect(reply.message ?? "").toContain("every screen");
      }
      expect(reply.files.filter(own)).toEqual([fx.shell]);
      expect(changed()).toEqual([fx.shell]);
      expect(git("diff", "--", fx.shell)).toContain("+// FakeAgent open run: add a footer to every screen");
      git("checkout", "--", ".");
    });

    if (fx.name !== "no-router-app") return;

    test("in the editor: one frame for the app, and a prompt with nothing selected lands on src/Invoices.tsx (OP-1 AC3)", async ({ page }, info) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
      await page.goto(baseUrl);
      // Never a blank window: the app's one screen loads in a frame.
      await expect(page.getByTestId("editor-frame")).toHaveCount(1, { timeout: 30_000 });
      await expect(page.locator("iframe.ed-app").first()).toHaveAttribute("data-loaded", "", { timeout: 90_000 });
      await expect(page.frameLocator("iframe.ed-app").first().getByRole("heading", { level: 1, name: "Tally" })).toBeVisible({ timeout: 60_000 });
      // SH-6 (#1543): the first open of an app with no routes says so over its one screen; closed, it stays away.
      await expect(page.getByTestId("editor-canvas-empty")).toHaveAttribute("data-card", "no-routes");
      await page.getByTestId("editor-canvas-empty-close").click();
      await expect(page.getByTestId("editor-canvas-empty")).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+k");
      await expect(page.getByTestId("composer-target")).toHaveCount(0);
      await expect(page.getByTestId("composer-input")).toHaveAttribute("placeholder", "Describe a change, the agent finds where");
      await page.keyboard.type("Make the invoices table header bold");
      const edit = page.waitForRequest((r) => r.url().endsWith("/api/edit") && r.method() === "POST");
      await page.keyboard.press("Enter");
      const body = (await edit).postDataJSON() as { selection?: unknown; target?: { kind: string } };
      expect(body.selection).toBeUndefined();
      expect(body.target?.kind).toBe("open");
      const stack = page.getByTestId("runs-stack");
      await expect(stack.getByTestId("run-card").first()).toBeVisible({ timeout: 2000 });
      await expect(stack).toHaveAttribute("data-landed", /[1-9]/, { timeout: 60_000 });
      await expect(stack).not.toHaveAttribute("data-failed", "1");
      await expect(page.getByTestId("run-failure")).toHaveCount(0);
      expect(changed()).toEqual(["src/Invoices.tsx"]);
      await page.screenshot({ path: info.outputPath("no-router-1-open-run-landed.png") });
      git("checkout", "--", ".");
    });

    test("in the editor: with no screen on the canvas, the no-routes card (E03 SH-6)", async ({ page }, info) => {
      test.setTimeout(120_000);
      // The saved canvas holds no screen (the frame was removed): the canvas says so and offers its ways in.
      seedWorkspace(app, { schemaVersion: 2, screens: [] });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript(() => localStorage.setItem("inspa.editor.welcomed", "1"));
      await page.goto(baseUrl);
      const card = page.getByTestId("editor-canvas-empty");
      await expect(card).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("editor-frame")).toHaveCount(0);
      await expect(card).toContainText(/No screens found in /);
      // Its three ways in (the words V3-02 design 8 gives them).
      for (const name of ["Add a preview URL", "Draw on the canvas", "Point at a route"]) await expect(card.getByRole("button", { name })).toBeVisible();
      // Centred on the canvas, never a blank window.
      const box = (await card.boundingBox())!;
      expect(Math.abs(box.x + box.width / 2 - 720)).toBeLessThan(80);
      await page.screenshot({ path: info.outputPath("no-router-2-no-routes-card.png") });
    });
  });
}
