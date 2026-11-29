// Playwright project `visual-only-pick` (derived from this file, see e2e/projects.mjs): Visual only (#239): a Pick or Keep of a behaviour change in the editor lands flagged, never a broken screen; starts `inspa` itself
//
// E2E for Visual only (#239) with the default controls (Visual only on) and the fake agent, in the editor: an option
// or a component preview made with `fake:sort` changes behaviour (a sort). The server holds such a pick or kept preview
// for approval only when the client asks for it (`holdForApproval`, which the editor does not send yet), so here:
// - Pick A of 3 flagged options: the board closes, option A's files land as one flagged `variant` step, nothing is held,
//   and no "response has no step" error shows (the QA send-back on PR #494).
// - Keep a flagged component preview: the sheet closes, the edit lands as one flagged step, nothing is held.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectInApp, git, killTree, makeDemoCopy, menuClick, removeDir, startInspa } from "./helpers";

let app = "";
let inspa: ChildProcess | undefined;
let inspaUrl = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  app = makeDemoCopy(".e2e-visual-only-pick-");
  const started = await startInspa(app);
  inspa = started.child;
  inspaUrl = new URL("/?view=editor", started.url).toString();
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

type Step = { kind: string; summary?: string; behaviourChange?: { reasons: string[] } };
const api = async <T>(page: Page, path: string): Promise<T> => (await page.evaluate(async (p) => (await fetch(p)).json(), path)) as T;
const heldRuns = async (page: Page) => (await api<{ runs: unknown[] }>(page, "/api/runs/held")).runs;
const lastStep = async (page: Page) => (await api<{ session: { cur: number; steps: Step[] } }>(page, "/api/session")).session;

test.describe.configure({ mode: "serial" });

test("Pick a flagged option: it lands as a flagged step, the board closes, nothing is held", async ({ page }) => {
  test.setTimeout(240_000);
  const rel = join("src", "billing", "InvoiceTable.tsx");
  const file = join(app, rel);
  const before = readFileSync(file, "utf8");
  const frame = page.frameLocator('iframe[title="Your app"]');
  const target = frame.getByRole("columnheader", { name: "Customer" });
  const chip = page.getByTestId("selection-chip");
  const board = page.getByTestId("board-view");

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(frame.getByRole("table")).toBeVisible({ timeout: 30_000 }));
  await expect(async () => {
    await target.click();
    await expect(chip).toContainText("<InvoiceTable>", { timeout: 1000 });
  }).toPass({ timeout: 20_000 });

  await page.getByLabel("Describe the change").fill("Bolder header fake:sort, give me 3 options");
  await page.getByRole("button", { name: "Create 3" }).click();
  await expect(board.getByTestId(/^pick-.+-c$/)).toBeVisible({ timeout: 150_000 });
  const options = (await api<{ variants: { letter: string; behaviourChange?: unknown }[] }>(page, "/api/variants")).variants;
  expect(options).toHaveLength(3);
  for (const o of options) expect(o.behaviourChange, `option ${o.letter} changes behaviour`).toBeTruthy();
  expect(readFileSync(file, "utf8")).toBe(before);

  await board.getByTestId(/^pick-.+-a$/).click();
  await expect(board).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId("undo-note")).toContainText("Picked option A");
  await expect(page.getByText("response has no step")).toHaveCount(0);
  expect(readFileSync(file, "utf8")).toContain("const fakeOverdueFirst = ");
  const session = await lastStep(page);
  expect(session.cur).toBe(1);
  expect(session.steps[1]).toMatchObject({ kind: "variant" });
  expect(session.steps[1]!.behaviourChange?.reasons.join("\n")).toMatch(/InvoiceTable\.tsx: sorting\/logic/);
  expect(await heldRuns(page)).toEqual([]);
  expect(git(app, "branch", "--list", "inspa/*")).toBe("");
});

test("Keep a flagged component preview: it lands as a flagged step, the sheet closes, nothing is held", async ({ page }) => {
  test.setTimeout(240_000);
  const rel = join("src", "components", "Button.tsx");
  const file = join(app, rel);
  const frame = page.frameLocator('iframe[title="Your app"]');
  const button = frame.getByRole("button", { name: "Export" });
  const sheet = page.getByTestId("component-preview");

  await page.goto(inspaUrl);
  await expectInApp(page, () => expect(button).toBeVisible({ timeout: 30_000 }));
  await expect(async () => {
    await button.click();
    await expect(page.getByLabel(/The .*Button.* component/)).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await page.getByLabel(/The .*Button.* component/).check();
  await page.getByLabel("Describe the change").fill("Make every button stand out fake:sort");
  await menuClick(page.getByTestId("preview-component"), "composer-more");
  await expect(sheet).toHaveAttribute("data-state", "ready", { timeout: 150_000 });
  const preview = (await api<{ preview: { behaviourChange?: unknown } | null }>(page, "/api/component-preview")).preview;
  expect(preview).toBeTruthy();

  await page.getByTestId("preview-keep").click();
  await expect(sheet).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByText("response has no step")).toHaveCount(0);
  expect(readFileSync(file, "utf8")).toContain("const fakeOverdueFirst = ");
  const session = await lastStep(page);
  expect(session.cur).toBe(2);
  expect(session.steps[2]!.behaviourChange?.reasons.join("\n")).toMatch(/Button\.tsx: sorting\/logic/);
  expect(await heldRuns(page)).toEqual([]);
  expect((await api<{ preview: unknown }>(page, "/api/component-preview")).preview).toBeNull();
});
