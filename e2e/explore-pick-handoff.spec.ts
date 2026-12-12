// Playwright project `explore-pick-handoff` (derived from this file, see e2e/projects.mjs): the PR says why (#1602;
// master doc › PF-Explore › Decide, Make it real; PM-Specs-DX › DX-15), the Send to dev sheet's half, on the demo over
// the real daemon with the fake agent:
//   1. Three explore drafts; B picked over A and C with a criterion, a why and a reason for each loser.
//   2. Make it real on B.
//   3. GET /api/session/check carries `explored`: the takes, the pick, the criterion, the reasons and the metric.
//   4. Send to dev: the sheet's Explored part says the same, with no git or host words.
//   5. Unticking the Make it real change takes the Explored part away (only changes from an explore pick bring it).
// Screenshots go to the test's output folder for the polish pass.
import type { ChildProcess } from "node:child_process";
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

test.beforeAll(async ({ request }) => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-explore-pick-handoff-");
  seedWorkspace(app, WORKSPACE);
  const started = await startInspa(app);
  inspa = started.child;
  baseUrl = started.url;
  const headers = { origin: new URL(baseUrl).origin };
  const api = (p: string) => new URL(p, baseUrl).toString();
  for (const [name, take, look] of [
    ["plans-a", "A", "Stat first"],
    ["plans-b", "B", "Big preview"],
    ["plans-c", "C", "Split layout"],
  ] as const) {
    const res = await request.post(api("/api/explore-drafts"), {
      headers,
      data: {
        name,
        intent: { asked: `Plans page: ${look}` },
        files: {
          [`${take}.tsx`]: `import "./${take}.css";\nexport default function P() { return <main className="p">${look}</main>; }\n`,
          [`${take}.css`]: `.p { padding: var(--space-4); }\n`,
        },
      },
    });
    expect(res.status(), await res.text()).toBe(200);
  }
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
  const made = await request.post(api("/api/explore-drafts/plans-b/make-real"), { headers, data: { to: "draft", name: "plans" } });
  expect(made.status(), await made.text()).toBe(200);
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

test("the design check route carries the made-real pick: takes, pick, criterion, reasons, metric", async ({ request }) => {
  const res = await request.get(new URL("/api/session/check", baseUrl).toString());
  expect(res.status(), await res.text()).toBe(200);
  const body = (await res.json()) as { explored?: Array<Record<string, unknown>> };
  expect(body.explored).toHaveLength(1);
  expect(body.explored![0]).toMatchObject({
    picked: "B",
    takes: ["A", "B", "C"],
    criteria: ["scannable"],
    why: "the preview sells the plan",
    notPicked: [
      { option: "A", reasons: ["too busy"] },
      { option: "C", reasons: ["weak on phone"] },
    ],
  });
  expect(String(body.explored![0]!.metric)).toMatch(/^B .+ off-tokens?/);
});

test("Send to dev shows what was explored; unticking the Make it real change takes it away", async ({ page }, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/", baseUrl).toString());
  await expect(page.getByTestId("editor-rail")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("editor-handoff").click();
  const sheet = page.getByTestId("sheet-send");
  await expect(sheet).toBeVisible();
  const explored = sheet.getByTestId("handoff-explored");
  await expect(explored).toBeVisible({ timeout: 20_000 });
  await expect(explored).toContainText("3 takes explored; B was picked and made real.");
  await expect(explored).toContainText("Criteria: scannable");
  await expect(explored).toContainText("Picked B: the preview sells the plan");
  await expect(explored).toContainText("A not picked: too busy");
  await expect(explored).toContainText("C not picked: weak on phone");
  await expect(explored).toContainText(/Metric: B .+ off-token/);
  // No git or host words ("I ship code" is off).
  await expect(explored).not.toContainText(/branch|commit|pull request|PR\b|GitHub|refs\//i);
  await page.waitForTimeout(400);
  await sheet.screenshot({ path: info.outputPath("send-to-dev-explored.png") });
  await page.screenshot({ path: info.outputPath("send-to-dev-explored-page.png") });

  // The Make it real change is the last one; unticked, the hand-off makes no pick real.
  const steps = sheet.getByTestId("handoff-step");
  await steps.last().uncheck();
  await expect(explored).toHaveCount(0, { timeout: 20_000 });
  await steps.last().check();
  await expect(sheet.getByTestId("handoff-explored")).toBeVisible({ timeout: 20_000 });
});
