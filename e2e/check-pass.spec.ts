// Playwright project `check-pass` (derived from this file, see e2e/projects.mjs): the check pass on a real `inspa` (#444, master doc › E15 › RN-11, RN-12); starts `inspa` itself with INSPA_CHECK_PASS=1
//
// On a copy of Ledgerly, with the fake agent:
//  1. A prompt that writes a raw hex on the empty state's title is checked, sent back once with the finding, and lands
//     on the token the finding suggests (var(--color-danger)). The reply carries the check: retried, not marked,
//     on-system 100%; the first look scored 0%.
//  2. A prompt the fake agent won't fix (`fake:stubborn`) is retried once and lands marked: "needs a look".
//     The step is rendered at every size the canvas shows its route in (RN-11 › Render): the run's own frame (1280×800)
//     and a phone frame the canvas asked a snapshot of (390×844, dark), one screenshot each under .inspa/check/.
//  3. Send to dev's summary sums the on-system score over the hand-off's steps (RN-12) and names the marked step.
//  4. A multi-select across two files (one call per file, #1367): each call is sent back once with its own finding.
// The unit-level cases (on-system step not sent back, off by default, the streamed done line, run.check events) are in
// packages/cli/src/edit-check-pass.test.ts and packages/core/src/edit/run-check.test.ts.
import { type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { killTree, makeDemoCopy, removeDir, startInspa } from "./helpers";
import { demo } from "./inspa-process";

const REL = "src/components/StateMessage.tsx";
const LINE =
  readFileSync(join(demo, REL), "utf8")
    .split(/\r?\n/)
    .findIndex((l) => l.includes('className="state-message__title"')) + 1;
const SELECTION = { src: `${REL}:${LINE}:7`, component: "StateMessage", tag: "p" };
const hex = (s: string) => `#${s}`;
const RED = hex("d92d20");

let app = "";
let inspa: ChildProcess | undefined;

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  app = makeDemoCopy(".e2e-check-pass-");
});

test.afterAll(async () => {
  if (inspa) await killTree(inspa);
  if (app) await removeDir(app);
  expect(app && existsSync(app), `demo copy ${app} should be removed`).toBeFalsy();
});

interface Reply {
  ok: boolean;
  files: string[];
  message: string;
  check?: {
    retried: boolean;
    marked: boolean;
    first?: { attempt: number; passed: boolean; score: { share: number }; durationMs?: number };
    result: {
      durationMs?: number;
      attempt: number;
      passed: boolean;
      score: { share: number };
      findings: Array<{ kind: string; value?: string }>;
      shots?: Array<{ frame: string; size?: string; path: string }>;
    };
  };
}

test("a raw hex is checked, sent back once, and lands on-system; a step that still fails lands marked", async ({ request }) => {
  test.setTimeout(180_000);
  const started = await startInspa(app, { INSPA_CHECK_PASS: "1" });
  inspa = started.child;
  const headers = { origin: new URL(started.url).origin };
  const url = (path: string) => new URL(path, started.url).toString();
  const read = () => readFileSync(join(app, REL), "utf8");
  const edit = async (prompt: string): Promise<Reply> => {
    const res = await request.post(url("/api/edit"), { headers, data: { prompt, selection: SELECTION, view: { width: 1280, height: 800 } }, timeout: 120_000 });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()) as Reply;
  };

  // The canvas shows this route in a second frame, a phone in dark mode: the frame's snapshot query tells the daemon so.
  // Its first snapshot also starts the screenshot browser the check pass renders with (it never starts one itself).
  const phone = url("/api/frames/phone/snapshot?route=/&w=390&h=844&scheme=dark");
  await expect.poll(async () => (await request.get(phone)).status(), { timeout: 60_000 }).toBe(200);

  const fixed = await edit(`make the title red\n- color: ${RED}`);
  expect(fixed.files).toEqual([REL]);
  expect(fixed.check).toMatchObject({
    retried: true,
    marked: false,
    first: { attempt: 1, passed: false, score: { share: 0 } },
    result: { attempt: 2, passed: true, score: { share: 1 } },
  });
  expect(fixed.message).toContain("Check: Checked · on-system 100%.");
  // RN-11 › Render: both sizes, the run's own frame first, each a screenshot on disk.
  const shots = fixed.check!.result.shots ?? [];
  expect(shots.map((s) => s.size)).toEqual(["1280×800", "390×844 · dark"]);
  for (const s of shots) {
    expect(s.path).toMatch(/^\.inspa\/check\/.+\.png$/);
    expect(existsSync(join(app, s.path)), s.path).toBe(true);
  }
  // Each shot is of its own size (a PNG's width is at bytes 16 to 19 of its header).
  expect(shots.map((s) => readFileSync(join(app, s.path)).readUInt32BE(16))).toEqual([1280, 390]);
  // The budget (RN-11: under 4 s a step on Ledgerly), recorded rather than asserted: CI runners vary.
  console.log(`check pass: first look ${fixed.check!.first?.durationMs} ms, retry look ${fixed.check!.result.durationMs} ms, 2 sizes`);
  expect(read()).toContain("var(--color-danger)");
  expect(read()).not.toContain(RED);

  const stubborn = await edit(`make the title red again fake:stubborn\n- color: ${RED}`);
  expect(stubborn.check).toMatchObject({ retried: true, marked: true, result: { attempt: 2, passed: false, score: { share: 0 } } });
  expect(stubborn.check!.result.findings).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "off-token", value: RED })]));
  expect(stubborn.message).toContain("Landed marked: needs a look.");
  expect(read()).toContain(RED);

  // History: each step carries what it landed with.
  const { session } = (await (await request.get(url("/api/session"))).json()) as { session: { steps: Array<{ kind: string; check?: Reply["check"] }> } };
  const prompts = session.steps.filter((s) => s.kind === "prompt");
  expect(prompts.map((s) => s.check?.marked)).toEqual([false, true]);

  // RN-12 summed per hand-off: Send to dev's summary adds the steps' counts up (1 of 2 values) and names the marked step.
  const handoff = await request.post(url("/api/session/handoff"), { headers, data: {}, timeout: 120_000 });
  expect(handoff.status(), await handoff.text()).toBe(200);
  const summary = ((await handoff.json()) as { handoff: { manualSteps?: string } }).handoff.manualSteps ?? "";
  expect(summary).toContain(
    "**On-system:** 50% (1 of 2 changed values use the design system's tokens or components) · 2 checked steps · 1 step landed marked: needs a look",
  );
  expect(summary).toContain("   - Check: on-system 100%\n");
  expect(summary).toContain("   - Check: needs a look · on-system 0%\n");

  // 4. A multi-select across two files runs one call per file; both write a raw hex, both are sent back once with
  //    their own file's finding, and the step lands on-system in both files.
  const PILL = "src/components/StatusPill.tsx";
  const pillLine =
    readFileSync(join(app, PILL), "utf8")
      .split(/\r?\n/)
      .findIndex((l) => l.includes("<span className={`pill")) + 1;
  const BLUE = hex("2457d6");
  const res = await request.post(url("/api/edit"), {
    headers,
    data: {
      prompt: `make these blue\n- color: ${BLUE}`,
      selection: { ...SELECTION, also: [{ src: `${PILL}:${pillLine}:10`, component: "StatusPill", tag: "span" }] },
      view: { width: 1280, height: 800 },
    },
    timeout: 120_000,
  });
  expect(res.status(), await res.text()).toBe(200);
  const multi = (await res.json()) as Reply;
  expect([...multi.files].sort()).toEqual([PILL, REL].sort());
  // One call per file (#1367), each sent back once.
  expect(multi.message).toContain("Changed 2 files with 2 agent runs at the same time, one per file.");
  expect(multi.message.match(/After the check:/g)).toHaveLength(2);
  expect(multi.check).toMatchObject({
    retried: true,
    marked: false,
    first: { passed: false, score: { share: 0 } },
    result: { passed: true, score: { share: 1 } },
  });
  expect(read()).not.toContain(BLUE);
  expect(readFileSync(join(app, PILL), "utf8")).not.toContain(BLUE);
  expect(readFileSync(join(app, PILL), "utf8")).toContain("var(--");
});
