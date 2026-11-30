// Playwright project `new-screen` (derived from this file, see e2e/projects.mjs): + New screen (#436, through the omnibar since #1358): describe a page → the fake agent writes inspa/drafts/<slug>/A.tsx → it shows on the canvas → open it → prompt an edit; starts `inspa` itself
//
// E2E for + New screen (#436). Since Omnibar 2 (#1358, ui-revamp §11.4) the description is typed in
// the omnibar at session level ("Describe a new screen"), which replaced the + New screen form:
// open the demo's canvas → + New screen (the omnibar) → describe it → Make a new screen → the fake
// agent writes inspa/drafts/<slug>/A.tsx (#28) → it appears on the canvas as a screen at
// /__inspa/proto/<slug> and renders there → double-click it → select its heading in the editor
// → prompt an edit with the fake agent → the prototype file changes and the app shows it.
//
// Then (#437): a second screen → link the first screen's heading to it → Hand off with both
// screens ticked → the branch has them as real page files (src/pages/…), the link rewritten to
// the other page's route, and no draft file (inspa/drafts/).
//
// Runs against a throwaway copy of examples/ledgerly (see edit-loop.spec.ts for why it lives under examples/).
import type { ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, git, killTree, makeDemoCopy, menuClick, openPanel, readText, removeDir, seedWorkspace, startInspa } from "./helpers";

// The second test builds on the first one's screen (same server, same demo copy).
test.describe.configure({ mode: "serial" });

let tmp = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

/** + New screen → the omnibar on the session → describe it → the plan → "Make a new screen instead" (#1358). */
async function newScreen(page: Page, description: string) {
  await menuClick(page.getByRole("button", { name: "+ New screen" }), "canvas-insert");
  const omnibar = page.getByRole("dialog", { name: "Command palette" });
  await expect(omnibar.getByRole("combobox")).toHaveAttribute("placeholder", /^Describe a new screen/);
  await omnibar.getByRole("combobox").fill(description);
  await page.keyboard.press("Tab"); // Tab always asks the agent
  await page.getByTestId("plan-new-screen").click();
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  tmp = makeDemoCopy(".e2e-new-screen-");
  // Not about the first run (#1374): start from the one-screen canvas.
  seedWorkspace(tmp);
  const started = await startInspa(tmp, {}, { screenshots: true });
  inspa = started.child;
  inspaUrl = started.url;
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (tmp) await removeDir(tmp);
  expect(tmp && existsSync(tmp), `temp dir ${tmp} should be removed`).toBeFalsy();
});

test("+ New screen → prototype on the canvas → open it → edit it with the fake agent", async ({ page }) => {
  test.setTimeout(180_000);
  const slug = "billing-overview";
  const route = `/__inspa/proto/${slug}`;
  const file = join(tmp, "inspa", "drafts", slug, "A.tsx");

  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });
  const screens = page.getByTestId("canvas-screen");
  await expect(screens).toHaveCount(1);

  // + New screen → describe it in the omnibar → Make a new screen: the agent writes the page, the canvas gets a screen for it.
  await newScreen(page, "Billing overview");
  const proto = page.locator(`[data-testid="canvas-screen"][data-route="${route}"]`);
  await expect(proto).toHaveCount(1, { timeout: 60_000 });
  await expect(screens).toHaveCount(2);
  expect(existsSync(file)).toBe(true);
  expect(readText(file)).toContain("export default function Prototype()");
  expect(readText(file)).toContain('data-inspa-edit="a"'); // the fake agent's edit
  // It's a draft (#28): the app's own tree is untouched, the only new files are in inspa/.
  expect(git(tmp, "status", "--porcelain")).toBe("?? inspa/");
  // Its intent record (#564): + New screen writes intent.md with what was typed and take A.
  const intent = readText(join(tmp, "inspa", "drafts", slug, "intent.md"));
  expect(intent).toMatch(/^status: draft\b/m);
  expect(intent).toMatch(/^## Asked\n+"?Billing overview"?\s*$/m);
  expect(intent).toMatch(/^## Takes\n+A\b/m);

  // The screen renders the prototype page through the app's dev server.
  const shot = page.frameLocator(`iframe[title="Screen ${route}"]`);
  await expect(shot.getByRole("heading", { level: 1, name: "Billing overview" })).toBeVisible({ timeout: 30_000 });

  // Draft shots (#305): the finished run queues take A's screenshot in the background, into the draft's shots/.
  const shotFile = join(tmp, "inspa", "drafts", slug, "shots", "A.png");
  await expect.poll(() => (existsSync(shotFile) ? readFileSync(shotFile).subarray(0, 8).toString("hex") : ""), { timeout: 60_000 }).toBe("89504e470d0a1a0a"); // the PNG signature
  expect(statSync(shotFile).size).toBeGreaterThan(1000);
  await expect(page.getByRole("alert")).toHaveCount(0); // a shot never reaches the designer as an error

  // Double-click opens it in the editor; select the heading and prompt an edit.
  await proto.locator(".ip-screen-shield").dblclick();
  const app = page.frameLocator('iframe[title="Your app"]');
  const heading = app.getByRole("heading", { level: 1, name: "Billing overview" });
  await expectInApp(page, () => expect(heading).toBeVisible({ timeout: 30_000 }), 60_000);
  await expect(page.getByTestId("current-route")).toHaveText(route, { timeout: 15_000 });
  await expect(async () => {
    await heading.click();
    await expect(page.getByTestId("selection-chip")).toContainText(`${slug}/A.tsx`, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });

  await page.getByLabel("Describe the change").fill("make the title stand out");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByRole("status")).toHaveAttribute("data-state", "done", { timeout: 60_000 });
  await expect(page.getByTestId("edit-result")).toContainText(`inspa/drafts/${slug}/A.tsx`);
  await expect.poll(() => readText(file), { timeout: 30_000 }).toMatch(/<h1 data-inspa-edit="[a-z]"/);
  // The app hot-reloads the prototype with the edit.
  await expect(heading).toHaveAttribute("data-inspa-edit", /[a-z]/, { timeout: 30_000 });
});

test("link a prototype to another screen → hand off → promoted page files in the branch (#437)", async ({ page }) => {
  test.setTimeout(300_000);
  const first = "billing-overview";
  const second = "billing-settings";
  // The canvas layout is per browser, so this test opens the screen it makes and links it back to the first one.
  const secondFile = join(tmp, "inspa", "drafts", second, "A.tsx");
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });

  await newScreen(page, "Billing settings");
  await expect(page.locator(`[data-testid="canvas-screen"][data-route="/__inspa/proto/${second}"]`)).toHaveCount(1, { timeout: 60_000 });

  // Open the second screen, select its heading, link it to the first screen.
  await page.locator(`[data-testid="canvas-screen"][data-route="/__inspa/proto/${second}"] .ip-screen-shield`).dblclick();
  const app = page.frameLocator('iframe[title="Your app"]');
  const heading = app.getByRole("heading", { level: 1, name: "Billing settings" });
  await expectInApp(page, () => expect(heading).toBeVisible({ timeout: 30_000 }), 60_000);
  await expect(async () => {
    await heading.click();
    await expect(page.getByTestId("selection-chip")).toContainText(`${second}/A.tsx`, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await openPanel(page, "inspector");
  const link = page.getByTestId("prototype-link");
  await link.getByLabel("Screen to link to").selectOption({ label: first }, { timeout: 20_000 });
  await link.getByRole("button", { name: "Link" }).click();
  await expect(page.getByRole("status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  await expect.poll(() => readText(secondFile), { timeout: 15_000 }).toContain(`<a href="/__inspa/proto/${first}"><h1`);
  // Inside the hidden route the link goes to the other prototype page.
  await expect(app.locator(`a[href="/__inspa/proto/${first}"]`)).toHaveCount(1, { timeout: 30_000 });

  // Hand off with both screens promoted.
  const sheet = page.getByTestId("session-handoff");
  await page.getByTestId("topbar-handoff").click();
  await expect(sheet).toBeVisible();
  const row = sheet.getByTestId(`handoff-proto-${first}`);
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.getByRole("checkbox").check();
  await expect(row.getByLabel("Page file")).toHaveValue("src/pages/BillingOverview.tsx");
  await expect(row.getByLabel("Route")).toHaveValue(`/${first}`);
  await sheet.getByTestId(`handoff-proto-${second}`).getByRole("checkbox").check();
  await expect(sheet.getByTestId("handoff-files")).toContainText("src/pages/BillingOverview.tsx");
  await expect(sheet.getByTestId("handoff-files")).not.toContainText("inspa/drafts/");
  await sheet.getByTestId("session-handoff-submit").click();
  await expect(sheet.getByTestId("manual-steps")).toBeVisible({ timeout: 180_000 });
  await expect(sheet.getByTestId("manual-steps")).toContainText("## New pages");

  const branch = git(tmp, "branch", "--list", "--format=%(refname:short)", "inspa/*").split("\n").filter(Boolean)[0]!;
  expect(branch).toBeTruthy();
  const tree = git(tmp, "ls-tree", "-r", "--name-only", branch);
  expect(tree).toContain("src/pages/BillingOverview.tsx");
  expect(tree).toContain("src/pages/BillingSettings.tsx");
  expect(tree).not.toContain(".inspa/");
  expect(tree).not.toContain("inspa/drafts/");
  const promoted = git(tmp, "show", `${branch}:src/pages/BillingSettings.tsx`);
  expect(promoted).toContain(`<a href="/${first}"><h1`);
  expect(promoted).toContain("export default function Prototype()");
  // The prototype stays in its draft folder, unchanged; the app's working tree is clean.
  expect(readText(secondFile)).toContain(`/__inspa/proto/${first}`);
  expect(git(tmp, "status", "--porcelain")).toBe("?? inspa/");
});

test("one take by default, x3 adds B and C in the same draft folder, each renders at ?take=, and picking B writes status: picked B (#138)", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const slug = "welcome-screen";
  const folder = join(tmp, "inspa", "drafts", slug);
  const tsx = () =>
    readdirSync(folder)
      .filter((f) => f.endsWith(".tsx"))
      .sort();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(inspaUrl);
  await expect(page.getByTestId("canvas-home")).toBeVisible({ timeout: 30_000 });

  // One ask: one take, A.tsx, and one screen on the canvas.
  await newScreen(page, "Welcome screen");
  const route = `/__inspa/proto/${slug}`;
  await expect(page.locator(`[data-testid="canvas-screen"][data-route="${route}"]`)).toHaveCount(1, { timeout: 60_000 });
  await expect.poll(() => existsSync(join(folder, "A.tsx")), { timeout: 30_000 }).toBe(true);
  expect(tsx()).toEqual(["A.tsx"]);

  // x3: two more-takes runs of the same ask on that draft write B.tsx and C.tsx beside A (the composer's chip is E10).
  const api = inspaUrl.replace(/\/$/, "");
  const headers = { "content-type": "application/json", accept: "application/json", origin: new URL(inspaUrl).origin };
  for (const letter of ["B", "C"]) {
    const res = await page.request.post(`${api}/api/prototypes`, { headers, data: { prompt: "Welcome screen", name: "Welcome screen", slug } });
    const body = (await res.json()) as { prototype?: { file: string; route: string } };
    expect(res.status(), JSON.stringify(body)).toBe(200);
    expect(body.prototype).toMatchObject({ file: `inspa/drafts/${slug}/${letter}.tsx`, route: `${route}?take=${letter}` });
  }
  expect(tsx()).toEqual(["A.tsx", "B.tsx", "C.tsx"]);

  // Each take renders from its own hidden page on the app's dev server.
  const src = await page.locator(`iframe[title="Screen ${route}"]`).getAttribute("src");
  const appPage = await page.context().newPage();
  for (const letter of ["B", "C"]) {
    await appPage.goto(new URL(`${route}?take=${letter}`, src!).toString());
    await expect(appPage.getByRole("heading", { level: 1, name: "Welcome screen" })).toBeVisible({ timeout: 30_000 });
    await expect(appPage.locator("h1")).toHaveAttribute("data-inspa-src", new RegExp(`inspa/drafts/${slug}/${letter}\\.tsx:`)); // served from this take's own file
    expect(readText(join(folder, `${letter}.tsx`))).toContain('data-inspa-edit="a"'); // the fake agent built it
  }
  await appPage.close();

  // Pick B: intent.md says status: picked B, the others are rejected, and every take is kept.
  const picked = await page.request.post(`${api}/api/prototypes/pick`, { headers, data: { slug, take: "B" } });
  expect(picked.status(), await picked.text()).toBe(200);
  const intent = readText(join(folder, "intent.md"));
  expect(intent).toMatch(/status: picked B/);
  expect(intent).toMatch(/^A\b.*# rejected$/m);
  expect(intent).toMatch(/^C\b.*# rejected$/m);
  expect(
    readdirSync(folder)
      .filter((f) => /^[A-Z]\.tsx$/.test(f) || f === "intent.md")
      .sort(),
  ).toEqual(["A.tsx", "B.tsx", "C.tsx", "intent.md"]);

  // The screens list carries the takes and the pick, so the canvas can show Take A, B, C side by side from it.
  const list = await page.request.get(`${api}/api/prototypes`, { headers });
  const listed = ((await list.json()) as { prototypes: Array<{ slug: string; takes?: string[]; picked?: string }> }).prototypes;
  expect(listed.find((p) => p.slug === slug)).toMatchObject({ takes: ["A", "B", "C"], picked: "B" });
});
