// Playwright project `first-change` (derived from this file, see e2e/projects.mjs): time to first change (#1392,
// master doc › PM-Specs-ON: ON-6), the product's 5-minute promise measured on machine time. Per stack, through the
// desktop launcher (`inspa desktop`, e2e/launcher-helpers.ts) with the fake agent and no agent call:
// launch the launcher → open the project's folder → its dev server runs and the editor opens → a canvas frame's overlay
// is ready → click an element (selected) → double-click its text, type, ↵ (a direct edit) → the source file has the new
// text. Then, out of the timed window, a reload of the editor still shows it.
//
// Phases, each from the end of the previous one:
//   launch   spawn `inspa desktop` → it prints its URL
//   open     the launcher's page loaded, the folder path submitted → its first step ("Starting your app") shows
//   dev      → the browser is on the editor (another origin): the app's dev server and the project's editor run
//   overlay  → a canvas frame's app overlay posted `inspa:ready` (the editor can select)
//   select   → a click on the element selects it (the selection box)
//   edit     → double-click, type, ↵: /api/text-edit answered 200 and the file on disk has the new text
// Budgets: e2e/first-change-budget.json, one row per stack (median measured + 25%, 1000 ms floor, the style of
// e2e/startup-budget.json). A stack's total must stay under 60 s, always.
// The phases are held the way startup-perf.spec.ts and perf.spec.ts hold theirs (#1601, e2e/perf-fitness.ts), since
// this spec too runs on the shared e2e shards next to other specs (#1135: judged as plain wall-clock limits, in their
// first hour on CI vite was over in 5 of 10 attempts and next16 in 6 of 10, on unrelated PRs, select and edit by up
// to 3x on a contended shard). A phase fails over its budget as written plus perf-budgets.json's `tolerance` (20%, CI runner noise) only
// when the machine read fit before the launch and after the edit, and the failure names the phase that grew; over on
// a busy machine is "perf not measured: machine busy", a skip, never a pass. Budgets are never scaled. They were
// measured on Linux, so they are held there; macOS and Windows report their phases and are held to the total. One run per
// stack is one round (the whole flow takes 10 to 30 s), so a phase is judged on that run alone.
//
// Stacks: Vite (react-router-app, a copy under examples/ so the repo's vite resolves), Next 16 (next16-app) and webpack
// (webpack-app; installed once in the compat harness cache by scripts/compat/lib/prepare.mjs, as
// onboarding-fixtures.spec.ts does, so its bundler never sees the monorepo's node_modules; a cache entry of its own, so
// a parallel onboarding-fixtures run never shares its folder or its dev server). Each opens with a saved
// one-screen canvas, so the frame is the live app, not a snapshot.
// Until #1388 lands the launcher's gate refuses a webpack folder ("doesn't look like an app"): that stack is then an
// expected failure naming #1388, decided by what the launcher answers, so it turns green by itself once #1388 merges.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
// @ts-expect-error the compat harness is plain .mjs with no declarations
import * as compat from "../scripts/compat/lib/prepare.mjs";
import { designDir, makeDemoCopy, product, removeDir, seedWorkspace } from "./helpers";
import { openFolder, startLauncher, type E2eLauncher } from "./launcher-helpers";
import { conclude, config as rules, type MachineReading, readMachine, type Result } from "./perf-fitness";
import { allowedMs, finalVerdict } from "./perf-stats.mjs";

const PHASES = ["launch", "open", "dev", "overlay", "select", "edit"] as const;
type Phase = (typeof PHASES)[number];
const TOTAL_MS = 60_000;

interface Stack {
  /** The row in first-change-budget.json. */
  key: "vite" | "next16" | "webpack";
  fixture: string;
  install: "workspace" | "lockfile";
  route: string;
  /** The element to select and edit: literal JSX text (text that comes from data can't be typed over). */
  selector: string;
  from: string;
  to: string;
  /** The file the edit lands in, relative to the project. */
  file: string;
  /** The launcher refuses this stack's folder until this ticket is merged: a refusal is an expected failure. */
  gatedBy?: number;
}

const STACKS: Stack[] = [
  {
    key: "vite",
    fixture: "react-router-app",
    install: "workspace",
    route: "/",
    selector: "h1",
    from: "Home",
    to: "Welcome",
    file: "src/screens/HomePage.tsx",
  },
  {
    key: "next16",
    fixture: "next16-app",
    install: "lockfile",
    route: "/invoices",
    selector: "h1.page-title",
    from: "Invoices",
    to: "Bills",
    file: "app/invoices/page.jsx",
  },
  // The webpack app's heading comes from data ({screen.title}); its nav link's text is written in the JSX.
  {
    key: "webpack",
    fixture: "webpack-app",
    install: "lockfile",
    route: "/invoices",
    selector: 'nav a[href="/clients"]',
    from: "Clients",
    to: "Customers",
    file: "src/App.tsx",
    gatedBy: 1388,
  },
];

const budgetFile = JSON.parse(readFileSync(new URL("./first-change-budget.json", import.meta.url), "utf8")) as {
  budgetMs: Record<Stack["key"], Record<Phase, number> | null>;
};

test.describe.configure({ retries: 0 });

/** A working copy of the fixture, its own git repo, with a one-screen canvas at the stack's route. */
async function prepare(s: Stack, worker: number): Promise<{ dir: string; owned: boolean }> {
  const workspace = {
    schemaVersion: 1,
    screens: [
      {
        id: "s1",
        route: s.route,
        viewport: "desktop",
        x: 0,
        y: 0,
        w: 1280,
        h: 800,
      },
    ],
  };
  const source = join(product, "e2e", "fixtures", s.fixture);
  if (s.install === "workspace") {
    const dir = makeDemoCopy(`.e2e-first-change-${s.key}-`, source);
    seedWorkspace(dir, workspace);
    return { dir, owned: true };
  }
  const release = (await compat.acquireLock()) as () => Promise<void> | void;
  try {
    // One cache entry per parallel worker (#1635): prepare wipes the entry's sources, so two workers on one entry
    // would delete each other's running app and its edit. Worker 0 keeps the entry's old name.
    const name = `e2e-first-change-${s.fixture}${worker ? `-w${worker}` : ""}`;
    const { workDir } = compat.prepareLockfileFixture(source, name, {
      log: (m: string) => console.log(m),
    }) as { workDir: string };
    compat.gitBaseline(workDir);
    seedWorkspace(workDir, workspace);
    return { dir: workDir, owned: false };
  } finally {
    await release();
  }
}

/** The page-space rectangle of `selector`'s first match inside the canvas frame. */
async function appRect(page: Page, selector: string) {
  const frame = page.locator("[data-frame] iframe").first();
  const f = await frame.evaluate((el: HTMLIFrameElement) => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, k: r.width / el.offsetWidth };
  });
  const r = await frame
    .contentFrame()
    .locator(selector)
    .first()
    .evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height };
    });
  return {
    x: f.x + (r.x + r.width / 2) * f.k,
    y: f.y + (r.y + r.height / 2) * f.k,
  };
}

for (const s of STACKS) {
  test.describe(s.key, () => {
    let launcher: E2eLauncher | undefined;
    let dir = "";
    let owned = false;

    test.afterAll(async () => {
      if (launcher) await launcher.close();
      if (dir) {
        // The lockfile copies live in the harness cache and are reused: put the edited file back.
        if (!owned) gitRestore(dir, s.file);
        else await removeDir(dir);
      }
    });

    test(`${s.key}: launcher → open → select → direct edit lands within budget`, async ({ page }, info) => {
      test.setTimeout(600_000);
      ({ dir, owned } = await prepare(s, info.parallelIndex));
      const before = readFileSync(join(designDir(dir), s.file), "utf8");
      expect(before).toContain(`>${s.from}<`);

      const at: Partial<Record<Phase, number>> = {};
      // Read outside the timed window: whether the machine is fit to judge a phase on (#1601).
      const machine: MachineReading[] = [await readMachine()];
      const t0 = Date.now();
      launcher = await startLauncher();
      at.launch = Date.now();

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript(() => {
        try {
          localStorage.setItem("inspa.editor.welcomed", "1");
        } catch {
          // Storage blocked: the toast just shows.
        }
        window.addEventListener("message", (e: MessageEvent) => {
          const w = window as unknown as { __readyAt?: number };
          if (w.__readyAt !== undefined || (e.data as { type?: string })?.type !== "inspa:ready") return;
          const frames = Array.from(document.querySelectorAll<HTMLIFrameElement>("[data-frame] iframe"));
          if (frames.some((fr) => fr.contentWindow === e.source)) w.__readyAt = Date.now();
        });
      });
      await page.goto(launcher.url);
      const launcherOrigin = new URL(launcher.url).origin;
      const onEditor = page.waitForURL((to) => to.origin !== launcherOrigin, {
        timeout: 240_000,
        waitUntil: "commit",
      });
      onEditor.catch(() => {});
      // The launcher's open answer carries the support matrix's note for the stack (#1532, ON-2); kept to check below.
      // Read on the way to the page: once the page has moved on to the editor, the browser no longer has the answer.
      const openAnswers: unknown[] = [];
      await page.route(/\/api\/launcher\/(open|devserver\/session)$/, async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        const answer = await route.fetch({ timeout: 0 });
        const body = await answer.text();
        if (answer.ok()) openAnswers.push(JSON.parse(body));
        await route.fulfill({ response: answer, body });
      });
      await openFolder(page, dir);
      const refused = page.getByText(/doesn.t look like an app/i);
      const started = page.getByTestId("launcher-setup");
      await expect(started.or(refused).first()).toBeVisible({
        timeout: 60_000,
      });
      if (s.gatedBy && (await refused.isVisible())) {
        test.fail(true, `#${s.gatedBy}: the launcher's gate refuses a ${s.key} folder until it lands`);
        throw new Error(`the launcher refused the ${s.fixture} folder: ${await refused.first().textContent()}`);
      }
      at.open = Date.now();
      await onEditor;
      at.dev = Date.now();
      if (s.key === "next16") {
        // Next 16 runs on Turbopack: the launcher says what the matrix's App Router + Turbopack row says (#1532).
        const notes = openAnswers.map((a) => (a as { note?: { text?: string } } | null)?.note?.text).filter(Boolean);
        expect(notes[0]).toMatch(/^Next\.js, App Router, Turbopack, React 19\.\d+\.\d+, without a build plugin: partly supported \(#950\): /);
      }
      await page.waitForFunction(() => (window as unknown as { __readyAt?: number }).__readyAt !== undefined, null, { timeout: 180_000 });
      at.overlay = (await page.evaluate(() => (window as unknown as { __readyAt: number }).__readyAt)) as number;

      const doc = page.locator("[data-frame] iframe").first().contentFrame();
      const target = doc.locator(s.selector).first();
      await expect(target).toHaveText(s.from, { timeout: 30_000 });
      await expect(target).toHaveAttribute("data-inspa-src", /:\d+:\d+$/, {
        timeout: 30_000,
      });
      // Hover the way a pointer does: it keeps moving (#1635). The editor hit-tests a move on the frame's boxes and asks
      // the frame for fresh ones when the pointer comes into it; one still move that lands while those boxes are
      // stale or in flight (a frame reload, the camera's fit) can leave no outline for good on a loaded shard (next16's
      // reds on CI, 11 Dec: `editor-hover` hidden for 15 s after one move). So come into the frame from outside onto where the element is now, until the outline shows.
      await page.keyboard.press("e"); // the starting tool is Move
      const hover = page.getByTestId("editor-hover");
      await expect(async () => {
        const m = await appRect(page, s.selector);
        await page.mouse.move(m.x, 4);
        await page.mouse.move(m.x, m.y, { steps: 4 });
        await expect(hover).toBeVisible({ timeout: 400 });
      }).toPass({ timeout: 15_000, intervals: [0, 100, 250] });
      await page.mouse.down();
      await page.mouse.up();
      await expect(page.getByTestId("editor-sel")).toHaveCount(1, {
        timeout: 15_000,
      });
      at.select = Date.now();

      // The inspector may ease the camera once something is selected: double-click where the text is now.
      // Settled = no flight running, and the frame still between two painted frames in the page itself (#1815's
      // screen-routers settle): a frame that is still moving moves between them, whatever the CPU.
      await expect(page.getByTestId("editor-canvas")).not.toHaveAttribute("data-flying", "");
      await expect
        .poll(() =>
          page
            .locator("[data-frame] iframe")
            .first()
            .evaluate(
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
      const n = await appRect(page, s.selector);
      await page.mouse.dblclick(n.x, n.y);
      await expect(doc.locator(`${s.selector}[contenteditable]`)).toHaveCount(1, { timeout: 10_000 });
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type(s.to);
      const typed = page.waitForResponse((r) => r.request().method() === "POST" && /^\/api\/text-edit$/.test(new URL(r.url()).pathname));
      await page.keyboard.press("Enter");
      expect((await typed).status()).toBe(200);
      const source = () => readFileSync(join(designDir(dir), s.file), "utf8");
      await expect.poll(source, { timeout: 15_000, intervals: [50] }).toContain(`>${s.to}<`);
      at.edit = Date.now();
      machine.push(await readMachine());

      // Out of the timed window: the frame shows it, and it survives a reload of the editor.
      await expect(target).toHaveText(s.to, { timeout: 15_000 });
      await page.reload();
      await expect(page.locator("[data-frame] iframe").first().contentFrame().locator(s.selector).first()).toHaveText(s.to, { timeout: 60_000 });
      expect(source()).toContain(`>${s.to}<`);

      const ms = {} as Record<Phase, number>;
      let prev = t0;
      for (const p of PHASES) {
        ms[p] = at[p]! - prev;
        prev = at[p]!;
      }
      const total = prev - t0;
      const budget = budgetFile.budgetMs[s.key];
      const table = [
        `phase    ms       budget`,
        ...PHASES.map((p) => `${p.padEnd(8)} ${String(ms[p]).padStart(6)}   ${budget ? String(budget[p]).padStart(6) : "     -"}`),
        `total    ${String(total).padStart(6)}   ${String(TOTAL_MS).padStart(6)}`,
      ].join("\n");
      console.log(`\nTime to first change (#1392), ${s.key} (${s.fixture}):\n${table}\n`);
      await info.attach(`first-change-${s.key}.txt`, {
        body: table,
        contentType: "text/plain",
      });
      info.annotations.push({
        type: "timing",
        description: `${s.key} ${JSON.stringify({ ...ms, total })}`,
      });

      expect(total, `${s.key}: time to first change over ${TOTAL_MS} ms:\n${table}`).toBeLessThan(TOTAL_MS);
      if (!budget) return;
      // Each phase as one round of a perf-fitness metric: conclude() prints the table (budget as written, the line it
      // fails at, the machine), fails naming the phase that grew on a fit machine, and skips on a busy one.
      const results: Result[] = PHASES.map((p) => {
        const within = ms[p] <= allowedMs(budget[p], 0, rules.tolerance ?? 0);
        return {
          key: p,
          label: `${s.key}: ${p}`,
          budget: budget[p],
          enforce: process.platform === "linux",
          rounds: [ms[p]],
          machine,
          verdict: finalVerdict(within ? "ok" : "over", machine),
        };
      });
      await conclude(`Time to first change (#1392), ${s.key}: phases against e2e/first-change-budget.json`, results, info);
    });
  });
}

function gitRestore(dir: string, file: string): void {
  try {
    execFileSync("git", ["checkout", "--", file], {
      cwd: dir,
      stdio: "ignore",
    });
  } catch {
    // Nothing to put back.
  }
}
