// Playwright project `startup-perf` (derived from this file, see e2e/projects.mjs): `npx inspa` cold start (#976): spawn the CLI on a copy of examples/ledgerly with the fake agent, 3 runs → median time per phase (CLI boot, dev server, Inspa server listening, UI HTML served, overlay `inspa:ready`) within e2e/startup-budget.json; starts `inspa` itself
//
// Phases, each measured from the end of the previous one (the CLI prints a line at each step):
//   boot     process spawned → "Starting your dev server" (node + the CLI's own imports + project lock)
//   dev      → "Dev server running at" (the app's `npm run dev`)
//   listen   → "Inspa is running at" (the Inspa server is listening)
//   ui       → the browser has the UI's HTML (page.goto, waitUntil "commit")
//   overlay  → a canvas frame's app overlay posted `inspa:ready` to the UI (the editor can select)
// The copy has a saved canvas of one `/` screen (seedWorkspace), so every run opens the same project: one frame,
// fitted at a zoom where it is the live app (master doc › SH-3). Without one, the first run lays the canvas out from
// the app's routes (four pages, #1374) and the later runs open at a fit zoom below 40% where the frames are
// snapshots, so no app loads and nothing is ready to time. Only a message from a canvas frame's iframe counts.
// Budgets (e2e/startup-budget.json) = the median measured when this spec landed + 25% (1000 ms floor). A failure names the slow
// phase. When a phase legitimately gets slower, re-measure (the spec prints the numbers) and raise its budget in
// the same PR, with why.
// A busy machine starts everything slowly, so the budgets are held the way perf.spec.ts holds its own (#1601,
// e2e/perf-fitness.ts): the 3 runs are one round and a phase is judged by the median of three rounds' medians
// against its budget as written, with no retry; "perf not measured: machine busy" (a skip, not a pass) when a
// phase is over on a machine that is not fit to measure on.
import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "@playwright/test";
import { cliBin, isWindows, killTree, makeDemoCopy, removeDir, seedWorkspace } from "./helpers";
import { conclude, config as rules, judge, type MachineReading, readMachine } from "./perf-fitness";
import { roundsVerdict } from "./perf-stats.mjs";

const PHASES = ["boot", "dev", "listen", "ui", "overlay"] as const;
type Phase = (typeof PHASES)[number];
const RUNS = 3;

const budgetFile = JSON.parse(readFileSync(new URL("./startup-budget.json", import.meta.url), "utf8")) as {
  budgetMs: Record<Phase, number>;
};

// No retry (#1601): a pass must be a pass of the median of the rounds, not the better of two tries.
test.describe.configure({ retries: 0 });

let tmp = "";
let child: ChildProcess | undefined;

test.afterEach(async () => {
  if (child) await killTree(child);
  child = undefined;
});

test.afterAll(async () => {
  if (tmp) await removeDir(tmp);
});

interface Started {
  child: ChildProcess;
  url: string;
  /** ms after spawn at which each pattern first appeared in the CLI's output. */
  at: (pattern: RegExp) => number;
}

/** Like helpers.startInspa (same flags and env), but timestamps each output chunk as it arrives. */
function startTimed(cwd: string, t0: number): Promise<Started> {
  const chunks: Array<{ at: number; text: string }> = [];
  const child = spawn(process.execPath, [cliBin, "canvas", "--no-open", "--port", "0"], {
    cwd,
    env: { ...process.env, INSPA_AGENT: "fake", NO_COLOR: "1", FORCE_COLOR: "0" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows,
    windowsHide: true,
  });
  const log = () => chunks.map((c) => c.text).join("");
  const at = (pattern: RegExp) => {
    // A line can straddle two chunks: find the first prefix of the output that contains it.
    let text = "";
    for (const c of chunks) {
      text += c.text;
      if (pattern.test(text)) return c.at - t0;
    }
    throw new Error(`CLI never printed ${pattern}:\n${log()}`);
  };
  return new Promise<Started>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`inspa did not start in 90s:\n${log()}`)), 90_000);
    const onData = (buf: Buffer) => {
      chunks.push({ at: Date.now(), text: buf.toString() });
      const m = /Inspa is running at (http:\/\/\S+)/.exec(log());
      if (m) {
        clearTimeout(timer);
        resolve({ child, url: m[1]!, at });
      }
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`inspa exited (code ${code}) before starting:\n${log()}`));
    });
  });
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

test("cold start stays within its per-phase budget (median of 3)", async ({ browser }, testInfo) => {
  test.setTimeout(RUNS * 120_000 * rules.rounds);
  tmp = makeDemoCopy(".e2e-startup-perf-");
  seedWorkspace(tmp);
  const rounds = Object.fromEntries(PHASES.map((p) => [p, [] as number[]])) as Record<Phase, number[]>;
  const undecided = () => PHASES.some((p) => roundsVerdict(rounds[p], budgetFile.budgetMs[p], rules.rounds) === "again");
  const machine: MachineReading[] = [await readMachine()];
  let table = "";

  // One round: RUNS cold starts and the median of each phase. Rounds until every phase's median of rounds is decided.
  while (undecided()) {
    const runs: Array<Record<Phase, number>> = [];
    for (let run = 0; run < RUNS; run++) {
      const t0 = Date.now();
      const started = await startTimed(tmp, t0);
      child = started.child;

      const page = await browser.newPage();
      await page.addInitScript(() => {
        window.addEventListener("message", (e: MessageEvent) => {
          const w = window as unknown as { __readyAt?: number };
          if (w.__readyAt !== undefined || (e.data as { type?: string })?.type !== "inspa:ready") return;
          const frames = Array.from(document.querySelectorAll<HTMLIFrameElement>("[data-frame] iframe"));
          if (frames.some((f) => f.contentWindow === e.source)) w.__readyAt = Date.now();
        });
      });
      await page.goto(started.url, { waitUntil: "commit" });
      const uiAt = Date.now() - t0;
      await page.waitForFunction(() => (window as unknown as { __readyAt?: number }).__readyAt !== undefined, null, {
        timeout: 60_000,
      });
      const readyAt = (await page.evaluate(() => (window as unknown as { __readyAt: number }).__readyAt)) - t0;
      await page.close();

      const bootAt = started.at(/Starting your dev server/);
      const devAt = started.at(/Dev server running at/);
      const cliListenAt = started.at(/Inspa is running at/);
      runs.push({
        boot: bootAt,
        dev: devAt - bootAt,
        listen: cliListenAt - devAt,
        ui: uiAt - cliListenAt,
        overlay: readyAt - uiAt,
      });
      await killTree(child);
      child = undefined;
    }

    const med = Object.fromEntries(PHASES.map((p) => [p, median(runs.map((r) => r[p]))])) as Record<Phase, number>;
    for (const p of PHASES) rounds[p].push(med[p]);
    machine.push(await readMachine());
    const total = PHASES.reduce((s, p) => s + med[p], 0);
    table = [
      `phase    median   budget   runs (ms)`,
      ...PHASES.map(
        (p) => `${p.padEnd(8)} ${String(med[p]).padStart(6)}   ${String(budgetFile.budgetMs[p]).padStart(6)}   ${runs.map((r) => r[p]).join(", ")}`,
      ),
      `total    ${String(total).padStart(6)}`,
    ].join("\n");
    console.log(`\nnpx inspa cold start (#976), round ${rounds.boot.length}, median of ${RUNS}:\n${table}\n`);
  }
  await testInfo.attach("startup-phases.txt", { body: table, contentType: "text/plain" });

  const results = PHASES.map((p) => judge({ key: p, label: `Cold start: ${p}`, budget: budgetFile.budgetMs[p] }, rounds[p], machine));
  await conclude("cold start budgets (#976), per phase (each round is the median of 3 runs):", results, testInfo);
});
