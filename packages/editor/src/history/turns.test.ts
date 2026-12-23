import { describe, expect, it } from "vitest";
import type { Step } from "../session.js";
import { createViewStore } from "../view.js";
import { landedText } from "./LandedToast.js";
import { entriesOf, frameAtStep, framesChanged, plainLine, relativeTime, revertedSteps, revertLine, shortTime } from "./turns.js";

const result = { attempt: 1, passed: true, findings: [], rendered: true, score: { tokens: 3, components: 0, raw: 0, share: 1 }, durationMs: 400 };
const passedCheck: NonNullable<Step["check"]> = { result, retried: false, marked: false };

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

describe("a change made by hand, in plain words", () => {
  it.each([
    ["Design system: --color-accent (base) #2b59ff → #0f766e", "Changed the accent color"],
    ["Design system: --primary (dark) oklch(0.9 0 0) → oklch(0.5 0 0)", "Changed the primary color in dark"],
    ["Design system: --space-2 8px → 10px", "Changed the space 2"],
    ["Design system: new token --color-brand-2: #7c3aed", "Added the brand 2 color"],
    ["Button · Fill · brand → ink", "Button fill"],
    [".card border-radius: 4px → 8px (Card.css)", "Corner radius"],
    ["Deleted <StatusPill> (InvoiceTable.tsx:42)", "Deleted status pill"],
    ["Edits made outside Inspa", "Edits made outside Inspa"],
  ])("%s", (line, said) => expect(plainLine(line)).toBe(said));
});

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
      at: at(0, 14, 0),
      undone: false,
    });
  });

  it("a run is undone only when every one of its steps is", () => {
    const run: Step[] = [
      { n: 1, label: "a", kind: "prompt", prompt: "p", runId: "r1" },
      { n: 2, label: "b", kind: "prompt", prompt: "p", runId: "r1" },
    ];
    expect(entriesOf(run, 1)[0]!.undone).toBe(false);
    expect(entriesOf(run, 0)[0]!.undone).toBe(true);
  });

  it("the landed toast names the prompt in a line", () => {
    expect(landedText("Overdue rows louder")).toBe("Overdue rows louder landed");
    expect(landedText("x".repeat(80))).toMatch(/^x{47}… landed$/);
  });
});

describe("History and changes: the ways in (SH-12)", () => {
  it("openHistory opens the sheet on a step ; ⇧H toggles it", () => {
    const view = createViewStore({ reducedMotion: true });
    view.getState().open("designs");
    view.getState().openHistory(3);
    expect(view.getState()).toMatchObject({ historyOpen: true, historyAt: 3, popover: null });
    view.getState().toggleHistory();
    expect(view.getState().historyOpen).toBe(false);
    view.getState().toggleHistory();
    expect(view.getState()).toMatchObject({ historyOpen: true, historyAt: null });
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
    v.getState().viewStep({ n: 3, at: "8 min ago", frames: [] });
    expect(v.getState().historyViewing).toEqual({ n: 3, at: "8 min ago", frames: [] });
    expect(v.getState().historyOpen).toBe(true);
    v.getState().viewStep(null);
    expect(v.getState().historyViewing).toBeNull();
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

  it("says when as a designer would, seconds to weeks, and short at the end of a row", () => {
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
    expect([shortTime(now - 8 * m, now), shortTime(now - 30 * h, now)]).toEqual(["8 min", "Yesterday"]);
  });
});
