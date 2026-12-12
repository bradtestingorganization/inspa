// Playwright project `no-repo-first-change` (derived from this file, see e2e/projects.mjs): no repo, first accepted
// change in 5 minutes (#1604; master doc › PM-Specs-DX DX-17, PM-Specs-ON ON-8, C02 Home, PF-Explore). A designer with
// no app yet, on a fresh profile with no recent projects, through the desktop launcher (`inspa desktop`) with the fake
// agent:
//   launch       spawn `inspa desktop` → it prints its URL
//   open         Home › From a prompt ("a pricing page for a tea shop"), ↵ → the editor opens on the new draft
//   first-draft  → the first run (started by itself) lands a screen draft in inspa/drafts/ and its frame is drawn
//   pick         → on the canvas: two boxes drawn under the screens, marquee, ×3 on the selection bar gives three
//                  explore drafts from the design system it starts from (the inspa starter kit: a prompt draft has no
//                  components of its own); Pick on B's header
//   accepted     → B's frame menu › Make it real in Drafts moves the pick into inspa/drafts/: its files are on disk
// Phase names follow ON-8 (#1530). The run prints the table, attaches it and adds a `timing` annotation, as
// first-change.spec.ts does. The bar is the product's: under 5 minutes in all, always. Per-phase budgets are in
// e2e/no-repo-first-change-budget.json (median of 10 runs + 25%, 1000 ms floor, ON-8's rule) and are judged through
// e2e/perf-fitness.ts: over budget fails only on a machine that read fit; on a busy one it is skipped, never passed.
//
// The first run makes one draft: Decisions › Defaults (one result by default, ×3 when you ask). The ticket's "three
// drafts land" is that ×3, asked for after the first draft.
// Words (C02, Terms › Words the app doesn't use): the From a prompt screen and the run cards show no repo, git or file
// words.
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { product, removeDir } from "./helpers";
import { startLauncher, type E2eLauncher } from "./launcher-helpers";
import {
  conclude,
  config as rules,
  type MachineReading,
  readMachine,
  type Result,
} from "./perf-fitness";
import { allowedMs, finalVerdict } from "./perf-stats.mjs";

const PROMPT = "a pricing page for a tea shop";
const PHASES = ["launch", "open", "first-draft", "pick", "accepted"] as const;
type Phase = (typeof PHASES)[number];
/** Per-phase budgets (ms): e2e/no-repo-first-change-budget.json, the rule of ON-8's e2e/first-accepted-budget.json. */
const budget = (
  JSON.parse(
    readFileSync(
      new URL("./no-repo-first-change-budget.json", import.meta.url),
      "utf8",
    ),
  ) as {
    budgetMs: Record<Phase, number>;
  }
).budgetMs;
/** The 5-minute bar (ON-8, DX-17). */
const TOTAL_MS = 5 * 60_000;
/** Git and repo words (Terms › Words the app doesn't use), plus file words: none on this path (C02). */
const NOT_ON_THIS_PATH =
  /\b(PR|MR|branch|commit|pull|push|merge|rebase|diff|repo|repository|git|file|files|folder|route)\b/i;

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
async function call<T>(
  page: Page,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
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
  return readdirSync(drafts).filter((d) =>
    readdirSync(join(drafts, d)).some((f) => /^[A-Z]\.tsx$/.test(f)),
  );
}

/** A drag on the canvas, in steps (the tools read pointer moves). */
async function drag(page: Page, a: [number, number], b: [number, number]) {
  await page.mouse.move(a[0], a[1]);
  await page.mouse.down();
  await page.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { steps: 4 });
  await page.mouse.move(b[0], b[1], { steps: 4 });
  await page.mouse.up();
}

/** The camera has come to rest: the frame's box is the same on two reads in a row. */
async function resting(frame: Locator) {
  let last = "";
  await expect
    .poll(async () => {
      const b = JSON.stringify(await frame.boundingBox());
      const same = b === last;
      last = b;
      return same;
    })
    .toBe(true);
}

/** Pan until the frame sits mid-screen, its header clear of the composer. */
async function bringIntoView(page: Page, frame: Locator) {
  for (let i = 0; i < 10; i++) {
    const b = (await frame.boundingBox())!;
    const [dx, dy] = [b.x + b.width / 2 - 720, b.y - 250];
    if (Math.abs(dx) < 120 && Math.abs(dy) < 120) break;
    await page.mouse.move(720, 450);
    await page.mouse.wheel(
      Math.max(-600, Math.min(600, dx)),
      Math.max(-600, Math.min(600, dy)),
    );
    await page.waitForTimeout(200);
  }
  await resting(frame);
}

/**
 * A row of a frame's menu (right-click on its header). A header under 260 px on screen hides its chips and the menu
 * (FR-2), so zoom to the frame (⇧2) first when it is that narrow.
 */
async function frameMenu(page: Page, frame: Locator, item: string) {
  const header = frame.getByTestId("editor-frame-header");
  if (((await frame.boundingBox())?.width ?? 0) < 280) {
    await header.click({ position: { x: 24, y: 10 }, timeout: 15_000 });
    await page.keyboard.press("Shift+@");
    await expect(frame.getByTestId("editor-frame-menu-chip")).toHaveCount(1);
    await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute(
      "data-flying",
      "",
    );
  }
  await header.click({ button: "right", timeout: 15_000 });
  const menu = page.getByTestId("editor-frame-menu");
  await expect(menu).toBeVisible();
  await menu.locator(`[data-item="${item}"]`).click();
  await expect(menu).toHaveCount(0);
}

test("no repo: From a prompt → first draft → ×3 → pick → Make it real, under 5 minutes", async ({
  page,
}, info) => {
  test.setTimeout(TOTAL_MS + 120_000);
  // Under examples/.e2e-* (gitignored) so the starter's @inspa/vite-plugin resolves to this checkout's: the package
  // is not on the public registry yet (ON-7, #1397), and a desktop user's first install fails on it (filed on #1604).
  projects = realpathSync(
    mkdtempSync(join(product, "examples", ".e2e-no-repo-")),
  );
  const at: Partial<Record<Phase, number>> = {};
  // Polish evidence (a screenshot per step for a first-time user) is taken out of the timed window.
  let paused = 0;
  const now = () => Date.now() - paused;
  const shot = async (name: string) => {
    const s0 = Date.now();
    const path = info.outputPath(`no-repo-${name}.png`);
    await page.screenshot({ path });
    await info.attach(`no-repo-${name}.png`, {
      path,
      contentType: "image/png",
    });
    paused += Date.now() - s0;
  };
  // Read outside the timed window: whether the machine is fit to judge a phase on (#1601).
  const machine: MachineReading[] = [await readMachine()];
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
  expect(formWords, "From a prompt's words (C02)").not.toMatch(
    NOT_ON_THIS_PATH,
  );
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
  await expect
    .poll(() => readdirSync(projects).length, { timeout: 30_000 })
    .toBeGreaterThan(0);
  const dir = join(projects, readdirSync(projects)[0]!);
  await expect(page.getByTestId("editor-rail")).toBeVisible({
    timeout: 60_000,
  });
  await expect.poll(() => draftsIn(dir), { timeout: 120_000 }).toHaveLength(1);
  const slug = draftsIn(dir)[0]!;
  await expect(page.locator(`[data-frame-name="${slug}"]`).first()).toBeVisible(
    { timeout: 60_000 },
  );
  at["first-draft"] = now();
  await shot("2-first-draft");
  const runs = page.getByTestId("runs-stack");
  await expect(
    runs.locator(
      `[data-testid="run-card"][aria-label*=${JSON.stringify(`Made the draft ${slug}`)}]`,
    ),
  ).toHaveCount(1, {
    timeout: 30_000,
  });

  // It starts from the inspa starter kit: a prompt draft has no design system of its own.
  const { designSystem } = await call<{ designSystem: { source: string } }>(
    page,
    "GET",
    "/api/explore",
  );
  expect(designSystem.source).toBe("starter");
  // ×3 through the canvas, as a designer does it (PF-Explore 02 Sketch, "×3 when you ask"): rough the page out beside
  // the draft (a header box over a row of plans), marquee the drawing, ×3 on the selection bar.
  const before = new Set(
    (
      await call<{ drafts: Array<{ id: string }> }>(
        page,
        "GET",
        "/api/explore-drafts",
      )
    ).drafts.map((d) => d.id),
  );
  const draftFrame = page.locator(`[data-frame-name="${slug}"]`).first();
  // Pan the screens up for room to draw under them (a wheel pans the canvas).
  await page.mouse.move(720, 450);
  await page.mouse.wheel(0, 600);
  await resting(draftFrame);
  const bottoms = await page
    .locator("[data-frame]")
    .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().bottom));
  const x0 = 400;
  const y0 = Math.max(160, ...bottoms.filter((b) => b < 900)) + 60;
  expect(900 - y0, "room under the screens").toBeGreaterThan(380);
  await page.keyboard.press("r");
  await drag(page, [x0, y0], [x0 + 320, y0 + 50]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("r");
  await drag(page, [x0, y0 + 80], [x0 + 320, y0 + 280]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("v");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-layer]")).toHaveCount(2);
  await drag(page, [x0 - 20, y0 - 30], [x0 + 340, y0 + 300]);
  const x3 = page.getByTestId("editor-selbar-make-this-x3");
  await expect(x3).toHaveText("×3");
  await shot("3-drawn");
  await x3.click();
  await expect(
    page
      .getByTestId("editor-toast")
      .filter({ hasText: "Made 3 lo-fi drafts to pick from" }),
  ).toBeVisible({ timeout: 45_000 });
  const set = (
    await call<{ drafts: Array<{ id: string }> }>(
      page,
      "GET",
      "/api/explore-drafts",
    )
  ).drafts.filter((d) => !before.has(d.id));
  expect(set.map((d) => d.id.slice(-2)).sort(), "three drafts").toEqual([
    "-a",
    "-b",
    "-c",
  ]);
  const stem = set[0]!.id.slice(0, -2);
  const frame = (l: string) =>
    page.locator(`[data-frame="explore:${stem}-${l}"]`);
  for (const l of ["a", "b", "c"])
    await expect(frame(l)).toHaveCount(1, { timeout: 30_000 });
  // The rough drawing has done its job: clear it, so it doesn't sit over the drafts' headers.
  const marks = page.locator("[data-layer]");
  for (let i = 0; i < 4 && (await marks.count()) > 0; i++) {
    await marks.first().click({ timeout: 15_000 });
    await page.keyboard.press("Delete");
  }
  await expect(marks).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Pick B from its header chip (V3-02 › Header chips: they show on hover).
  await bringIntoView(page, frame("b"));
  const pickB = frame("b").getByTestId("editor-frame-pick-explore");
  const bb = (await frame("b").boundingBox())!;
  await page.mouse.move(
    bb.x + bb.width / 2,
    bb.y + Math.min(bb.height / 2, 200),
  );
  await expect(pickB).toBeVisible();
  await shot("4-three-drafts");
  await pickB.click();
  await expect(frame("b").getByTestId("editor-frame-pick-explore")).toHaveCount(
    0,
    { timeout: 15_000 },
  );
  await expect
    .poll(async () =>
      (
        await call<{ drafts: Array<{ id: string; rejected?: boolean }> }>(
          page,
          "GET",
          "/api/explore-drafts",
        )
      ).drafts
        .filter((d) => d.id.startsWith(`${stem}-`) && d.rejected)
        .map((d) => d.id)
        .sort(),
    )
    .toEqual([`${stem}-a`, `${stem}-c`]);
  at.pick = now();
  await shot("5-picked");

  // Make it real in Drafts from B's frame menu: it moves into inspa/drafts/.
  await bringIntoView(page, frame("b"));
  await frameMenu(page, frame("b"), "makeReal");
  await expect(
    page
      .getByTestId("editor-toast")
      .filter({ hasText: /^Made .+ real as the draft / }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(frame("b")).toHaveCount(0, { timeout: 15_000 });
  // The pick's files are on disk, a screen draft of its own beside the first one.
  await expect.poll(() => draftsIn(dir).length, { timeout: 15_000 }).toBe(2);
  at.accepted = now();
  await shot("6-made-real");

  machine.push(await readMachine());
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
    `phase        ms       budget`,
    ...PHASES.map(
      (p) =>
        `${p.padEnd(12)} ${String(ms[p]).padStart(6)}   ${String(budget[p]).padStart(6)}`,
    ),
    `total        ${String(total).padStart(6)}   ${String(TOTAL_MS).padStart(6)}`,
  ].join("\n");
  console.log(
    `\nNo repo, first accepted change (#1604, DX-17), starter kit:\n${table}\n`,
  );
  await info.attach("no-repo-first-change.txt", {
    body: table,
    contentType: "text/plain",
  });
  info.annotations.push({
    type: "timing",
    description: `no-repo ${JSON.stringify({ ...ms, total })}`,
  });
  expect(
    total,
    `no repo, first accepted change over 5 minutes:\n${table}`,
  ).toBeLessThan(TOTAL_MS);
  const results: Result[] = PHASES.map((p) => {
    const within = ms[p] <= allowedMs(budget[p], 0, rules.tolerance ?? 0);
    return {
      key: p,
      label: `no-repo: ${p}`,
      budget: budget[p],
      rounds: [ms[p]],
      machine,
      verdict: finalVerdict(within ? "ok" : "over", machine),
    };
  });
  await conclude(
    "No repo, first accepted change (#1604, DX-17): phases against e2e/no-repo-first-change-budget.json",
    results,
    info,
  );
});
