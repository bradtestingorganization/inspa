// Playwright project `check-pass` (derived from this file, see e2e/projects.mjs): the check pass on a real `inspa` (#444, master doc › E15 › RN-11, RN-12); starts `inspa` itself with INSPA_CHECK_PASS=1
//
// On a copy of Ledgerly, with the fake agent:
//  1. A prompt that writes a raw hex on the empty state's title is checked, sent back once with the finding, and lands
//     on the token the finding suggests (var(--color-danger)). The reply carries the check: retried, not marked,
//     on-system 100%; the first look scored 0%.
//  2. A prompt the fake agent won't fix (`fake:stubborn`) is retried once and lands marked: "needs a look".
//     Its frame has a second state on the canvas (`broken`): the check renders the step in both (RN-11 › Render: states).
//     The step is rendered at every size the canvas shows its route in (RN-11 › Render): the run's own frame (1280×800)
//     and a phone frame the canvas asked a snapshot of (390×844, dark), one screenshot each under .inspa/check/.
//     A screen Used on (IN-11) names (`view.usedOn`, /customers) is rendered too, as its own page named by its route.
//  3. Create PR's summary sums the on-system score over the hand-off's steps (RN-12) and names the marked step.
//  4. A multi-select across two files (one call per file, #1367): each call is sent back once with its own finding.
//  5. States on a proxied app (`--proxy`, which answers a frame state from its fixtures): the step rendered in `broken`,
//     a fixtures file whose invoices request fails, is not the step rendered in the app's own data.
//  6. Pinned states (FR-10, `view.states` naming `pin-…`): each is rendered by replaying its recipe from the canvas
//     workspace; a pin the page can't be put back in is a non-blocking finding; an unknown pin is left out.
//  7. A layout shift outside the selection (RN-11 › Look): against a baseline of the run's frame taken when the edit
//     starts, wider status pills make the table's other columns give way (advice over 2% of the frame); a colour
//     change on the same pills is no shift.
//  8. A step that breaks the types (QH-1, #1143; `fake:type-error` adds a string where a number is declared) is sent back
//     once with the compiler's message, and lands type-checked; `fake:stubborn` keeps the error and lands marked (held
//     for approval, as logic is under Visual only), its finding by TypeScript.
// The unit-level cases (on-system step not sent back, off by default, the streamed done line, run.check events) are in
// packages/cli/src/edit-check-pass.test.ts and packages/core/src/edit/run-check.test.ts.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { designDir, killTree, makeDemoCopy, removeDir, seedWorkspace, startInspa } from "./helpers";
import { cliBin, demo } from "./inspa-process";

const REL = "src/components/StateMessage.tsx";
const LINE =
  readFileSync(join(designDir(demo), REL), "utf8")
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
    first?: {
      attempt: number;
      passed: boolean;
      score: { share: number };
      durationMs?: number;
      findings?: Array<{ kind: string; value?: string }>;
      shots?: Array<{ frame: string; state?: string; size?: string; path: string }>;
    };
    result: {
      durationMs?: number;
      attempt: number;
      passed: boolean;
      score: { share: number };
      findings: Array<{ kind: string; value?: string }>;
      shots?: Array<{ frame: string; state?: string; size?: string; path: string }>;
    };
  };
}

test("a raw hex is checked, sent back once, and lands on-system; a step that still fails lands marked", async ({ request }) => {
  test.setTimeout(180_000);
  const started = await startInspa(app, { INSPA_CHECK_PASS: "1" });
  inspa = started.child;
  const headers = { origin: new URL(started.url).origin };
  const url = (path: string) => new URL(path, started.url).toString();
  const read = () => readFileSync(join(designDir(app), REL), "utf8");
  const edit = async (prompt: string, view: Record<string, unknown> = { width: 1280, height: 800 }): Promise<Reply> => {
    const res = await request.post(url("/api/edit"), { headers, data: { prompt, selection: SELECTION, view }, timeout: 120_000 });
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
    expect(existsSync(join(designDir(app), s.path)), s.path).toBe(true);
  }
  // Each shot is of its own size (a PNG's width is at bytes 16 to 19 of its header).
  expect(shots.map((s) => readFileSync(join(designDir(app), s.path)).readUInt32BE(16))).toEqual([1280, 390]);
  // The budget (RN-11: under 4 s a step on Ledgerly), recorded rather than asserted: CI runners vary.
  console.log(`check pass: first look ${fixed.check!.first?.durationMs} ms, retry look ${fixed.check!.result.durationMs} ms, 2 sizes`);
  expect(read()).toContain("var(--color-danger)");
  expect(read()).not.toContain(RED);

  // RN-11 › Render, states: the request names the frame's other states on the canvas (a pin the workspace doesn't hold is left out).
  // RN-11 › Render, Used on (IN-11): the request names another screen the component is on (`/customers`); the run's own
  // route (`/`) named again is not rendered twice.
  const stubborn = await edit(`make the title red again fake:stubborn\n- color: ${RED}`, {
    width: 1280,
    height: 800,
    states: ["broken", "pin-x"],
    usedOn: ["/customers", "/"],
  });
  expect(stubborn.check).toMatchObject({ retried: true, marked: true, result: { attempt: 2, passed: false, score: { share: 0 } } });
  // The first look (the retry wrote nothing new, so it isn't rendered again): the frame in its own data first, then the
  // Used on screen at the run's size, then the frame in `broken` at the same size (the pin is left out), then the phone
  // frame: the budget's 4 views.
  const stateShots = stubborn.check!.first?.shots ?? [];
  expect(stateShots.map((s) => [s.frame, s.size, s.state ?? null])).toEqual([
    ["Page", "1280×800", null],
    ["/customers", "1280×800", null],
    ["Page", "1280×800", "broken"],
    ["Page", "390×844 · dark", null],
  ]);
  // The Used on screen was really rendered: its own page (Customers), not the run's (Invoices).
  const [ownShot, customersShot] = stateShots.map((s) => readFileSync(join(designDir(app), s.path)));
  expect(ownShot!.equals(customersShot!), "the Used on screen's shot should be its own page").toBe(false);
  expect(stubborn.check!.result.findings).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "off-token", value: RED })]));
  expect(stubborn.message).toContain("Landed marked: needs a look.");
  expect(read()).toContain(RED);

  // History: each step carries what it landed with.
  const { session } = (await (await request.get(url("/api/session"))).json()) as { session: { steps: Array<{ kind: string; check?: Reply["check"] }> } };
  const prompts = session.steps.filter((s) => s.kind === "prompt");
  expect(prompts.map((s) => s.check?.marked)).toEqual([false, true]);

  // RN-12 summed per hand-off: Create PR's summary adds the steps' counts up (1 of 2 values) and names the marked step.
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
    readFileSync(join(designDir(app), PILL), "utf8")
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
  expect(readFileSync(join(designDir(app), PILL), "utf8")).not.toContain(BLUE);
  expect(readFileSync(join(designDir(app), PILL), "utf8")).toContain("var(--");
});

test("the check renders the frame's states on a proxied app, each as that state shows it", async ({ request }) => {
  test.setTimeout(180_000);
  if (inspa) await killTree(inspa);
  inspa = undefined;
  const copy = makeDemoCopy(".e2e-check-pass-states-");
  let child: ChildProcess | undefined;
  try {
    // `broken`: a fixtures state whose invoices request fails, so the Invoices page shows its error state.
    mkdirSync(join(copy, "inspa", "fixtures"), { recursive: true });
    const failing = { method: "GET", urlPattern: "/api/invoices", status: 500, headers: { "content-type": "application/json" }, body: { error: "down" } };
    const fixtures = { version: 1, name: "broken", fixtures: [{ ...failing, recordedAt: new Date().toISOString(), from: "e2e" }] };
    writeFileSync(join(designDir(copy), "inspa", "fixtures", "broken.json"), JSON.stringify(fixtures));
    // The proxy answers a frame state from its fixtures; Ledgerly's Vite plugin alone would not, so ask for it.
    child = spawn(process.execPath, [cliBin, "canvas", "--no-open", "--port", "0", "--proxy"], {
      cwd: copy,
      env: { ...process.env, INSPA_AGENT: "fake", INSPA_CHECK_PASS: "1", NO_COLOR: "1", FORCE_COLOR: "0", INSPA_SKIP_BROWSER_CHECK: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    let log = "";
    const base = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`inspa did not start in 90s:\n${log}`)), 90_000);
      const onData = (buf: Buffer) => {
        log += buf.toString();
        const m = /Inspa is running at (http:\/\/\S+)/.exec(log);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]!);
        }
      };
      child!.stdout!.on("data", onData);
      child!.stderr!.on("data", onData);
      child!.once("exit", (code) => reject(new Error(`inspa exited (code ${code}):\n${log}`)));
    });
    const headers = { origin: new URL(base).origin };
    const url = (path: string) => new URL(path, base).toString();
    // A frame's first snapshot starts the screenshot browser the check pass renders with.
    const frame = url("/api/frames/main/snapshot?route=/&w=1280&h=800");
    await expect.poll(async () => (await request.get(frame)).status(), { timeout: 60_000 }).toBe(200);

    const res = await request.post(url("/api/edit"), {
      headers,
      data: { prompt: `make the title red\n- color: ${RED}`, selection: SELECTION, view: { width: 1280, height: 800, states: ["broken"] } },
      timeout: 120_000,
    });
    expect(res.status(), await res.text()).toBe(200);
    const reply = (await res.json()) as Reply;
    const shots = reply.check!.first?.shots ?? [];
    expect(shots.map((s) => [s.size, s.state ?? null])).toEqual([
      ["1280×800", null],
      ["1280×800", "broken"],
    ]);
    // The state was really rendered: the page in `broken` is not the page in the app's own data.
    const [own, broken] = shots.map((s) => readFileSync(join(designDir(copy), s.path)));
    expect(own!.equals(broken!), "the broken state's shot should differ from the app's own data").toBe(false);
  } finally {
    if (child) await killTree(child);
    await removeDir(copy);
  }
});

test("the check renders the frame's pinned states by replaying their recipe; a pin that can't be put back is advice", async ({ request }) => {
  test.setTimeout(180_000);
  if (inspa) await killTree(inspa);
  inspa = undefined;
  const copy = makeDemoCopy(".e2e-check-pass-pins-");
  const PIN = "pin-customers-a1b2c3";
  const GONE = "pin-gone-d4e5f6";
  // Two pins on the run's screen (FR-10), as the editor saves them: one whose recipe opens Customers (no steps: the
  // replay round trip without fragile click targets), and one whose recipe clicks an element no page has.
  seedWorkspace(copy, {
    schemaVersion: 2,
    screens: [
      {
        id: "s1",
        route: "/",
        label: "Invoices",
        viewport: "desktop",
        x: 0,
        y: 0,
        w: 1280,
        h: 800,
        pinned: [
          { id: PIN, name: "Customers", kind: "modal", route: "/", recipe: { route: "/customers", state: null, steps: [] } },
          {
            id: GONE,
            name: "Gone",
            kind: "modal",
            route: "/",
            recipe: { route: "/", state: null, steps: [{ action: "click", target: { selector: "[data-testid=no-such-button]", src: null } }] },
          },
        ],
      },
    ],
  });
  try {
    const started = await startInspa(copy, { INSPA_CHECK_PASS: "1" });
    inspa = started.child;
    const headers = { origin: new URL(started.url).origin };
    const url = (path: string) => new URL(path, started.url).toString();
    // A frame's first snapshot starts the screenshot browser the check pass renders with.
    const frame = url("/api/frames/main/snapshot?route=/&w=1280&h=800");
    await expect.poll(async () => (await request.get(frame)).status(), { timeout: 60_000 }).toBe(200);

    const res = await request.post(url("/api/edit"), {
      headers,
      data: { prompt: `make the title red\n- color: ${RED}`, selection: SELECTION, view: { width: 1280, height: 800, states: [PIN, GONE, "pin-unknown"] } },
      timeout: 120_000,
    });
    expect(res.status(), await res.text()).toBe(200);
    const reply = (await res.json()) as Reply;
    // Sent back once for the raw hex, as ever, and landed on-system: a pin's replay never blocks a step.
    expect(reply.check).toMatchObject({ retried: true, marked: false, result: { passed: true, score: { share: 1 } } });
    // The run's own frame, then each pin the workspace holds, in the request's order; an unknown pin is left out.
    const shots = reply.check!.result.shots ?? [];
    expect(shots.map((s) => [s.frame, s.size, s.state ?? null])).toEqual([
      ["Page", "1280×800", null],
      ["Page", "1280×800", PIN],
      ["Page", "1280×800", GONE],
    ]);
    // The pin was really replayed: its shot is its recipe's page (Customers), not the run's (Invoices).
    const [own, pinned] = shots.map((s) => readFileSync(join(designDir(copy), s.path)));
    expect(own!.equals(pinned!), "the pinned state's shot should be its recipe's page").toBe(false);
    // The pin whose target is gone is advice on the step, named; the replayed one is not.
    const findings = reply.check!.result.findings as Array<{ kind: string; message?: string; blocking?: boolean }>;
    const replays = findings.filter((f) => f.message?.startsWith("Couldn't put the pinned state"));
    expect(replays).toEqual([expect.objectContaining({ kind: "console", blocking: false, message: expect.stringContaining(GONE) })]);
    console.log(
      `check pass with pins: first look ${reply.check!.first?.durationMs} ms, retry look ${reply.check!.result.durationMs} ms, 3 views; ${replays[0]?.message}`,
    );
  } finally {
    if (inspa) await killTree(inspa);
    inspa = undefined;
    await removeDir(copy);
  }
});

test("a step that changes the layout outside the selection is advice on the step; one that doesn't is not", async ({ request }) => {
  test.setTimeout(180_000);
  if (inspa) await killTree(inspa);
  inspa = undefined;
  const copy = makeDemoCopy(".e2e-check-pass-shift-");
  try {
    // The fake agent waits before it writes, as a real agent's first answer does: the baseline look of the run's own
    // frame, taken when the edit starts, finishes before the write (else it is not kept, and there is no layout check).
    const started = await startInspa(copy, { INSPA_CHECK_PASS: "1", INSPA_FAKE_DELAY_MS: "3000" });
    inspa = started.child;
    const headers = { origin: new URL(started.url).origin };
    const url = (path: string) => new URL(path, started.url).toString();
    // A frame's first snapshot starts the screenshot browser the check pass renders with.
    const frame = url("/api/frames/main/snapshot?route=/&w=1280&h=800");
    await expect.poll(async () => (await request.get(frame)).status(), { timeout: 60_000 }).toBe(200);

    // The status pill, on every row of the Invoices table.
    const PILL = "src/components/StatusPill.tsx";
    const pillLine =
      readFileSync(join(designDir(copy), PILL), "utf8")
        .split(/\r?\n/)
        .findIndex((l) => l.includes("<span className={`pill")) + 1;
    const pill = { src: `${PILL}:${pillLine}:10`, component: "StatusPill", tag: "span" };
    const edit = async (prompt: string): Promise<Reply> => {
      const res = await request.post(url("/api/edit"), { headers, data: { prompt, selection: pill, view: { width: 1280, height: 800 } }, timeout: 120_000 });
      expect(res.status(), await res.text()).toBe(200);
      return (await res.json()) as Reply;
    };
    type Finding = { kind: string; message?: string; blocking?: boolean; frame?: string };
    const shifts = (r: Reply) => (r.check!.result.findings as Finding[]).filter((f) => f.kind === "layout-shift");

    // A colour on a token: nothing outside the pill changes size.
    const recolour = await edit("make the pill red\n- color: var(--color-danger)");
    expect(recolour.check).toMatchObject({ retried: false, marked: false, result: { passed: true } });
    expect(shifts(recolour)).toEqual([]);

    // Wider pills (on tokens, so nothing else is found): the status column grows and the table's other columns give way.
    const wider = await edit("make the pill roomier\n- padding-left: var(--space-7)\n- padding-right: var(--space-7)");
    expect(readFileSync(join(designDir(copy), PILL), "utf8")).toContain("var(--space-7)");
    // Advice, not a failed check: never sent back for it, never marked.
    expect(wider.check).toMatchObject({ retried: false, marked: false, result: { passed: true, score: { share: 1 } } });
    const found = shifts(wider);
    expect(found).toEqual([
      expect.objectContaining({
        kind: "layout-shift",
        blocking: false,
        frame: "Page",
        message: expect.stringMatching(/^Layout shift outside the selection: \d+ elements? changed size, \d+% of the frame/),
      }),
    ]);
    expect(Number(/(\d+)% of the frame/.exec(found[0]!.message!)![1])).toBeGreaterThan(2);
    console.log(`layout shift: ${found[0]!.message}; look ${wider.check!.result.durationMs} ms (no-shift look ${recolour.check!.result.durationMs} ms)`);
  } finally {
    if (inspa) await killTree(inspa);
    inspa = undefined;
    await removeDir(copy);
  }
});

test("a step that breaks the types is sent back once with the compiler's message (QH-1)", async ({ request }) => {
  test.setTimeout(180_000);
  if (inspa) await killTree(inspa);
  inspa = undefined;
  const copy = makeDemoCopy(".e2e-check-pass-types-");
  const TYPE_ERROR = 'const fakeTypeError: number = "inspa";';
  try {
    const started = await startInspa(copy, { INSPA_CHECK_PASS: "1" });
    inspa = started.child;
    const headers = { origin: new URL(started.url).origin };
    const url = (path: string) => new URL(path, started.url).toString();
    const read = () => readFileSync(join(designDir(copy), REL), "utf8");
    type Finding = { kind: string; message: string; by?: string; blocking: boolean; file?: string };
    const edit = async (prompt: string): Promise<Reply> => {
      const res = await request.post(url("/api/edit"), {
        headers,
        data: { prompt, selection: SELECTION, view: { width: 1280, height: 800 } },
        timeout: 120_000,
      });
      expect(res.status(), await res.text()).toBe(200);
      return (await res.json()) as Reply;
    };
    const typeFindings = (r?: { findings?: unknown[] }) => ((r?.findings ?? []) as Finding[]).filter((f) => f.by === "typescript");

    // Warm-up: a clean step on the same file pays the compiler's cold first look (about 3 s, near the 4 s budget under a
    // loaded CI worker, which would make the look below a non-blocking "couldn't check types"). Asserted looks run warm.
    await edit("make the title darker\n- color: var(--color-ink)");

    // On a token, so the type error is the only thing found: sent back once, and the retry takes it out.
    const fixed = await edit("make the title quieter fake:type-error\n- color: var(--color-ink-muted)");
    expect(fixed.check).toMatchObject({ retried: true, marked: false, first: { attempt: 1, passed: false }, result: { attempt: 2, passed: true } });
    expect(typeFindings(fixed.check!.first)).toEqual([
      expect.objectContaining({
        kind: "critic",
        blocking: true,
        file: REL,
        message: expect.stringMatching(/^Type error TS2322: Type 'string' is not assignable to type 'number'/),
      }),
    ]);
    expect(typeFindings(fixed.check!.result)).toEqual([]);
    expect(read()).not.toContain(TYPE_ERROR);
    console.log(`type check: first look ${fixed.check!.first?.durationMs} ms, retry look ${fixed.check!.result.durationMs} ms`);

    // An agent that keeps the error: retried once, never a loop, and it lands marked with the compiler's finding.
    const stubborn = await edit("make the title darker fake:type-error fake:stubborn\n- color: var(--color-ink)");
    expect(stubborn.check).toMatchObject({ retried: true, marked: true, result: { attempt: 2, passed: false } });
    expect(typeFindings(stubborn.check!.result)).toEqual([expect.objectContaining({ blocking: true, file: REL })]);
    // A type error is logic, so with Visual only on the step is held for approval (as `fake:sort`'s is), carrying it.
    const held = stubborn as Reply & { diffs?: Array<{ diff: string }>; needsApproval?: { reasons: string[] } };
    expect(held.diffs?.[0]?.diff).toContain(`+${TYPE_ERROR}`);
    expect(held.needsApproval?.reasons).toEqual(["behaviour"]);
    expect(stubborn.message).toContain("Check: 1 critic finding · on-system 100%. Landed marked: needs a look.");

    // The landed step in history (what the run card reads) keeps the first look's finding it was sent back with.
    const { session } = (await (await request.get(url("/api/session"))).json()) as { session: { steps: Array<{ kind: string; check?: Reply["check"] }> } };
    const first = session.steps.filter((s) => s.kind === "prompt")[1]; // [0] is the warm-up
    expect(first?.check).toMatchObject({ retried: true, marked: false });
    expect(typeFindings(first?.check?.first)).toEqual([expect.objectContaining({ blocking: true, file: REL })]);
  } finally {
    if (inspa) await killTree(inspa);
    inspa = undefined;
    await removeDir(copy);
  }
});
