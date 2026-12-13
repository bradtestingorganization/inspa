// Playwright project `explore-pick-trail` (derived from this file, see e2e/projects.mjs): an explore pick leaves a
// trail (#1196; master doc › PF-Explore › 04 Decide, "It remembers"; DX-2), on the demo over the real daemon:
//   1. Three explore drafts; B picked over A and C with a criterion, a why and a reason for each loser.
//   2. History shows the step "Picked B · plans".
//   3. Its Why view lists the criterion, B's why, A's and C's reasons and each option's on-system score.
//   4. git status, HEAD and every branch are as they were before the pick.
//   5. The pick is in the Decisions search, linked to the step.
//   6. After a reload it is still found from History's Why view; the rail has no Decisions panel (PN-10x, #1669).
// Screenshots go to the test's output folder for the polish pass.
import { execFileSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";

const WORKSPACE = {
  schemaVersion: 2,
  screens: [{ id: "s1", route: "/invoices", label: "Invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }],
  flows: [],
};

let app = "";
let inspa: ChildProcess | undefined;
let baseUrl = "";
let step = -1;
const before: Record<string, string> = {};
const after: Record<string, string> = {};

const git = (...args: string[]) => execFileSync("git", args, { cwd: app, encoding: "utf8" }).trim();
const repoState = () => ({
  status: git("status", "--porcelain", "--untracked-files=all"),
  head: git("rev-parse", "HEAD"),
  branch: git("branch", "--show-current"),
  branches: git("for-each-ref", "refs/heads"),
});

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-explore-pick-trail-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  const headers = { origin: new URL(baseUrl).origin };
  const api = (p: string) => new URL(p, baseUrl).toString();
  // Each a one-take draft holding its own take (A.tsx, B.tsx, C.tsx), as ×3 explore leaves them.
  for (const [name, take, look, css] of [
    ["plans-a", "A", "Stat first", "padding: 13px; color: #d92d20;"],
    ["plans-b", "B", "Big preview", "padding: var(--space-4);"],
    ["plans-c", "C", "Split layout", "gap: 7px;"],
  ] as const) {
    const res = await request.post(api("/api/explore-drafts"), {
      headers,
      data: {
        name,
        intent: { asked: `Plans page: ${look}` },
        files: {
          [`${take}.tsx`]: `import "./${take}.css";\nexport default function P() { return <main className="p">${look}</main>; }\n`,
          [`${take}.css`]: `.p { ${css} }\n`,
        },
      },
    });
    expect(res.status(), await res.text()).toBe(200);
  }
  Object.assign(before, repoState());
  const pick = await request.post(api("/api/explore-drafts/plans-b/pick"), {
    headers,
    data: {
      losers: ["plans-a", "plans-c"],
      why: "the preview sells the plan",
      criteria: ["scannable"],
      reasons: { "plans-a": ["too busy"], "plans-c": ["weak on phone"] },
    },
  });
  expect(pick.status(), await pick.text()).toBe(200);
  step = ((await pick.json()) as { step: number }).step;
  Object.assign(after, repoState());
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("the pick changes no file and no branch", () => {
  expect(after).toEqual(before);
});

test("the pick is in the Decisions search, linked to its History step", async ({ request }) => {
  const res = await request.get(new URL("/api/decisions?q=scannable", baseUrl).toString());
  expect(res.status()).toBe(200);
  const { decisions } = (await res.json()) as { decisions: Array<{ name: string; criteria: string[]; links: { step?: number } }> };
  const found = decisions.find((d) => d.name === "plans");
  expect(found?.criteria).toEqual(["scannable"]);
  expect(found?.links.step).toBe(step);
});

test("History shows 'Picked B · plans' and its Why view: the criterion, the why, each loser's reasons and every score", async ({ page }, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("editor-steps").click();
  const sheet = page.getByTestId("history");
  await expect(sheet).toBeVisible();
  const entry = sheet.getByTestId("history-entry").filter({ hasText: "Picked B · plans" }).first();
  await expect(entry).toBeVisible({ timeout: 15_000 });
  const pick = entry.getByTestId("history-pick");
  await expect(pick).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: info.outputPath("history-pick-step.png") });

  await pick.getByTestId("history-why-toggle").click();
  const why = pick.getByTestId("history-why");
  await expect(why).toBeVisible();
  await expect(why.getByTestId("history-why-criteria")).toContainText("scannable");
  await expect(why.getByTestId("history-why-won-B")).toContainText("the preview sells the plan");
  await expect(why.getByTestId("history-why-won-B")).toContainText("% on-system");
  await expect(why.getByTestId("history-why-lost-A")).toContainText("too busy");
  await expect(why.getByTestId("history-why-lost-A")).toContainText("% on-system");
  await expect(why.getByTestId("history-why-lost-C")).toContainText("weak on phone");
  await expect(why.getByTestId("history-why-lost-C")).toContainText("% on-system");
  await pick.screenshot({ path: info.outputPath("history-why-view.png") });
  await page.screenshot({ path: info.outputPath("history-why-page.png") });

  // PN-10x (#1669): History is the one place to look back. There is no Decisions panel on the rail, and the pick is
  // still found from its Why view after a reload.
  await expect(page.getByTestId("rail-decisions")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("editor-rail").getByRole("button")).toHaveCount(5);
  await page.getByTestId("editor-steps").click();
  const again = page.getByTestId("history").getByTestId("history-entry").filter({ hasText: "Picked B · plans" }).first();
  await expect(again).toBeVisible({ timeout: 15_000 });
  const pickAgain = again.getByTestId("history-pick");
  await expect(pickAgain).toBeVisible({ timeout: 15_000 });
  await pickAgain.getByTestId("history-why-toggle").click();
  const whyAgain = pickAgain.getByTestId("history-why");
  await expect(whyAgain.getByTestId("history-why-criteria")).toContainText("scannable");
  await expect(whyAgain.getByTestId("history-why-won-B")).toContainText("the preview sells the plan");
  await expect(whyAgain.getByTestId("history-why-lost-A")).toContainText("too busy");
  await pickAgain.screenshot({ path: info.outputPath("history-why-after-reload.png") });
});
