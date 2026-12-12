// Playwright project `first-accepted` (derived from this file, see e2e/projects.mjs): install to first accepted change
// (#1530, master doc › PM-Specs-ON: ON-8), the founder's bar: open an app, prompt, see the result, accept it, measured
// on machine time. first-change.spec.ts (ON-6) measures the same start to a direct edit; this one goes on to a prompt.
// Per stack, through what the desktop app runs on its first launch: the Tauri shell spawns
// `inspa desktop --port 0 --no-open --json` (apps/desktop/src-tauri/src/launcher.rs), which e2e/launcher-helpers.ts
// starts on a fresh folder of its own (a fresh profile: no recent projects, no sign-ins), with the fake agent:
// launch → open the project's folder → its dev server runs and the editor opens → a canvas frame's overlay is ready
// (first frame) → click the heading, ⌘K, type a prompt, ↵ (prompt sent) → the run's line says Landed (run landed) →
// the change is accepted: the run's History step is recorded and the source file has the agent's edit.
// Then, out of the timed window, a reload of the editor still shows it.
//
// Accept: a run that lands is a change (Terms › Change: History lists it, Undo takes it back). inspa has no Keep step
// after a single run (Decisions: direct edits first; the default Visual only leash lands a visual edit at once); only a
// behaviour change is held for Allow (RN-5). So the spec clicks Allow when the run's line asks for it, and otherwise
// takes the landed change, recorded in History and in source, as the accepted one.
//
// The desktop bundle: `INSPA_E2E_DESKTOP_RESOURCES=<apps/desktop/src-tauri/resources>` runs a built bundle's own
// Node and CLI (apps/desktop/scripts/bundle-runtime.mjs builds them, on macOS and Windows only) instead of this
// repo's, exactly as the shell does. Without it (CI on Linux, where there is no bundle) it runs the repo's built CLI,
// the command a debug build of the shell runs. The report says which.
//
// Phases, each from the end of the previous one:
//   launch    spawn `inspa desktop` → it prints its URL
//   open      the launcher's page loaded, the folder path submitted → its first step ("Starting your app") shows
//   dev       → the browser is on the editor (another origin): the app's dev server and the project's editor run
//   frame     → a canvas frame's app overlay posted `inspa:ready`: the first frame is live and selectable
//   prompt    → click the heading (selected), ⌘K, type the prompt, ↵: POST /api/edit sent
//   landed    → the run's line says Landed (or Needs you, then Allow is clicked and it lands)
//   accepted  → the run's History step is recorded and the file on disk has the agent's edit
// Budgets: e2e/first-accepted-budget.json, one row per stack (median measured + 25%, 1000 ms floor, like ON-6's
// e2e/first-change-budget.json). A stack's total must stay under 90 s of machine time, always (ON-8: the other
// minutes of the five are the person's). Phases are judged as first-change.spec.ts judges its own (#1601,
// e2e/perf-fitness.ts): over budget fails only on a machine that read fit; on a busy one it is skipped, never passed.
//
// Stacks: Vite (react-router-app, a copy under examples/) and Next 16 (next16-app, installed once in the compat
// harness cache under a key of its own, so first-change's and onboarding-fixtures' copies are never shared).
// "Try it on a sample app" (ON-5, #1393/#1396) replaces the Vite fixture once it lands.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
// @ts-expect-error the compat harness is plain .mjs with no declarations
import * as compat from "../scripts/compat/lib/prepare.mjs";
import { makeDemoCopy, product, removeDir, seedWorkspace } from "./helpers";
import { desktopBundleRuntime, startLauncher, type E2eLauncher } from "./launcher-helpers";
import { conclude, config as rules, type MachineReading, readMachine, type Result } from "./perf-fitness";
import { allowedMs, finalVerdict } from "./perf-stats.mjs";

const PHASES = ["launch", "open", "dev", "frame", "prompt", "landed", "accepted"] as const;
type Phase = (typeof PHASES)[number];
const TOTAL_MS = 90_000;
/** What the fake agent writes on the element it edits (packages/core/src/agent/fake.ts, `fakeEditFor(0)`). */
const FAKE_MARK = 'data-inspa-edit="a"';
/**
 * #1586: the composer sends a prompt's location with no selection token on a project without the build plugin (every
 * folder the launcher opens zero-config), and /api/edit refuses it (409 `no-token`). Until it lands that refusal is an
 * expected failure naming it, decided by what the server answers, so the stacks turn green by themselves once it merges.
 */
const GATED_BY = 1586;

interface Stack {
  /** The row in first-accepted-budget.json. */
  key: "vite" | "next16";
  fixture: string;
  install: "workspace" | "lockfile";
  route: string;
  /** The element to select and prompt on: written in JSX in `file`. */
  selector: string;
  text: string;
  /** The file the agent's edit lands in, relative to the project. */
  file: string;
}

const STACKS: Stack[] = [
  { key: "vite", fixture: "react-router-app", install: "workspace", route: "/", selector: "h1", text: "Home", file: "src/screens/HomePage.tsx" },
  {
    key: "next16",
    fixture: "next16-app",
    install: "lockfile",
    route: "/invoices",
    selector: "h1.page-title",
    text: "Invoices",
    file: "app/invoices/page.jsx",
  },
];

const PROMPT = "Make this heading stand out";

const budgetFile = JSON.parse(readFileSync(new URL("./first-accepted-budget.json", import.meta.url), "utf8")) as {
  budgetMs: Record<Stack["key"], Record<Phase, number> | null>;
};

/** A built desktop bundle's resources folder, when given: its runtime runs the launcher. */
const bundle = process.env.INSPA_E2E_DESKTOP_RESOURCES;
const runtime = bundle ? desktopBundleRuntime(bundle) : undefined;
const runsOn = runtime ? `desktop bundle ${bundle}` : "repo CLI (no desktop bundle on this machine)";

test.describe.configure({ retries: 0 });

/** A working copy of the fixture, its own git repo, with a one-screen canvas at the stack's route. */
async function prepare(s: Stack): Promise<{ dir: string; owned: boolean }> {
  const workspace = { schemaVersion: 1, screens: [{ id: "s1", route: s.route, viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] };
  const source = join(product, "e2e", "fixtures", s.fixture);
  if (s.install === "workspace") {
    const dir = makeDemoCopy(`.e2e-first-accepted-${s.key}-`, source);
    seedWorkspace(dir, workspace);
    return { dir, owned: true };
  }
  const release = (await compat.acquireLock()) as () => Promise<void> | void;
  try {
    const { workDir } = compat.prepareLockfileFixture(source, `e2e-first-accepted-${s.fixture}`, { log: (m: string) => console.log(m) }) as { workDir: string };
    compat.gitBaseline(workDir);
    seedWorkspace(workDir, workspace);
    return { dir: workDir, owned: false };
  } finally {
    await release();
  }
}

/** The page-space centre of `selector`'s first match inside the canvas frame. */
async function appPoint(page: Page, selector: string) {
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
  return { x: f.x + (r.x + r.width / 2) * f.k, y: f.y + (r.y + r.height / 2) * f.k };
}

for (const s of STACKS) {
  test.describe(s.key, () => {
    let launcher: E2eLauncher | undefined;
    let dir = "";
    let owned = false;

    test.afterAll(async () => {
      if (launcher) await launcher.close();
      if (dir) {
        // The lockfile copy lives in the harness cache (its sources are copied fresh on the next prepare): put the
        // edited file back anyway, so the cache never holds an agent's edit between runs.
        if (!owned) gitRestore(dir, s.file);
        else await removeDir(dir);
      }
    });

    test(`${s.key}: first launch → open → prompt → run lands → accepted within budget`, async ({ page }, info) => {
      test.setTimeout(600_000);
      if (runtime) expect(existsSync(runtime.node) && existsSync(runtime.cli), `no desktop bundle runtime in ${bundle}`).toBe(true);
      ({ dir, owned } = await prepare(s));
      const source = () => readFileSync(join(dir, s.file), "utf8");
      expect(source()).toContain(`>${s.text}<`);
      expect(source()).not.toContain(FAKE_MARK);

      const at: Partial<Record<Phase, number>> = {};
      // Read outside the timed window: whether the machine is fit to judge a phase on (#1601).
      const machine: MachineReading[] = [await readMachine()];
      const t0 = Date.now();
      launcher = await startLauncher(runtime ? { runtime } : {});
      at.launch = Date.now();

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.addInitScript(() => {
        window.addEventListener("message", (e: MessageEvent) => {
          const w = window as unknown as { __readyAt?: number };
          if (w.__readyAt !== undefined || (e.data as { type?: string })?.type !== "inspa:ready") return;
          const frames = Array.from(document.querySelectorAll<HTMLIFrameElement>("[data-frame] iframe"));
          if (frames.some((fr) => fr.contentWindow === e.source)) w.__readyAt = Date.now();
        });
      });
      await page.goto(launcher.url);
      // A first launch: nothing to reopen, the folder field is the way in.
      await expect(page.getByText(s.fixture)).toHaveCount(0);
      const field = page.getByLabel("Folder path");
      await field.fill(dir);
      const launcherOrigin = new URL(launcher.url).origin;
      const onEditor = page.waitForURL((to) => to.origin !== launcherOrigin, { timeout: 240_000, waitUntil: "commit" });
      onEditor.catch(() => {});
      await field.press("Enter");
      await expect(page.getByRole("heading", { name: "Starting your app" })).toBeVisible({ timeout: 60_000 });
      at.open = Date.now();
      // A stack the support matrix has a note for (Next 16 on Turbopack) shows it once before the editor (#1617, ON-2):
      // go on past it the way a person does. Other stacks go straight to the editor, and the click is dropped.
      await Promise.race([
        onEditor,
        page
          .getByRole("button", { name: "Open the project" })
          .click({ timeout: 240_000 })
          .catch(() => {}),
      ]);
      await onEditor;
      at.dev = Date.now();
      await page.waitForFunction(() => (window as unknown as { __readyAt?: number }).__readyAt !== undefined, null, { timeout: 180_000 });
      at.frame = (await page.evaluate(() => (window as unknown as { __readyAt: number }).__readyAt)) as number;

      // A first-time person: the editor's welcome toast is there; it must not stand in the way of a click.
      const doc = page.locator("[data-frame] iframe").first().contentFrame();
      const target = doc.locator(s.selector).first();
      await expect(target).toHaveText(s.text, { timeout: 30_000 });
      await expect(target).toHaveAttribute("data-inspa-src", /:\d+:\d+$/, { timeout: 30_000 });
      // A plain click selects the screen's page component (depth follows the file); ⌘-click (Ctrl) reaches the
      // heading itself, so the prompt is about what the person points at (OverlayLayer: "⌘ reaches the deepest one").
      const m = await appPoint(page, s.selector);
      await page.keyboard.down("ControlOrMeta");
      await page.mouse.move(m.x, m.y);
      await expect(page.getByTestId("editor-hover")).toBeVisible({ timeout: 15_000 });
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.up("ControlOrMeta");
      await expect(page.getByTestId("editor-sel")).toHaveCount(1, { timeout: 15_000 });
      await page.keyboard.press("ControlOrMeta+k");
      await expect(page.getByTestId("composer-input")).toBeFocused();
      await expect(page.getByTestId("composer-noagent")).toHaveCount(0);
      await page.keyboard.type(PROMPT);
      const sent = page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/edit");
      await page.keyboard.press("Enter");
      const request = await sent;
      at.prompt = Date.now();
      const body = request.postDataJSON() as { prompt: string; selection?: { src: string } };
      const answer = await request.response();
      if (answer?.status() === 409) {
        const why = (await answer.json().catch(() => ({}))) as { reason?: string; why?: string; error?: string };
        if (why.why === "no-token") {
          // How far the flow got before the gate, so a run on the desktop bundle still says which phases it reached.
          let prev = t0;
          const reached: string[] = [];
          for (const p of PHASES) {
            if (at[p] === undefined) break;
            reached.push(`${p.padEnd(9)} ${String(at[p]! - prev).padStart(6)}`);
            prev = at[p]!;
          }
          console.log(
            `\nInstall to first accepted change (#1530), ${s.key} (${s.fixture}), reached before #${GATED_BY}:\nruns on: ${runsOn}\n${reached.join("\n")}\n`,
          );
          test.fail(true, `#${GATED_BY}: a prompt on a project without the build plugin goes with no selection token`);
          throw new Error(`#${GATED_BY}: /api/edit refused the prompt's location (${body.selection?.src}): ${why.error}`);
        }
      }
      expect(body.prompt).toContain(PROMPT);
      expect(body.selection?.src ?? "", JSON.stringify(body.selection)).toContain(s.file);

      const line = page
        .getByTestId("runs-stack")
        .getByTestId("runs-lines")
        .locator(`[data-testid="run-card"][aria-label*=${JSON.stringify(PROMPT)}]`);
      // Held for Allow (a step the leash holds): accept it once, the way the person does, and wait for it to land.
      // What the server answered to the held-run calls, so a run still held after Allow says why.
      const heldCalls: string[] = [];
      page.on("response", (r) => {
        const path = new URL(r.url()).pathname;
        if (!path.startsWith("/api/runs/")) return;
        void r.text().then(
          (t) => heldCalls.push(`${r.request().method()} ${path} → ${r.status()} ${t.slice(0, 300)}`),
          () => heldCalls.push(`${r.request().method()} ${path} → ${r.status()}`),
        );
      });
      let allowed = false;
      const allow = line.getByTestId("run-allow");
      const landed = expect
        .poll(
          async () => {
            const status = await line.getAttribute("data-status");
            if (!allowed && status === "need" && (await allow.isVisible()) && (await allow.isEnabled())) {
              await allow.click();
              allowed = true;
            }
            return status;
          },
          { timeout: 120_000, intervals: [50] },
        )
        .toBe("landed");
      try {
        await landed;
      } catch (e) {
        // A run that never lands says why: the card's words and what the server answered to Allow. (#1530 part 2:
        // next16's run was held, and its Allow refused as a conflict, because the fixture had no .gitignore and the
        // dev server's .next/ log counted as a changed file; next16-app now has create-next-app's .gitignore.)
        const said = await page
          .getByTestId("run-approval-error")
          .allTextContents()
          .catch(() => []);
        const card = await line.innerText().catch(() => "");
        const why = `${s.key}: Allow clicked: ${allowed}; the card reads ${JSON.stringify(card)}; its error ${JSON.stringify(said)}; held-run calls:\n  ${heldCalls.join("\n  ")}\n`;
        console.log(`\n${why}`);
        writeFileSync(info.outputPath(`first-accepted-${s.key}-held.txt`), why);
        throw e;
      }
      at.landed = Date.now();
      await expect(line).toHaveAttribute("data-step", /\S/, { timeout: 30_000 });
      await expect.poll(source, { timeout: 15_000, intervals: [50] }).toContain(FAKE_MARK);
      at.accepted = Date.now();
      machine.push(await readMachine());

      // Out of the timed window: the person sees it in the frame, and it survives a reload of the editor.
      await expect(target).toHaveAttribute("data-inspa-edit", "a", { timeout: 30_000 });
      await page.screenshot({ path: info.outputPath(`first-accepted-${s.key}.png`) });
      await page.reload();
      await expect(page.locator("[data-frame] iframe").first().contentFrame().locator(s.selector).first()).toHaveAttribute("data-inspa-edit", "a", {
        timeout: 60_000,
      });
      expect(source()).toContain(FAKE_MARK);
      expect(source()).toContain(`>${s.text}<`);

      const ms = {} as Record<Phase, number>;
      let prev = t0;
      for (const p of PHASES) {
        ms[p] = at[p]! - prev;
        prev = at[p]!;
      }
      const total = prev - t0;
      const budget = budgetFile.budgetMs[s.key];
      const table = [
        `runs on: ${runsOn}${allowed ? "; the run was held for Allow" : ""}`,
        `phase     ms       budget`,
        ...PHASES.map((p) => `${p.padEnd(9)} ${String(ms[p]).padStart(6)}   ${budget ? String(budget[p]).padStart(6) : "     -"}`),
        `total     ${String(total).padStart(6)}   ${String(TOTAL_MS).padStart(6)}`,
      ].join("\n");
      console.log(`\nInstall to first accepted change (#1530), ${s.key} (${s.fixture}):\n${table}\n`);
      await info.attach(`first-accepted-${s.key}.txt`, { body: table, contentType: "text/plain" });
      info.annotations.push({ type: "timing", description: `${s.key} ${JSON.stringify({ ...ms, total })}` });

      expect(total, `${s.key}: install to first accepted change over ${TOTAL_MS} ms:\n${table}`).toBeLessThan(TOTAL_MS);
      if (!budget) return;
      const results: Result[] = PHASES.map((p) => {
        const within = ms[p] <= allowedMs(budget[p], 0, rules.tolerance ?? 0);
        return { key: p, label: `${s.key}: ${p}`, budget: budget[p], rounds: [ms[p]], machine, verdict: finalVerdict(within ? "ok" : "over", machine) };
      });
      await conclude(`Install to first accepted change (#1530), ${s.key}: phases against e2e/first-accepted-budget.json`, results, info);
    });
  });
}

function gitRestore(dir: string, file: string): void {
  try {
    execFileSync("git", ["checkout", "--", file], { cwd: dir, stdio: "ignore" });
  } catch {
    // Nothing to put back.
  }
}
