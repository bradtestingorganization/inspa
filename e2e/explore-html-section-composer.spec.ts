// The composer's ×3 on a shared HTML section (DX-14, #1601 left item 1; master doc › C07-HtmlCss: the composer with a
// `site-header` chip and ×3, PF-Explore). On a copy of the built-in html-css template with INSPA_AGENT=fake:
//   1. Screens › Shared sections › site-header selects the section (chip `<site-header>`).
//   2. ×3 on, a prompt, Enter: the composer asks `POST /api/explore-drafts` for three takes of the section's own file
//      (`parent: { route, file: components/site-header.html }`), not `/api/variants` for page options.
//   3. Three explore frames (site-header-a, -b, -c) land on the canvas, each take is HTML (A.html), the toast says once
//      how many pages the pick changes ("all 2 pages"), and no project file changed before a pick.
import type { ChildProcess } from "node:child_process";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { git, killTree, makeDemoCopy, product, removeDir, seedWorkspace, startInspa } from "./helpers";

const TEMPLATE = path.join(product, "templates", "html-css");
const SECTION = "components/site-header.html";

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";

test.beforeAll(async () => {
  test.setTimeout(180_000);
  app = makeDemoCopy(".e2e-explore-html-section-composer-", TEMPLATE);
  seedWorkspace(app, {
    schemaVersion: 2,
    screens: [
      { id: "s1", route: "/", label: "Home", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "s2", route: "/pricing.html", label: "Pricing", viewport: "desktop", x: 1360, y: 0, w: 1280, h: 800 },
    ],
  });
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
});

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    try {
      localStorage.setItem("inspa.editor.welcomed", "1");
    } catch {
      // Storage blocked: the toast just shows.
    }
  });
  await page.goto(new URL("/?editor=2", baseUrl).toString());
  await expect(page.locator("[data-testid=editor-frame]").first()).toBeVisible({ timeout: 30_000 });
  await page.mouse.click(720, 880);
  await page.keyboard.press("ControlOrMeta+1");
  await expect(page.getByTestId("editor-panel")).toHaveAttribute("data-panel", "screens");
}

test("×3 with <site-header> selected makes three HTML takes of the section, beside the page", async ({ page }, info) => {
  test.setTimeout(240_000);
  await open(page);
  const before = git(app, "status", "--porcelain", "-uall");
  const row = page.getByTestId("editor-panel").getByTestId("screens-section").filter({ hasText: "site-header" });
  await row.click();
  await expect(page.getByTestId("editor-selbar-tag")).toHaveText("<site-header>", { timeout: 20_000 });
  await expect(page.getByTestId("composer-target")).toContainText("site-header");

  await page.keyboard.press("ControlOrMeta+k");
  await page.getByTestId("composer-x3").click();
  await expect(page.getByTestId("composer-x3")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("composer-input").focus();
  await page.keyboard.type("A bolder header");
  let variants = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/variants") && r.method() === "POST") variants++;
  });
  const made = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/explore-drafts" && r.request().method() === "POST", { timeout: 180_000 });
  await page.keyboard.press("Enter");
  const res = await made;
  const asked = res.request().postDataJSON() as { prompt: string; takes: number; name: string; parent: { route: string; file: string } };
  expect(asked).toEqual({ prompt: "A bolder header", takes: 3, name: "site-header", parent: { route: asked.parent.route, file: SECTION } });
  expect(["/", "/index.html"]).toContain(asked.parent.route);
  expect(res.status(), await res.text()).toBe(200);
  const explore = ((await res.json()) as { explore: Array<{ id: string }> }).explore;
  expect(explore.map((e) => e.id)).toEqual(["site-header-a", "site-header-b", "site-header-c"]);
  expect(variants, "the section's ×3 is takes of its file, not page variants").toBe(0);

  // The set lands on the canvas, and the toast says the pick changes every page.
  for (const id of ["site-header-a", "site-header-b", "site-header-c"])
    await expect(page.locator(`[data-frame="explore:${id}"]`)).toHaveCount(1, { timeout: 30_000 });
  // C07's page count, said once: the template's header is on both its pages.
  await expect(page.getByText("Made 3 takes of <site-header> to pick from. The one you make real changes all 2 pages")).toBeVisible();
  await expect(page.getByTestId("run-failure")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("section-takes.png") });

  // Each take is HTML of the section; nothing in the project changed before a pick.
  const headers = { origin: new URL(baseUrl).origin };
  for (const id of ["site-header-a", "site-header-b", "site-header-c"]) {
    const got = await page.request.get(new URL(`/api/explore-drafts/${id}`, baseUrl).toString(), { headers });
    expect(got.status(), await got.text()).toBe(200);
    const draft = (await got.json()) as { files?: Record<string, string>; draft?: { files?: Record<string, string> } };
    const files = draft.files ?? draft.draft?.files ?? {};
    expect(Object.keys(files).filter((f) => /^[A-Z]\.(tsx|html)$/.test(f))).toEqual(["A.html"]);
    expect(files["A.html"]).toContain('class="site-header"');
  }
  expect(git(app, "status", "--porcelain", "-uall")).toBe(before);
});
