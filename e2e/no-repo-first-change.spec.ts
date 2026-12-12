// Playwright project `no-repo-first-change` (derived from this file, see e2e/projects.mjs): no repo, first accepted
// change in 5 minutes (#1604; master doc › PM-Specs-DX DX-17, PM-Specs-ON ON-8, C02 Home, PF-Explore). A designer with
// no app yet, on a fresh profile with no recent projects, through the desktop launcher (`inspa desktop`) with the fake
// agent:
//   launch       spawn `inspa desktop` → it prints its URL
//   open         Home › From a prompt ("a pricing page for a tea shop"), ↵ → the editor opens on the new draft
//   first-draft  → the first run (started by itself) lands a screen draft in inspa/drafts/ and its frame is drawn
//   pick         → Make this ×3 gives three explore drafts from the design system it starts from (the inspa starter
//                  kit: a prompt draft has no components of its own); B is picked with reasons
//   accepted     → Make it real moves the pick into inspa/drafts/: its files are on disk
// Phase names follow ON-8 (#1530). The run prints the table, attaches it and adds a `timing` annotation, as
// first-change.spec.ts does. The bar is the product's: under 5 minutes in all. Per-phase budgets wait for enough runs
// (#1604 has the measured numbers); none is written from one run.
//
// The first run makes one draft: Decisions › Defaults (one result by default, ×3 when you ask). The ticket's "three
// drafts land" is that ×3, asked for after the first draft.
// Words (C02, Terms › Words the app doesn't use): the From a prompt screen and the run cards show no repo, git or file
// words.
import { existsSync, mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { product, removeDir } from "./helpers";
import { startLauncher, type E2eLauncher } from "./launcher-helpers";

const PROMPT = "a pricing page for a tea shop";
const PHASES = ["launch", "open", "first-draft", "pick", "accepted"] as const;
type Phase = (typeof PHASES)[number];
/** The 5-minute bar (ON-8, DX-17). */
const TOTAL_MS = 5 * 60_000;
/** Git and repo words (Terms › Words the app doesn't use), plus file words: none on this path (C02). */
const NOT_ON_THIS_PATH = /\b(PR|MR|branch|commit|pull|push|merge|rebase|diff|repo|repository|git|file|files|folder|route)\b/i;
/** Two boxes, as a designer roughs out a pricing page: a header over a row of plans. */
const MARKS = [
  { kind: "box", x: 0, y: 0, w: 640, h: 80 },
  { kind: "box", x: 0, y: 120, w: 640, h: 320 },
];

test.describe.configure({ retries: 0 });

let launcher: E2eLauncher | undefined;
let projects = "";

test.afterEach(async () => {
  if (launcher) await launcher.close();
  if (projects) await removeDir(projects);
  launcher = undefined;
  projects = "";
});

/** A call from the editor's own page (the project's server refuses writes from anywhere else). */
async function call<T>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  const res = await page.evaluate(
    async ([m, p, b]) => {
      const r = await fetch(p as string, {
        method: m as string,
        headers: { "content-type": "application/json" },
        body: b === undefined ? undefined : JSON.stringify(b),
      });
      return { status: r.status, text: await r.text() };
    },
    [method, path, body] as const,
  );
  expect(res.status, `${method} ${path}: ${res.text}`).toBe(200);
  return JSON.parse(res.text) as T;
}

/** The screen drafts in a project folder: `inspa/drafts/<slug>/` holding a take. */
function draftsIn(dir: string): string[] {
  const drafts = join(dir, "inspa", "drafts");
  if (!existsSync(drafts)) return [];
  return readdirSync(drafts).filter((d) => readdirSync(join(drafts, d)).some((f) => /^[A-Z]\.tsx$/.test(f)));
}

test("no repo: From a prompt → first draft → ×3 → pick → Make it real, under 5 minutes", async ({ page }, info) => {
  test.setTimeout(TOTAL_MS + 120_000);
  // Under examples/.e2e-* (gitignored) so the starter's @inspa/vite-plugin resolves to this checkout's: the package
  // is not on the public registry yet (ON-7, #1397), and a desktop user's first install fails on it (filed on #1604).
  projects = realpathSync(mkdtempSync(join(product, "examples", ".e2e-no-repo-")));
  const at: Partial<Record<Phase, number>> = {};
  // Polish evidence (a screenshot per step for a first-time user) is taken out of the timed window.
  let paused = 0;
  const now = () => Date.now() - paused;
  const shot = async (name: string) => {
    const s0 = Date.now();
    const path = info.outputPath(`no-repo-${name}.png`);
    await page.screenshot({ path });
    await info.attach(`no-repo-${name}.png`, { path, contentType: "image/png" });
    paused += Date.now() - s0;
  };
  const t0 = now();
  launcher = await startLauncher({ env: { INSPA_PROJECTS_DIR: projects } });
  at.launch = now();

  await page.setViewportSize({ width: 1440, height: 900 });
  // Fresh profile: no recent projects.
  await page.goto(launcher.url);
  await expect(page.locator("body")).not.toContainText(projects);
  const start = new URL(launcher.url);
  start.searchParams.set("focus", "new");
  start.searchParams.set("draft", "prompt");
  await page.goto(start.toString());
  const form = page.getByTestId("launcher-new");
  await expect(form).toBeVisible({ timeout: 30_000 });
  const field = page.getByLabel("Describe the first screens");
  await field.fill(PROMPT);
  await shot("1-from-a-prompt");
  const formWords = (await form.innerText()).replace(/~\/Inspa\/[^\s.]*/g, "");
  expect(formWords, "From a prompt's words (C02)").not.toMatch(NOT_ON_THIS_PATH);
  const launcherOrigin = start.origin;
  const onEditor = page.waitForURL((to) => to.origin !== launcherOrigin, {
    timeout: 180_000,
    waitUntil: "commit",
  });
  onEditor.catch(() => {});
  await field.press("Enter");
  await onEditor;
  at.open = now();

  // The draft's own folder under the projects folder: no repo linked.
  await expect.poll(() => readdirSync(projects).length, { timeout: 30_000 }).toBeGreaterThan(0);
  const dir = join(projects, readdirSync(projects)[0]!);
  await expect(page.getByTestId("editor-rail")).toBeVisible({
    timeout: 60_000,
  });
  await expect.poll(() => draftsIn(dir), { timeout: 120_000 }).toHaveLength(1);
  const slug = draftsIn(dir)[0]!;
  await expect(page.locator(`[data-frame-name="${slug}"]`).first()).toBeVisible({ timeout: 60_000 });
  at["first-draft"] = now();
  await shot("2-first-draft");
  const runs = page.getByTestId("runs-stack");
  await expect(runs.locator(`[data-testid="run-card"][aria-label*=${JSON.stringify(`Made the draft ${slug}`)}]`)).toHaveCount(1, {
    timeout: 30_000,
  });

  // It starts from the inspa starter kit: a prompt draft has no design system of its own.
  const { designSystem } = await call<{ designSystem: { source: string } }>(page, "GET", "/api/explore");
  expect(designSystem.source).toBe("starter");
  const made = await call<{ explore: Array<{ id: string }> }>(page, "POST", "/api/sketch-drafts", { marks: MARKS, takes: 3, name: "pricing" });
  expect(made.explore, "three drafts").toHaveLength(3);
  const [a, b, c] = made.explore.map((d) => d.id) as [string, string, string];
  const picked = await call<{ ok: boolean }>(page, "POST", `/api/explore-drafts/${encodeURIComponent(b)}/pick`, {
    losers: [a, c],
    why: "B shows the three teas side by side",
    reasons: { [a]: ["too busy"], [c]: ["weak on phone"] },
  });
  expect(picked.ok).toBe(true);
  at.pick = now();
  await shot("3-picked");

  const real = await call<{ ok: boolean; made: { files: string[] } }>(page, "POST", `/api/explore-drafts/${encodeURIComponent(b)}/make-real`, {
    to: "draft",
    name: "pricing",
  });
  expect(real.ok).toBe(true);
  expect(real.made.files.length, "the pick landed files").toBeGreaterThan(0);
  for (const f of real.made.files) expect(existsSync(join(dir, f)) || existsSync(f), `${f} is on disk`).toBe(true);
  expect(
    real.made.files.some((f) => f.includes("inspa/drafts/")),
    `the pick is in inspa/drafts/: ${real.made.files.join(", ")}`,
  ).toBe(true);
  at.accepted = now();
  await shot("4-made-real");

  // Out of the timed window: the run cards read in drafts words.
  const runWords = await runs.innerText().catch(() => "");
  expect(runWords, "the run cards' words (C02)").not.toMatch(NOT_ON_THIS_PATH);

  const ms = {} as Record<Phase, number>;
  let prev = t0;
  for (const p of PHASES) {
    ms[p] = at[p]! - prev;
    prev = at[p]!;
  }
  const total = prev - t0;
  const table = [
    `phase        ms`,
    ...PHASES.map((p) => `${p.padEnd(12)} ${String(ms[p]).padStart(6)}`),
    `total        ${String(total).padStart(6)}   (bar ${TOTAL_MS})`,
  ].join("\n");
  console.log(`\nNo repo, first accepted change (#1604, DX-17), starter kit:\n${table}\n`);
  await info.attach("no-repo-first-change.txt", {
    body: table,
    contentType: "text/plain",
  });
  info.annotations.push({
    type: "timing",
    description: `no-repo ${JSON.stringify({ ...ms, total })}`,
  });
  expect(total, `no repo, first accepted change over 5 minutes:\n${table}`).toBeLessThan(TOTAL_MS);
});
