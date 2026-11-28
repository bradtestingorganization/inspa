/** Change timing (#1372): the total on a change's row, the four-part bar in its details, the session's time per mode. */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseSession, type SessionInfo, type SessionStep } from "./api.js";
import { ChangeTiming, ChangeTotal, SessionTiming, elementCount, sessionTimingGroups } from "./ChangeTiming.js";
import { HistoryPanel } from "./History.js";
import { ThreadEntryItem } from "./Thread.js";
import type { ThreadEntry } from "./threadModel.js";

afterEach(cleanup);

const AT = "2026-11-11T10:00:00Z";
const timing = (over: Partial<NonNullable<SessionStep["timing"]>> = {}): NonNullable<SessionStep["timing"]> => ({
  queuedAt: AT,
  mode: "scoped",
  model: "haiku",
  agentStartedMs: 120,
  firstToolMs: 2400,
  firstWriteMs: 9400,
  agentFinishedMs: 18000,
  doneMs: 18150,
  reloadMs: 18400,
  ...over,
});
const step = (n: number, over: Partial<SessionStep> = {}): SessionStep => ({ n, kind: "prompt", prompt: `change ${n}`, at: AT, timing: timing(), ...over });

const legend = (root: HTMLElement) => [...root.querySelectorAll(".ip-timing-legend li")].map((li) => li.textContent);
const widths = (root: HTMLElement): Record<string, number> =>
  Object.fromEntries([...root.querySelectorAll<HTMLElement>(".ip-timing-seg")].map((s) => [s.dataset.part ?? "", Number(s.style.flexGrow)]));

describe("ChangeTotal / ChangeTiming (#1372)", () => {
  it("shows the total on the row", () => {
    render(<ChangeTotal step={step(3)} />);
    expect(screen.getByTestId("history-total-3").textContent).toBe("18.4 s");
  });

  it("shows the breakdown as a bar with the four parts labelled, and how the edit ran", () => {
    render(<ChangeTiming step={step(3)} />);
    const box = screen.getByTestId("history-timing-3");
    expect(box.dataset.mode).toBe("scoped");
    expect(legend(box)).toEqual(["Start2.4 s", "Reading7.0 s", "Writing8.6 s", "Reload0.4 s"]);
    // Each segment is as wide as its share of the total, in order.
    const w = widths(box);
    expect(Object.keys(w)).toEqual(["start", "reading", "writing", "reload"]);
    expect(w.start).toBeCloseTo(2400 / 18400);
    expect(w.writing).toBeCloseTo(8600 / 18400);
    expect(Object.values(w).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(box.querySelector(".ip-timing-bar")!.getAttribute("aria-label")).toBe("Where the time went: Start 2.4 s, Reading 7.0 s, Writing 8.6 s, Reload 0.4 s");
    expect(within(box).getByText("Scoped")).toBeTruthy();
    expect(within(box).getByText("haiku")).toBeTruthy();
    expect(within(box).getByText("18.4 s")).toBeTruthy();
    expect(screen.queryByTestId("history-timing-warm-3")).toBeNull();
    expect(screen.queryByTestId("history-timing-group-3")).toBeNull();
  });

  it("says when the edit needed a wider search, ran on the warm agent, or had no reload reported", () => {
    const { reloadMs: _none, ...noReload } = timing({ mode: "open", widened: true, warm: true });
    render(<ChangeTiming step={step(2, { timing: noReload })} />);
    const box = screen.getByTestId("history-timing-2");
    expect(within(box).getByText("Open (needed a wider search)")).toBeTruthy();
    // #1494: warm is its own word in the breakdown.
    expect(screen.getByTestId("history-timing-warm-2").textContent).toBe("warm");
    // #1701: it says what happened and makes no claim about speed (none has been measured).
    const help = screen.getByTestId("history-timing-warm-2").getAttribute("title")!;
    expect(help).toMatch(/kept ready between edits/);
    expect(help).not.toMatch(/soon|fast|quick|speed|sav/i);
    expect(box.querySelector(".ip-timing-head")!.textContent).toBe("18.1 sOpen (needed a wider search)warmhaiku");
    expect(legend(box)[3]).toBe("Reload0.1 s (no reload seen)");
  });

  it("a direct edit shows no model and leaves parts of 0 out of the bar", () => {
    render(<ChangeTiming step={step(1, { kind: "text", timing: { queuedAt: AT, mode: "direct", firstWriteMs: 12, doneMs: 40, reloadMs: 190 } })} />);
    const box = screen.getByTestId("history-timing-1");
    expect(within(box).getByText("Direct")).toBeTruthy();
    expect(Object.keys(widths(box))).toEqual(["start", "writing", "reload"]);
    expect(legend(box)).toEqual(["Start12 ms", "Reading0 ms", "Writing28 ms", "Reload0.1 s"]);
  });

  it("a multi-select change is one group: one run, one time, for all its elements", () => {
    const multi = step(4, { src: "src/App.tsx:7:7", also: [{ src: "src/App.tsx:13:9" }, { src: "src/App.tsx:20:3" }] });
    expect(elementCount(multi)).toBe(3);
    expect(elementCount(step(5, { src: "src/App.tsx:7:7", count: 12 }))).toBe(12);
    expect(elementCount(step(6))).toBe(0);
    render(<ChangeTiming step={multi} />);
    expect(screen.getByTestId("history-timing-group-4").textContent).toBe("One run for 3 elements");
  });

  it("a multi-select across files says how many runs ran at the same time, and the time of each (#1367)", () => {
    const groups = [
      { file: "src/billing/InvoicesPage.tsx", elements: 2, startedMs: 100, finishedMs: 2100, ok: true },
      { file: "src/components/Card.tsx", elements: 1, startedMs: 110, finishedMs: 1910, ok: true },
      { file: "src/components/Button.tsx", elements: 1, startedMs: 120, finishedMs: 620, ok: false },
    ];
    const multi = step(7, {
      src: "src/billing/InvoicesPage.tsx:32:13",
      also: [{ src: "src/billing/InvoicesPage.tsx:33:13" }, { src: "src/components/Card.tsx:5:10" }, { src: "src/components/Button.tsx:10:10" }],
      timing: { queuedAt: AT, mode: "scoped", model: "haiku", agentStartedMs: 100, firstToolMs: 300, firstWriteMs: 900, agentFinishedMs: 2100, doneMs: 2200, groups },
    });
    render(<ChangeTiming step={multi} />);
    // 2.0 + 1.8 + 0.5 s of agent time in 2.0 s on the clock.
    expect(screen.getByTestId("history-timing-group-7").textContent).toBe("3 runs at the same time for 4 elements, 2.3 s saved");
    const calls = within(screen.getByTestId("history-timing-calls-7")).getAllByRole("listitem");
    expect(calls.map((li) => li.textContent)).toEqual(["InvoicesPage.tsx2.0 s", "Card.tsx1.8 s", "Button.tsx0.5 s (failed)"]);
  });

  it("renders nothing for a step that was not timed", () => {
    const { container } = render(
      <>
        <ChangeTotal step={{ n: 1 }} />
        <ChangeTiming step={{ n: 1 }} />
      </>,
    );
    expect(container.innerHTML).toBe("");
  });
});

describe("SessionTiming: the session's time per group (#1372)", () => {
  const steps: SessionStep[] = [
    { n: 0, kind: "manual", at: AT },
    step(1),
    step(2, { timing: timing({ mode: "open", agentFinishedMs: 40000, doneMs: 40100, reloadMs: 40300 }) }),
    step(3, { kind: "text", timing: { queuedAt: AT, mode: "direct", firstWriteMs: 12, doneMs: 40 } }),
    step(4),
    step(5, { kind: "manual", timing: undefined as never }),
    step(6), // undone: after the current step
  ];

  it("groups the timed changes up to the current step by how they ran", () => {
    const groups = sessionTimingGroups(steps, 5);
    expect(groups.map((g) => [g.mode, g.count, g.totalMs])).toEqual([
      ["direct", 1, 40],
      ["scoped", 2, 36800],
      ["open", 1, 40300],
    ]);
    expect(groups[1]!.parts.map((p) => p.ms)).toEqual([4800, 14000, 17200, 800]);
  });

  it("shows the count and total, and per group its changes, time and bar", () => {
    render(<SessionTiming steps={steps} cur={5} />);
    const box = screen.getByTestId("history-session-timing");
    expect(box.querySelector("summary")!.textContent).toBe("4 timed changes · 77.1 s");
    const scoped = screen.getByTestId("history-timing-mode-scoped");
    expect(scoped.querySelector(".ip-timing-head")!.textContent).toBe("Scoped2 changes36.8 s");
    expect(legend(scoped)).toEqual(["Start4.8 s", "Reading14.0 s", "Writing17.2 s", "Reload0.8 s"]);
    expect(screen.getByTestId("history-timing-mode-direct").querySelector(".ip-timing-head")!.textContent).toBe("Direct1 change40 ms");
    expect(screen.getByTestId("history-timing-mode-open")).toBeTruthy();
  });

  it("stays out of the way until two changes are timed", () => {
    const { container } = render(<SessionTiming steps={steps.slice(0, 2)} cur={1} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("the Changes rows (#1372)", () => {
  const session: SessionInfo = {
    id: "s",
    name: "Design session",
    cur: 2,
    steps: [
      { n: 0, kind: "manual", at: AT },
      step(1, { model: "haiku", elapsedMs: 18000 }),
      step(2, { model: "haiku", elapsedMs: 9000, timing: timing({ agentFinishedMs: 9000, firstToolMs: 1000, firstWriteMs: 4000, doneMs: 9100, reloadMs: 9300 }) }),
    ],
  };
  const props = { busy: false, note: null, onGoto: vi.fn(), onDrop: vi.fn() };

  it("each row shows its total; its details show the breakdown; the model is not repeated with a rounded time", () => {
    render(<HistoryPanel {...props} session={session} />);
    // The total is on the row itself, open or not.
    expect(screen.getByTestId("history-total-1").textContent).toBe("18.4 s");
    expect(screen.getByTestId("history-total-2").textContent).toBe("9.3 s");
    expect(screen.getByTestId("history-total-1").closest(".ip-history-head")).toBeTruthy();
    // The breakdown is in the row's details (the body, shown when the row is open).
    const row1 = screen.getByTestId("history-step-1");
    expect(row1.dataset.open).toBeUndefined();
    expect(screen.getByTestId("history-timing-1").closest(".ip-history-body")).toBeTruthy();
    fireEvent.click(within(row1).getByLabelText("Details of change 1"));
    expect(row1.dataset.open).toBe("true");
    expect(legend(screen.getByTestId("history-timing-1"))).toEqual(["Start2.4 s", "Reading7.0 s", "Writing8.6 s", "Reload0.4 s"]);
    expect(screen.getByTestId("history-run-1").textContent).toBe("haiku");
    expect(screen.getByTestId("history-session-timing").querySelector("summary")!.textContent).toBe("2 timed changes · 27.7 s");
  });

  it("a step without a timing keeps the old model and elapsed label", () => {
    const old: SessionInfo = { ...session, cur: 1, steps: [session.steps[0]!, { n: 1, kind: "prompt", prompt: "old", at: AT, model: "sonnet", elapsedMs: 48000 }] };
    render(<HistoryPanel {...props} session={old} />);
    expect(screen.getByTestId("history-run-1").textContent).toBe("sonnet · 48s");
    expect(screen.queryByTestId("history-total-1")).toBeNull();
    expect(screen.queryByTestId("history-timing-1")).toBeNull();
    expect(screen.queryByTestId("history-session-timing")).toBeNull();
  });

  it("parseSession keeps a well-formed timing and drops a malformed one", () => {
    const parsed = parseSession({
      id: "s",
      cur: 2,
      steps: [
        { n: 0, kind: "manual", at: AT },
        { n: 1, kind: "prompt", at: AT, timing: { ...timing(), junk: true, firstToolMs: "x" } },
        { n: 2, kind: "prompt", at: AT, timing: { mode: "fast" } },
      ],
    })!;
    expect(parsed.steps[1]!.timing).toEqual({ ...timing(), firstToolMs: undefined });
    expect(parsed.steps[1]!.timing).not.toHaveProperty("junk");
    expect(parsed.steps[2]!.timing).toBeUndefined();
  });
});

describe("the path and the time on the change itself (#1494)", () => {
  const entry = (n: number, over: Partial<ThreadEntry> = {}): ThreadEntry => ({
    id: `t${n}`,
    prompt: `change ${n}`,
    selection: { src: "src/App.tsx:7:7" },
    status: "done",
    progress: [],
    files: ["src/App.tsx"],
    headline: "Made it denser",
    durationMs: 3000,
    step: n,
    ...over,
  });
  const item = (e: ThreadEntry) => <ThreadEntryItem e={e} compact busy={false} onRetry={vi.fn()} onEditRerun={vi.fn()} />;
  const session: SessionInfo = {
    id: "s",
    name: "Design session",
    cur: 5,
    steps: [
      { n: 0, kind: "manual", at: AT },
      step(1, { kind: "text", timing: { queuedAt: AT, mode: "direct", firstWriteMs: 12, doneMs: 40, reloadMs: 190 } }),
      step(2, { timing: timing({ firstToolMs: 900, firstWriteMs: 3000, agentFinishedMs: 8200, doneMs: 8250, reloadMs: 8400 }) }),
      step(3, { timing: timing({ mode: "open", widened: true, agentFinishedMs: 30800, doneMs: 30900, reloadMs: 31020 }) }),
      step(4, { timing: timing({ warm: true, firstToolMs: 300, firstWriteMs: 900, agentFinishedMs: 2000, doneMs: 2050, reloadMs: 2100 }) }),
      { n: 5, kind: "prompt", prompt: "old", at: AT, model: "sonnet", elapsedMs: 48000 },
    ],
  };
  const props = { busy: false, note: null, onGoto: vi.fn(), onDrop: vi.fn() };
  const status = (n: number) => within(screen.getByTestId(`history-step-${n}`)).getByTestId("thread-status").textContent;

  it("a finished entry in its step's row reads the path and the time, from the step's timing", () => {
    render(<HistoryPanel {...props} session={session} detailOf={(n) => (n > 0 ? item(entry(n)) : null)} />);
    expect(status(1)).toBe("Done · Made it denser · Direct · 0.2 s");
    expect(status(2)).toBe("Done · Made it denser · Scoped · 8.4 s");
    expect(status(3)).toBe("Done · Made it denser · Open (needed a wider search) · 31 s");
    const path = within(screen.getByTestId("history-step-3")).getByTestId("thread-path");
    expect(path.dataset.mode).toBe("open");
    expect(path.dataset.warm).toBeUndefined();
    expect(within(path).getByText("Open (needed a wider search)").title).toBe("The agent could search the whole project");
  });

  it("a warm edit says warm in the entry and in the row's breakdown", () => {
    render(<HistoryPanel {...props} session={session} detailOf={(n) => (n > 0 ? item(entry(n)) : null)} />);
    expect(status(4)).toBe("Done · Made it denser · Scoped · 2.1 s · warm");
    expect(within(screen.getByTestId("history-step-4")).getByTestId("thread-path").dataset.warm).toBe("");
    expect(screen.getByTestId("history-timing-warm-4").textContent).toBe("warm");
    expect(screen.queryByTestId("history-timing-warm-2")).toBeNull();
  });

  it("a step with no timing shows what it showed before: the entry's own seconds", () => {
    render(<HistoryPanel {...props} session={session} detailOf={(n) => (n > 0 ? item(entry(n)) : null)} />);
    expect(status(5)).toBe("Done · Made it denser · 3.0 s");
    expect(within(screen.getByTestId("history-step-5")).queryByTestId("thread-path")).toBeNull();
    // Outside a row, with no timing of its own, an entry is unchanged too.
    cleanup();
    render(item(entry(9, { status: "error", error: "boom" })));
    expect(screen.getByTestId("thread-status").textContent).toBe("Failed · boom · 3.0 s");
    expect(screen.queryByTestId("thread-path")).toBeNull();
  });

  it("an entry that carries its own timing shows it without a row; a running one waits", () => {
    const own = timing({ mode: "open", agentFinishedMs: 12000, doneMs: 12100, reloadMs: 12200 });
    render(item(entry(7, { timing: own })));
    expect(screen.getByTestId("thread-status").textContent).toBe("Done · Made it denser · Open · 12 s");
    cleanup();
    render(item(entry(8, { status: "running", timing: own })));
    expect(screen.getByTestId("thread-status").textContent).toBe("Running…");
  });
});
