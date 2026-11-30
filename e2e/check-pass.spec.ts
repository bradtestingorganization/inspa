// Playwright project `check-pass` (derived from this file, see e2e/projects.mjs): the check pass on a real `inspa` (#444, master doc › E15 › RN-11, RN-12); starts `inspa` itself with INSPA_CHECK_PASS=1
//
// On a copy of Ledgerly, with the fake agent:
//  1. A prompt that writes a raw hex on the empty state's title is checked, sent back once with the finding, and lands
//     on the token the finding suggests (var(--color-danger)). The reply carries the check: retried, not marked,
//     on-system 100%; the first look scored 0%.
//  2. A prompt the fake agent won't fix (`fake:stubborn`) is retried once and lands marked: "needs a look".
//  3. Send to dev's summary sums the on-system score over the hand-off's steps (RN-12) and names the marked step.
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
    first?: { attempt: number; passed: boolean; score: { share: number } };
    result: { attempt: number; passed: boolean; score: { share: number }; findings: Array<{ kind: string; value?: string }> };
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
    const res = await request.post(url("/api/edit"), { headers, data: { prompt, selection: SELECTION }, timeout: 120_000 });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()) as Reply;
  };

  const fixed = await edit(`make the title red\n- color: ${RED}`);
  expect(fixed.files).toEqual([REL]);
  expect(fixed.check).toMatchObject({
    retried: true,
    marked: false,
    first: { attempt: 1, passed: false, score: { share: 0 } },
    result: { attempt: 2, passed: true, score: { share: 1 } },
  });
  expect(fixed.message).toContain("Check: Checked · on-system 100%.");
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
});
