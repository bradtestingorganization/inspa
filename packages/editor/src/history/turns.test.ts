import { describe, expect, it } from "vitest";
import type { Step } from "../session.js";
import { createViewStore } from "../view.js";
import { landedText } from "./LandedToast.js";
import {
  changeViews,
  checkLabel,
  dayLabel,
  entriesOf,
  entryAt,
  fileLine,
  stepFile,
  filterEntries,
  followUpTarget,
  frameAtStep,
  framesChanged,
  groupByDay,
  hereIndex,
  historySummary,
  revertLine,
  revertedSteps,
  shotInText,
  shotPair,
  skippedLabel,
  withSkipped,
  withoutFiles,
  type SkippedRun,
} from "./turns.js";

describe("History and changes: drafts read in plain words (Decisions › Files, not modes)", () => {
  it("takes file paths, with their line and the word leading in, out of a reply or a label", () => {
    expect(withoutFiles("FakeAgent set style fontWeight 700 on <p> at src/components/StateMessage.tsx:16 (with 1 earlier step)")).toBe(
      "FakeAgent set style fontWeight 700 on <p> (with 1 earlier step)",
    );
    expect(withoutFiles("Tinted overdue rows in InvoiceTable.tsx:42:7.")).toBe("Tinted overdue rows.");
    expect(withoutFiles("Bolder title (src/App.tsx:3)")).toBe("Bolder title");
    expect(withoutFiles("Letter spacing on the empty state's title")).toBe("Letter spacing on the empty state's title");
    expect(withoutFiles("Padding 1.5 → 2, v0.2 kept")).toBe("Padding 1.5 → 2, v0.2 kept");
  });
});

const result = { attempt: 1, passed: true, findings: [], rendered: true, score: { tokens: 3, components: 0, raw: 0, share: 1 }, durationMs: 400 };
const passedCheck: NonNullable<Step["check"]> = { result, retried: false, marked: false };
const markedCheck: NonNullable<Step["check"]> = {
  result: { ...result, passed: false, findings: [{ kind: "off-token", message: "#d92d20 is not a token", blocking: true }] },
  retried: false,
  marked: true,
};

const NOW = new Date(2026, 10, 30, 14, 10).getTime();
const at = (d: number, h: number, m = 0) => new Date(2026, 10, 30 - d, h, m).getTime();

const STEPS: Step[] = [
  { n: 1, label: "Option B for Empty states", kind: "pick", at: at(1, 17, 40) },
  { n: 2, label: "Padding on StatusPill", kind: "inspector", component: "StatusPill", src: "src/StatusPill.tsx:12:5", at: at(0, 13, 30) },
  {
    n: 3,
    label: "Denser stat cards",
    kind: "prompt",
    prompt: "Denser stat cards, keep the numbers big",
    author: "Maya",
    component: "StatCard",
    agent: "Codex",
    at: at(0, 13, 48),
  },
  {
    n: 4,
    label: "Overdue rows tinted",
    kind: "prompt",
    prompt: "Make overdue rows impossible to miss",
    summary: "Tinted overdue rows and bolded their amount",
    component: "InvoiceTable",
    src: "src/InvoiceTable.tsx:42:7",
    agent: "Claude Code",
    cost: 0.05,
    at: at(0, 14, 2),
  },
];

describe("History and changes: the conversation (C11)", () => {
  it("lays the steps out newest first: prompts as turns, picks and direct edits as their own entries", () => {
    const e = entriesOf(STEPS, 4);
    expect(e.map((x) => [x.id, x.kind])).toEqual([
      [4, "prompt"],
      [3, "prompt"],
      [2, "edit"],
      [1, "pick"],
    ]);
    expect(e[0]).toMatchObject({
      who: "You",
      mine: true,
      agent: "Claude Code",
      prompt: "Make overdue rows impossible to miss",
      target: "InvoiceTable",
      line: "Tinted overdue rows and bolded their amount",
      cost: 0.05,
    });
    expect(e[1]).toMatchObject({ who: "Maya", mine: false, agent: "Codex" });
  });

  it("groups a run's steps into one turn (#879 runId) and keeps direct edits between them as their own entries", () => {
    const run: Step[] = [
      { n: 1, label: "Tint rows", kind: "prompt", prompt: "Overdue rows stand out", runId: "r1", agent: "Claude Code", cost: 0.02, at: at(0, 14, 0) },
      { n: 2, label: "Padding on StatusPill", kind: "inspector", component: "StatusPill", at: at(0, 14, 1) },
      {
        n: 3,
        label: "Bold amount",
        kind: "prompt",
        prompt: "Overdue rows stand out",
        summary: "Tinted and bolded overdue rows",
        component: "InvoiceTable",
        runId: "r1",
        cost: 0.03,
        check: passedCheck,
        at: at(0, 14, 2),
      },
      { n: 4, label: "Undo bold", kind: "revert", at: at(0, 14, 3) },
    ];
    const e = entriesOf(run, 4);
    // Ordered by each entry's first step, as core's historyEntries orders them (newest first).
    expect(e.map((x) => [x.id, x.kind, x.steps.map((s) => s.n)])).toEqual([
      [4, "revert", [4]],
      [2, "edit", [2]],
      [3, "prompt", [1, 3]],
    ]);
    expect(e[2]).toMatchObject({
      prompt: "Overdue rows stand out",
      line: "Tinted and bolded overdue rows",
      target: "InvoiceTable",
      check: "passed",
      at: at(0, 14, 0),
      undone: false,
    });
    expect(e[2]!.cost).toBeCloseTo(0.05);
    expect(entryAt(e, 1)?.id).toBe(3);
    expect(checkLabel(e[2]!.check)).toBe("Check passed");
    expect(checkLabel("needs-look")).toBe("Needs a look");
    // A run that landed still failing (marked, RN-11) is "Needs a look".
    expect(entriesOf([{ ...run[2]!, check: markedCheck }], 3)[0]!.check).toBe("needs-look");
    expect(checkLabel(undefined)).toBeNull();
  });

  it("a run is undone only when every one of its steps is", () => {
    const run: Step[] = [
      { n: 1, label: "a", kind: "prompt", prompt: "p", runId: "r1" },
      { n: 2, label: "b", kind: "prompt", prompt: "p", runId: "r1" },
    ];
    expect(entriesOf(run, 1)[0]!.undone).toBe(false);
    expect(entriesOf(run, 0)[0]!.undone).toBe(true);
  });

  it("filters by Mine, Agents and Direct edits, and search finds a prompt or an element", () => {
    const e = entriesOf(STEPS, 4);
    expect(filterEntries(e, "mine").map((x) => x.id)).toEqual([4, 2, 1]);
    expect(filterEntries(e, "agents").map((x) => x.id)).toEqual([4, 3]);
    expect(filterEntries(e, "direct").map((x) => x.id)).toEqual([2]);
    expect(filterEntries(e, "all", "overdue").map((x) => x.id)).toEqual([4]);
    expect(filterEntries(e, "all", "statcard").map((x) => x.id)).toEqual([3]);
    expect(filterEntries(e, "agents", "statuspill")).toEqual([]);
  });

  it("groups by day, Today then Yesterday", () => {
    const g = groupByDay(entriesOf(STEPS, 4), NOW);
    expect(g.map((x) => [x.day, x.entries.map((e) => e.id)])).toEqual([
      ["Today", [4, 3, 2]],
      ["Yesterday", [1]],
    ]);
    expect(dayLabel(undefined, NOW)).toBe("Earlier");
  });

  it("You are here goes under the newest entry the files are at; undone entries are over it", () => {
    expect(hereIndex(entriesOf(STEPS, 4))).toBe(0);
    const undone = entriesOf(STEPS, 2);
    expect(undone.filter((e) => e.undone).map((e) => e.id)).toEqual([4, 3]);
    expect(hereIndex(undone)).toBe(2);
  });

  it("opens on the entry that holds a step, or the newest", () => {
    const e = entriesOf(STEPS, 4);
    expect(entryAt(e, 2)?.id).toBe(2);
    expect(entryAt(e, null)?.id).toBe(4);
    expect(entryAt(e, 99)?.id).toBe(4);
    expect(entryAt([], null)).toBeNull();
  });

  it("the header's one line counts the steps since the session started and what is not sent to dev", () => {
    expect(historySummary(STEPS, 3, NOW)).toBe("4 steps since yesterday · 3 changes not sent to dev");
    expect(historySummary([], 0, NOW)).toBe("No steps yet");
  });

  it("the File line drops the column", () => {
    expect(fileLine("src/InvoiceTable.tsx:42:7")).toBe("src/InvoiceTable.tsx:42");
    expect(fileLine(undefined)).toBeNull();
  });

  it("a change's File line is a file it changed, never an open run's entry anchor (#1300)", () => {
    // An open run: anchored on the app's entry with a selection token, but it changed another file.
    expect(stepFile({ src: "src/main.tsx:9:3#ce9134f1.b7c78ff2", files: ["src/customers/CustomersPage.tsx"] })).toBe("src/customers/CustomersPage.tsx");
    expect(stepFile({ src: "src/main.tsx:1", files: ["src/a/A.tsx", "src/b/B.tsx"] })).toBe("src/a/A.tsx +1");
    // An element edit: where it is written, line kept, column and token dropped.
    expect(stepFile({ src: "src/billing/InvoiceTable.tsx:42:7#tok", files: ["src/billing/InvoiceTable.tsx"] })).toBe("src/billing/InvoiceTable.tsx:42");
    expect(stepFile({ src: "src/App.tsx:12:5" })).toBe("src/App.tsx:12");
    expect(stepFile({ files: ["src/App.tsx"] })).toBe("src/App.tsx");
    expect(stepFile({})).toBeNull();
  });

  it("the landed toast names the prompt in a line", () => {
    expect(landedText("Overdue rows louder")).toBe("Overdue rows louder landed");
    expect(landedText("x".repeat(80))).toMatch(/^x{47}… landed$/);
  });
});

describe("History and changes: the ways in (SH-12)", () => {
  it("openHistory opens the sheet on a step and marks History seen; ⇧H toggles it", () => {
    const view = createViewStore({ reducedMotion: true, historySeenAt: 0 });
    view.getState().open("session");
    view.getState().openHistory(3);
    expect(view.getState()).toMatchObject({ historyOpen: true, historyAt: 3, popover: null });
    expect(view.getState().historySeenAt).toBeGreaterThan(0);
    view.getState().toggleHistory();
    expect(view.getState().historyOpen).toBe(false);
    view.getState().toggleHistory();
    expect(view.getState()).toMatchObject({ historyOpen: true, historyAt: null });
  });
});

describe("followUpTarget", () => {
  const frames = [
    { id: "d", name: "Draft", draft: true, route: null },
    { id: "a", name: "Invoices", route: "/invoices" },
    { id: "b", name: "Dashboard", route: "/" },
  ];
  const entry = (s: Partial<Step>) => entriesOf([{ n: 1, label: "x", kind: "prompt", prompt: "p", ...s }], 1)[0]!;

  it("continues on the turn's screen and element", () => {
    const t = followUpTarget(entry({ route: "/", component: "StatCard", src: "src/StatCard.tsx:4:3" }), frames);
    expect(t.frameId).toBe("b");
    expect(t.name).toBe("StatCard");
    expect(t.element).toMatchObject({ src: "src/StatCard.tsx:4:3", name: "StatCard", isComponent: true });
  });

  it("falls back to the selected frame, then the first frame in the app", () => {
    expect(followUpTarget(entry({ route: "/gone" }), frames, "b").frameId).toBe("b");
    expect(followUpTarget(entry({}), frames).frameId).toBe("a");
    expect(followUpTarget(entry({}), []).frameId).toBeNull();
  });

  it("is the whole screen when the turn was made on no element", () => {
    const t = followUpTarget(entry({ route: "/invoices" }), frames);
    expect(t).toEqual({ frameId: "a", name: "Invoices" });
  });
});

describe("one change opened's views (C11)", () => {
  it("repo files: Side by side, Slider and Code", () => {
    expect(changeViews(true).map((v) => v.label)).toEqual(["Side by side", "Slider", "Code"]);
  });
  it("a draft: no Code view (Decisions › Files, not modes)", () => {
    expect(changeViews(false).map((v) => v.id)).toEqual(["side", "slider"]);
  });
});

describe("hovering an entry outlines the frames it changed (C11)", () => {
  const frames = [
    { id: "f1", name: "Invoices", route: "/invoices" },
    { id: "f2", name: "Dashboard", route: "/" },
    { id: "d1", name: "Idea", route: "/invoices", draft: true },
  ];
  it("the app's frames on the screens its steps were made on, never a draft", () => {
    const steps: Step[] = [
      { n: 1, label: "a", route: "/invoices" },
      { n: 2, label: "b", route: "/invoices" },
    ];
    const [e] = entriesOf(
      steps.map((s) => ({ ...s, kind: "prompt", prompt: "p", runId: "r" })),
      2,
    );
    expect(framesChanged(e!, frames)).toEqual(["f1"]);
  });
  it("a step with no screen outlines nothing", () => {
    const [e] = entriesOf([{ n: 1, label: "a" }], 1);
    expect(framesChanged(e!, frames)).toEqual([]);
  });
});

describe("History and changes: skipped behaviour changes (C11, #879)", () => {
  const step = (n: number, at: number, extra: Partial<Step> = {}): Step =>
    ({ n, label: `step ${n}`, kind: "prompt", prompt: `ask ${n}`, at, ...extra }) as Step;
  const sort: SkippedRun = {
    id: "kjob-9",
    entry: "rjob-9",
    at: 2_500,
    title: "overdue rows first",
    agent: "FakeAgent",
    component: "InvoiceTable",
    files: ["src/billing/InvoiceTable.tsx"],
    rerun: { prompt: "overdue rows first", src: "src/billing/InvoiceTable.tsx:30:9", component: "InvoiceTable", route: "/invoices" },
  };

  it("a skipped run that landed nothing is its own prompt turn, placed by its time, with only its skipped pill", () => {
    const entries = withSkipped(entriesOf([step(1, 1_000), step(2, 3_000)], 2), [sort]);
    expect(entries.map((e) => e.id)).toEqual([2, -2_500, 1]);
    const own = entries[1]!;
    expect(own).toMatchObject({
      kind: "prompt",
      steps: [],
      who: "You",
      agent: "FakeAgent",
      prompt: "overdue rows first",
      target: "InvoiceTable",
      undone: false,
    });
    expect(skippedLabel(own)).toBe("1 skipped");
    expect(skippedLabel(entries[0]!)).toBe("");
    // "You are here" stays above the newest landed entry; a skipped run changed no file.
    expect(hereIndex(entries)).toBe(0);
    // ↵ and the way in by step find landed entries only.
    expect(entryAt(entries, 1)!.id).toBe(1);
  });

  it("a skipped run whose run also landed steps joins that turn", () => {
    const entries = withSkipped(entriesOf([step(1, 1_000, { runId: "job-9" }), step(2, 1_200, { runId: "job-9" })], 2), [sort]);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.skipped).toEqual([sort]);
    expect(skippedLabel(entries[0]!)).toBe("1 skipped");
  });

  it("search finds a skipped change, the filters treat its turn as an agent's, and Run it now targets its element and screen", () => {
    const entries = withSkipped(entriesOf([step(1, 1_000)], 1), [{ ...sort, person: "Maya" }], "Ben");
    expect(filterEntries(entries, "all", "overdue").map((e) => e.id)).toEqual([-2_500]);
    expect(filterEntries(entries, "agents").map((e) => e.id)).toEqual([-2_500, 1]);
    expect(filterEntries(entries, "mine").map((e) => e.id)).toEqual([1]);
    const frames = [
      { id: "home", name: "Home", route: "/" },
      { id: "inv", name: "Invoices", route: "/invoices" },
    ];
    expect(followUpTarget(entries[0]!, frames)).toEqual({
      frameId: "inv",
      name: "InvoiceTable",
      element: { src: sort.rerun.src, name: "InvoiceTable", isComponent: true, box: { x: 0, y: 0, width: 0, height: 0 } },
    });
  });
});

describe("History: the app as it was at a step (SF-10, the Viewing banner)", () => {
  const st = (n: number, route: string): Step => ({ n, label: `step ${n}`, route }) as Step;
  const steps = [st(1, "/invoices"), st(2, "/dashboard"), st(3, "/invoices"), st(4, "/invoices")];
  const inv = { id: "f1", name: "Invoices", route: "/invoices" };
  const dash = { id: "f2", name: "Dashboard", route: "/dashboard" };

  it("keeps a frame live when no later step changed its screen", () => {
    expect(frameAtStep(steps, 4, inv)).toEqual({ kind: "live" });
    expect(frameAtStep(steps, 2, dash)).toEqual({ kind: "live" });
  });

  it("shows the after picture of the last step at or before it on that screen", () => {
    expect(frameAtStep(steps, 2, inv)).toEqual({ kind: "shot", n: 1, side: "after" });
    expect(frameAtStep(steps, 3, inv)).toEqual({ kind: "shot", n: 3, side: "after" });
  });

  it("shows the before picture of the first later step when the screen changed only after it", () => {
    expect(frameAtStep(steps, 1, dash)).toEqual({ kind: "shot", n: 2, side: "before" });
  });

  it("counts a later step that recorded no screen as changing every screen, with no picture rather than the app now", () => {
    const loose = [st(1, "/invoices"), { n: 2, label: "step 2" } as Step];
    expect(frameAtStep(loose, 1, inv)).toEqual({ kind: "shot", n: 1, side: "after" });
    expect(frameAtStep(loose, 1, dash)).toEqual({ kind: "missing" });
    expect(frameAtStep(loose, 2, dash)).toEqual({ kind: "live" });
  });

  it("has nothing for a draft or a frame with no screen, rather than showing the app now", () => {
    expect(frameAtStep(steps, 1, { ...inv, draft: true })).toEqual({ kind: "none" });
    expect(frameAtStep(steps, 1, { id: "f3", name: "Loose", route: null })).toEqual({ kind: "none" });
  });

  it("viewing a step keeps History open in the right slot, and Back to now clears viewing", () => {
    const v = createViewStore();
    v.getState().openHistory(3);
    v.getState().setHistoryHover(["f1"]);
    v.getState().viewStep({ n: 3, at: "13:30" });
    expect(v.getState().historyViewing).toEqual({ n: 3, at: "13:30" });
    expect(v.getState().historyOpen).toBe(true);
    expect(v.getState().historyHover).toEqual([]);
    v.getState().viewStep(null);
    expect(v.getState().historyViewing).toBeNull();
  });

  it("the Viewing banner's Restore to here asks History for the viewed step only when it is restorable", () => {
    const v = createViewStore();
    v.getState().openHistory();
    // Not viewing: nothing to ask.
    v.getState().restoreViewing();
    expect(v.getState().historyRestoreAsk).toBeNull();
    // Viewing a turn that restoring would not change (or an undone one): no ask.
    v.getState().viewStep({ n: 3, at: "13:30", turnsAgo: 1, restorable: false });
    v.getState().restoreViewing();
    expect(v.getState().historyRestoreAsk).toBeNull();
    // A restorable turn: History is asked for that step; taking the ask clears it.
    v.getState().viewStep({ n: 3, at: "13:30", turnsAgo: 1, restorable: true });
    v.getState().restoreViewing();
    expect(v.getState().historyRestoreAsk).toBe(3);
    v.getState().takeRestoreAsk();
    expect(v.getState().historyRestoreAsk).toBeNull();
  });
});

describe("T-HI-01: pending running run at top & restore turns", () => {
  it("prepends live running runs as pending turns at the top, above landed steps", async () => {
    const mod = await import("./turns.js");
    const steps: Step[] = [
      { n: 1, kind: "prompt", label: "Tighter header", prompt: "Tighter header", runId: "r1", agent: "Claude", at: at(0, 14, 1) },
      { n: 2, kind: "revert", label: 'Restored to "Start"', at: at(0, 14, 2) },
    ];
    const base = mod.entriesOf(steps, 2, "You");
    const withRun = mod.withPendingRun(base, [
      { id: "r2", prompt: "Overdue rows louder", state: "running", by: "you", agent: "Claude Code", at: at(0, 14, 5) },
      { id: "r1", prompt: "Tighter header", state: "landed", by: "you", agent: "Claude", at: at(0, 14, 1) },
    ]);
    expect(withRun[0]).toMatchObject({ pending: true, prompt: "Overdue rows louder", agent: "Claude Code" });
    expect(withRun[1]).toMatchObject({ kind: "revert", line: 'Restored to "Start"' });
    expect(withRun[2]).toMatchObject({ kind: "prompt", prompt: "Tighter header" });
  });

  it("#1732: a ×3 run settled by Keep all is a settled turn in time order, never Working", async () => {
    const mod = await import("./turns.js");
    const steps: Step[] = [
      { n: 1, kind: "prompt", label: "Tighter header", prompt: "Tighter header", runId: "r1", agent: "Claude", at: at(0, 14, 1) },
      { n: 2, kind: "prompt", label: "Bigger total", prompt: "Bigger total", runId: "r3", agent: "Claude", at: at(0, 14, 9) },
    ];
    const base = mod.entriesOf(steps, 2, "You");
    const items = [{}, {}, { failed: "timed out" }, {}];
    const all = mod.withPendingRun(base, [
      { id: "r2", prompt: "Three takes", state: "stopped", by: "you", agent: "fake", at: at(0, 14, 3), endedAt: at(0, 14, 5), options: { kept: true, items } },
    ]);
    expect(all.map((e) => e.prompt)).toEqual(["Bigger total", "Three takes", "Tighter header"]);
    expect(all[1]).toMatchObject({ settled: "kept as explore drafts", line: "Kept 3 as explore drafts", agent: "fake", runId: "r2", steps: [] });
    expect(all[1]!.pending).toBeUndefined();
    // Still running with its options waiting: the usual pending turn.
    const waiting = mod.withPendingRun(base, [{ id: "r2", prompt: "Three takes", state: "running", by: "you", at: at(0, 14, 3), options: { items } }]);
    expect(waiting[0]).toMatchObject({ pending: true, line: "Working…" });
  });
});

describe("shotPair and shotInText (C11 › before and after, editor 1's ChangeShots #1369)", () => {
  it("compares the element close-up when both sides have one, else the screen", () => {
    expect(shotPair({ before: "b.png", after: "a.png", element: { before: "be.png", after: "ae.png" } })).toEqual({
      before: "be.png",
      after: "ae.png",
      of: "element",
    });
    expect(shotPair({ before: "b.png" })).toEqual({ before: "b.png", of: "screen" });
    // While the after picture is taken, the before close-up already shows: no jump from screen to element.
    expect(shotPair({ before: "b.png", element: { before: "be.png" }, pending: true })).toEqual({ before: "be.png", of: "element" });
    expect(shotPair(null)).toEqual({ of: "screen" });
  });

  it("names the screen by its frame, and shows a raw route in repo files only", () => {
    const c = { width: 1280, height: 800, theme: "dark", route: "/__inspa/drafts/d-1" };
    expect(shotInText(c, "Invoices", false)).toBe("1280 × 800 · dark theme · Invoices");
    expect(shotInText(c, undefined, false)).toBe("1280 × 800 · dark theme");
    expect(shotInText({ width: 390, height: 844, route: "/invoices" }, undefined, true)).toBe("390 × 844 · the app's own theme · /invoices");
    expect(shotInText(undefined, "Invoices", true)).toBe("");
  });
});

describe("revert cards read in the designer's words (V3-10 Kinds, state 5)", () => {
  const p = (n: number, runId: string, prompt: string): Step => ({ n, label: `${prompt} - font-weight: 700`, kind: "prompt", prompt, runId });
  const undid = (n: number, label: string, extra: Partial<Step> = {}): Step => ({ n, label, kind: "revert", ...extra });

  it("reads the steps a revert took back from #879's reverts, else from the daemon's summary", () => {
    expect(revertedSteps(undid(5, "Undid change 2: Turn two change - font-weight: 700"))).toEqual([2]);
    expect(revertedSteps(undid(5, "Undid changes 2, 3, 4"))).toEqual([2, 3, 4]);
    expect(revertedSteps({ ...undid(5, "Undid changes 9"), reverts: [3] } as Step)).toEqual([3]);
    expect(revertedSteps(undid(5, "Something else"))).toEqual([]);
  });

  it("one turn taken back quotes its prompt, never a step number or the label's raw CSS", () => {
    const steps = [p(1, "r1", "Turn one"), p(2, "r2", "Turn two change"), p(3, "r2", "Turn two change"), undid(4, "Undid changes 2, 3")];
    const e = entriesOf(steps, 4);
    expect(e[0]).toMatchObject({ kind: "revert", line: 'Undid "Turn two change"' });
    expect(e[0]!.line).not.toMatch(/change \d|font-weight/);
    // Its change row says the same, and the step keeps its number for Undo and the viewing path.
    expect(e[0]!.steps.map((s) => [s.n, s.label])).toEqual([[4, 'Undid "Turn two change"']]);
    // Only some of its changes: "a change in".
    expect(entriesOf([...steps.slice(0, 3), undid(4, "Undid change 3: Turn two change - font-weight: 700")], 4)[0]!.line).toBe(
      'Undid a change in "Turn two change"',
    );
  });

  it("several turns taken back is a restore to the turn before them, with the counts", () => {
    const steps = [p(1, "r1", "Denser table"), p(2, "r2", "Overdue louder"), p(3, "r3", "Sort overdue first"), p(4, "r3", "Sort overdue first")];
    const e = entriesOf([...steps, undid(5, "Undid changes 2, 3, 4")], 5);
    expect(e[0]!.line).toBe('Restored to "Denser table" · Undid 2 turns · 3 changes');
    // Undo restore takes back the restore turn, which reads by its own plain line.
    const back = entriesOf([...steps, undid(5, "Undid changes 2, 3, 4"), undid(6, "Undid change 5: revert")], 6);
    expect(back[0]!.line).toBe('Undid the restore to "Denser table"');
    // The toast's Undo after Undo this change brings the turn back.
    const again = entriesOf([...steps.slice(0, 2), undid(3, "Undid change 2: Overdue louder"), undid(4, "Undid change 3: Undid change 2")], 4);
    expect(again.map((x) => x.line).slice(0, 2)).toEqual(['Brought back "Overdue louder"', 'Undid "Overdue louder"']);
  });

  it("a step no entry holds still reads in words", () => {
    expect(revertLine([7], [])).toBe("Undid a change");
    expect(revertLine([7, 8], [])).toBe("Undid 2 changes");
    // A label that names no steps keeps its line.
    expect(entriesOf([undid(1, "Rolled back the header")], 1)[0]!.line).toBe("Rolled back the header");
  });
});

describe("AU-11: History speaks the designer's words", () => {
  it("names the agent by its product name, never the model id", async () => {
    const { agentName } = await import("./turns.js");
    expect(agentName("claude")).toBe("Claude Code");
    expect(agentName("openai")).toBe("Codex");
    expect(agentName("codex")).toBe("Codex");
    expect(agentName("cursor")).toBe("Cursor");
    expect(agentName("fake")).toBe("Fake agent");
    expect(agentName("Claude Code")).toBe("Claude Code");
    expect(agentName("default")).toBe("Agent");
    expect(agentName(undefined)).toBe("Agent");
    const steps: Step[] = [{ n: 1, label: "Sort", kind: "prompt", prompt: "Sort overdue first", runId: "r1", agent: "claude", at: 0 }];
    expect(entriesOf(steps, 1)[0]!.agent).toBe("Claude Code");
    expect(entriesOf([{ ...steps[0]!, agent: "default" }], 1)[0]!.agent).not.toBe("default");
  });

  it("says when as a designer would, seconds to weeks, with the absolute time for hover", async () => {
    const { relativeTime, absoluteTime } = await import("./turns.js");
    const now = Date.UTC(2026, 11, 11, 18, 0, 0);
    const ago = (ms: number) => relativeTime(now - ms, now);
    const s = 1000;
    const m = 60 * s;
    const h = 60 * m;
    const d = 24 * h;
    expect(ago(0)).toBe("just now");
    expect(relativeTime(now + 5 * s, now)).toBe("just now");
    expect(ago(9 * s)).toBe("just now");
    expect(ago(42 * s)).toBe("42 sec ago");
    expect(ago(2 * m)).toBe("2 min ago");
    expect(ago(59 * m)).toBe("59 min ago");
    expect(ago(3 * h)).toBe("3 h ago");
    expect(ago(30 * h)).toBe("yesterday");
    expect(ago(4 * d)).toBe("4 days ago");
    expect(ago(7 * d)).toBe("1 week ago");
    expect(ago(20 * d)).toBe("2 weeks ago");
    expect(ago(60 * d)).toMatch(/2026/);
    expect(relativeTime(undefined, now)).toBe("");
    expect(absoluteTime(now)).toMatch(/2026, \d\d:\d\d$/);
  });

  it("the way in counts turns", async () => {
    const { turnsLabel } = await import("./turns.js");
    expect(turnsLabel(0)).toBe("no turns");
    expect(turnsLabel(1)).toBe("1 turn");
    expect(turnsLabel(12)).toBe("12 turns");
  });
});
