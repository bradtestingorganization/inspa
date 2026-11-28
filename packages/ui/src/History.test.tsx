/** Fork session (#493): the History panel's Fork from here and session switcher, alone and in the App. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseSessionList, type InspaApi, type SessionAction, type SessionActionResult, type SessionInfo, type SessionSummary } from "./api.js";
import { App } from "./App.js";
import { publishLiveCheck, showScreenCheck, type LiveCheck } from "./designCheckBus.js";
import { changeBadge, changeCheck, HistoryPanel, sessionLabel, storedFindings, type HistoryPanelProps } from "./History.js";
import { undoOp } from "./ChangeUndo.js";
import { ApiError } from "./api/http.js";
import { ThreadEntryItem } from "./Thread.js";
import { openPanel } from "./test/panels.js";

afterEach(() => {
  cleanup();
  publishLiveCheck(null);
});

const AT = "2026-11-06T10:00:00Z";
const session = (id: string, name: string, prompts: string[], cur = prompts.length): SessionInfo => ({
  id,
  name,
  cur,
  steps: [{ n: 0, kind: "manual", summary: "Session start", at: AT }, ...prompts.map((p, i) => ({ n: i + 1, kind: "prompt", prompt: p, at: AT }))],
});
const summary = (s: SessionInfo, current: boolean): SessionSummary => ({
  id: s.id,
  name: s.name,
  steps: s.steps.length - 1,
  cur: s.cur,
  updatedAt: AT,
  current,
});

describe("HistoryPanel fork + switcher (#493)", () => {
  const a = session("a", "Invoice polish", ["denser", "bolder"]);
  const b = session("b", "Invoice polish (fork from step 1)", ["denser", "bluer", "rounder"]);

  it("labels sessions with name, step count and time", () => {
    expect(sessionLabel({ name: "X", steps: 1, updatedAt: "" })).toBe("X · 1 step");
    expect(sessionLabel({ name: "X", steps: 3, updatedAt: AT })).toMatch(/^X · 3 steps · \d/);
  });

  it("shows the switcher only with several sessions, and switches on change", () => {
    const onSwitch = vi.fn();
    const props = { session: a, busy: false, note: null, onGoto: vi.fn(), onDrop: vi.fn(), onSwitch };
    const { rerender } = render(<HistoryPanel {...props} sessions={[summary(a, true)]} />);
    expect(screen.queryByTestId("history-switcher")).toBeNull();
    rerender(<HistoryPanel {...props} sessions={[summary(a, true), summary(b, false)]} />);
    const select = screen.getByLabelText("Switch session") as HTMLSelectElement;
    expect(select.value).toBe("a");
    expect([...select.options].map((o) => o.textContent)).toEqual([
      expect.stringMatching(/^Invoice polish · 2 steps/),
      expect.stringMatching(/^Invoice polish \(fork from step 1\) · 3 steps/),
    ]);
    fireEvent.change(select, { target: { value: "b" } });
    expect(onSwitch).toHaveBeenCalledWith("b");
    rerender(<HistoryPanel {...props} busy sessions={[summary(a, true), summary(b, false)]} />);
    expect((screen.getByLabelText("Switch session") as HTMLSelectElement).disabled).toBe(true);
  });

  it("offers Fork from here on every step, start included", () => {
    const onFork = vi.fn();
    render(<HistoryPanel session={a} busy={false} note={null} onGoto={vi.fn()} onDrop={vi.fn()} onFork={onFork} />);
    expect(screen.getAllByRole("button", { name: /^Fork from here \(step/ })).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Fork from here (step 1)" }));
    expect(onFork).toHaveBeenCalledWith(1);
  });

  it("parses the session list, dropping malformed rows", () => {
    expect(
      parseSessionList([
        { id: "a", name: "A", steps: 2, cur: 1, updatedAt: AT, current: true, forkedFrom: { id: "z", step: 1 } },
        { id: "b" },
        null,
      ]),
    ).toEqual([{ id: "a", name: "A", steps: 2, cur: 1, updatedAt: AT, current: true, forkedFrom: { id: "z", step: 1 } }]);
  });
});

describe("App: fork and switch sessions (#493)", () => {
  function fakeServer() {
    const all: Record<string, SessionInfo> = { a: session("a", "Invoice polish", ["denser", "bolder"]) };
    let cur = "a";
    const api = {
      getConfig: vi.fn(async () => ({ appUrl: "http://localhost:5173" })),
      edit: vi.fn(async () => ({ ok: true, message: "", files: [] })),
      getSession: vi.fn(async () => structuredClone(all[cur]!)),
      listSessions: vi.fn(async () => Object.values(all).map((s) => summary(s, s.id === cur))),
      sessionAction: vi.fn(async (action: SessionAction, body: { n?: number; id?: string } = {}) => {
        if (action === "fork") {
          const src = all[cur]!;
          const f: SessionInfo = { id: "b", name: `${src.name} (fork from step ${body.n})`, cur: body.n!, steps: src.steps.slice(0, body.n! + 1) };
          all.b = f;
          cur = "b";
        } else if (action === "switch") cur = body.id!;
        return { session: structuredClone(all[cur]!), files: ["src/App.tsx"] };
      }),
    } satisfies InspaApi;
    return { api };
  }

  it("forks from a step, lists both sessions, and switches back", async () => {
    const { api } = fakeServer();
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    await act(async () => {
      openPanel("History");
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Fork from here (step 1)" }));
    });
    expect(api.sessionAction).toHaveBeenCalledWith("fork", { n: 1 });
    expect(screen.getByTestId("history-note").textContent).toContain("Forked from step 1");
    expect(screen.queryByTestId("history-step-2")).toBeNull();
    const select = (await screen.findByLabelText("Switch session")) as HTMLSelectElement;
    expect(select.value).toBe("b");
    await act(async () => {
      fireEvent.change(select, { target: { value: "a" } });
    });
    expect(api.sessionAction).toHaveBeenLastCalledWith("switch", { id: "a" });
    expect(screen.getByTestId("history-note").textContent).toContain("Switched to “Invoice polish”");
    expect(screen.getByTestId("history-step-2").textContent).toContain("bolder");
    expect((screen.getByLabelText("Switch session") as HTMLSelectElement).value).toBe("a");
  });
});

describe("Design check on each change (#1495): what the change introduced, as stored", () => {
  const spacing = { file: "src/Header.tsx", line: 12, kind: "spacing", value: "13", suggestion: "--space-3" };
  const colour = { file: "src/app.css", line: 4, kind: "color", value: "#123456", suggestion: "--color-ink" };
  const client = { file: "app/page.tsx", line: 1, kind: "client-boundary", value: "useState", message: 'needs "use client" for useState' };
  const s: SessionInfo = {
    id: "a",
    name: "A",
    cur: 3,
    steps: [
      { n: 0, kind: "manual", at: AT },
      { n: 1, kind: "prompt", prompt: "tighter", route: "/", at: AT },
      { n: 2, kind: "prompt", prompt: "bolder", route: "/", at: AT },
      { n: 3, kind: "inspector", summary: "Style", route: "/", at: AT },
    ],
  };
  const base = { session: s, busy: false, note: null, onGoto: vi.fn(), onDrop: vi.fn(), currentRoute: "/" };
  const findingsOf = (n: number) => (n === 1 ? [spacing, colour, client] : n === 2 ? [] : undefined);

  it("counts the off-system values a change added; client-boundary findings are listed apart", () => {
    expect(changeCheck([spacing, colour, client])).toEqual({ off: [spacing, colour], other: [client] });
    expect(changeCheck([])).toEqual({ off: [], other: [] });
    expect(changeBadge(0)).toBe("On system");
    expect(changeBadge(1)).toBe("Added 1 off-system");
    expect(changeBadge(2)).toBe("Added 2 off-system");
  });

  it("reads the findings stored with the step's prompt", () => {
    const e = { id: "t1", prompt: "tighter", selection: { src: "src/Header.tsx:10:5" }, status: "done" as const, progress: [], files: [], findings: [spacing], step: 1 };
    const detail = <ThreadEntryItem e={e} compact busy={false} onRetry={vi.fn()} onEditRerun={vi.fn()} />;
    expect(storedFindings(detail)).toEqual([spacing]);
    expect(storedFindings(null)).toBeUndefined();
    render(<HistoryPanel {...base} detailOf={(n) => (n === 1 ? detail : null)} />);
    expect(screen.getByTestId("history-check-1").getAttribute("aria-label")).toBe("Added 1 off-system");
  });

  it("is quiet on a change that was on system, names the count on one that was not, and shows nothing where no check ran", () => {
    render(<HistoryPanel {...base} findingsOf={findingsOf} />);
    const ok = screen.getByTestId("history-check-2");
    expect(ok.textContent).toBe("On system");
    expect(ok.tagName).toBe("SPAN");
    expect(ok.getAttribute("data-state")).toBe("ok");
    const off = screen.getByTestId("history-check-1");
    // A short chip in the row: the mark and the count. The words are its name and its tooltip.
    expect(off.textContent).toBe("2");
    expect(screen.getByRole("button", { name: "Added 2 off-system" })).toBe(off);
    expect(off.tagName).toBe("BUTTON");
    expect(off.getAttribute("title")).toContain("when it was made");
    expect(screen.queryByTestId("history-check-3")).toBeNull();
    expect(screen.queryByTestId("history-check-0")).toBeNull();
  });

  it("the count opens the row, which lists the findings as they were, and Show on page hands over to the screen's check", () => {
    const check: LiveCheck = { show: vi.fn() };
    publishLiveCheck(check);
    render(<HistoryPanel {...base} findingsOf={findingsOf} />);
    expect(screen.getByTestId("history-step-1").hasAttribute("data-open")).toBe(false);
    fireEvent.click(screen.getByTestId("history-check-1"));
    expect(screen.getByTestId("history-step-1").hasAttribute("data-open")).toBe(true);
    expect(check.show).not.toHaveBeenCalled(); // opening the row changes nothing on the page
    const list = screen.getByTestId("history-findings-1");
    expect(list.textContent).toContain("When it was made, this change added 2 off-system values");
    expect(screen.getAllByTestId("history-finding").map((li) => li.textContent)).toEqual(["src/Header.tsx:12 raw spacing 13 — use --space-3", "src/app.css:4 raw colour #123456 — use --color-ink"]);
    expect(screen.getByTestId("history-finding-other").textContent).toContain('needs "use client"');
    // The row has one action and it writes nothing: no fix of its own.
    expect([...list.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Show on page"]);
    fireEvent.click(screen.getByTestId("history-show-1"));
    expect(check.show).toHaveBeenCalledTimes(1);
  });

  it("Show on page presses the frame's check chip when there is one, so its popover opens with the page's outlines", () => {
    const check: LiveCheck = { show: vi.fn() };
    const chip = document.createElement("button");
    chip.setAttribute("data-testid", "check-menu");
    chip.setAttribute("aria-expanded", "false");
    const pressed = vi.fn(() => chip.setAttribute("aria-expanded", "true"));
    chip.addEventListener("click", pressed);
    document.body.append(chip);
    try {
      showScreenCheck(check);
      expect(pressed).toHaveBeenCalledTimes(1);
      expect(check.show).not.toHaveBeenCalled();
      // Open already: it is not pressed shut.
      showScreenCheck(check);
      expect(pressed).toHaveBeenCalledTimes(1);
      expect(check.show).toHaveBeenCalledTimes(1);
    } finally {
      chip.remove();
    }
  });

  it("offers no Show on page without a screen check, for a change made on another screen, or for an undone change", () => {
    const { rerender } = render(<HistoryPanel {...base} findingsOf={findingsOf} />);
    fireEvent.click(screen.getByTestId("history-check-1"));
    expect(screen.queryByTestId("history-show-1")).toBeNull();
    act(() => publishLiveCheck({ show: vi.fn() }));
    expect(screen.getByTestId("history-show-1")).toBeTruthy();
    rerender(<HistoryPanel {...base} currentRoute="/settings" findingsOf={findingsOf} />);
    expect(screen.queryByTestId("history-show-1")).toBeNull();
    rerender(<HistoryPanel {...base} session={{ ...s, cur: 0 }} findingsOf={findingsOf} />);
    expect(screen.queryByTestId("history-show-1")).toBeNull();
    // The badge is the same whatever happened since: it is about the change.
    expect(screen.getByTestId("history-check-1").getAttribute("aria-label")).toBe("Added 2 off-system");
  });
});

describe("Changes grouped by where they apply", () => {
  it("By screen: the design system, then each screen with its changes; By time: one list", () => {
    const s: SessionInfo = {
      id: "g",
      name: "Grouped",
      cur: 3,
      steps: [
        { n: 0, kind: "manual", summary: "Session start", at: AT },
        { n: 1, kind: "prompt", prompt: "Denser pricing", route: "/pricing", at: AT },
        { n: 2, kind: "tokens", summary: "Brand colour", at: AT },
        { n: 3, kind: "prompt", prompt: "Bolder hero", route: "/", at: AT },
      ],
    };
    render(<HistoryPanel session={s} busy={false} note={null} onGoto={vi.fn()} onDrop={vi.fn()} titles={new Map([["/pricing", "Pricing"]])} />);
    const heads = screen.getAllByTestId("history-group");
    expect(heads.map((h) => [h.dataset.scope, h.getAttribute("aria-label")])).toEqual([
      ["system", "Design system: 1 change"],
      ["screen", "/: 1 change"],
      ["screen", "Pricing · /pricing: 1 change"],
    ]);
    // A group closes and opens.
    expect(screen.getByTestId("history-step-1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Collapse Pricing · /pricing" }));
    expect(screen.queryByTestId("history-step-1")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand Pricing · /pricing" }));
    expect(screen.getByTestId("history-step-1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "By time" }));
    expect(screen.queryAllByTestId("history-group")).toHaveLength(0);
  });

  it("a change on a screen that also edited a shared component lists under both, saying so", () => {
    const s: SessionInfo = {
      id: "g",
      name: "Grouped",
      cur: 1,
      steps: [
        { n: 0, kind: "manual", summary: "Session start", at: AT },
        { n: 1, kind: "prompt", prompt: "Rounder buttons", route: "/pricing", files: ["src/pages/Pricing.tsx", "src/components/Button.tsx"], at: AT },
      ],
    };
    render(<HistoryPanel session={s} busy={false} note={null} onGoto={vi.fn()} onDrop={vi.fn()} />);
    expect(screen.getAllByTestId("history-group").map((h) => h.dataset.scope)).toEqual(["system", "screen"]);
    expect(screen.getAllByTestId("history-also-1").map((e) => e.textContent)).toEqual(["Also on 1 screen", "Also in the design system"]);
  });
});

describe("Changes: undo a change or a group", () => {
  const s: SessionInfo = {
    id: "u",
    name: "Undo",
    cur: 3,
    steps: [
      { n: 0, kind: "manual", summary: "Session start", at: AT },
      { n: 1, kind: "prompt", prompt: "Denser pricing", route: "/pricing", at: AT },
      { n: 2, kind: "tokens", summary: "Brand colour", at: AT },
      { n: 3, kind: "prompt", prompt: "Bolder pricing", route: "/pricing", at: AT },
    ],
  };
  const after = (cur: number, extra: SessionInfo["steps"] = []): SessionActionResult => ({ session: { ...s, cur, steps: [...s.steps, ...extra] }, files: ["src/x.tsx"] });

  it("Undo this change on an earlier change reverts it (later ones kept); the toast's Redo moves back before the revert", async () => {
    const onAct = vi.fn<NonNullable<HistoryPanelProps["onAct"]>>(async (action) =>
      action === "revert" ? after(4, [{ n: 4, kind: "revert", summary: "Undid change 2: Brand colour", at: AT }]) : after(3, [{ n: 4, kind: "revert", at: AT }]),
    );
    const { rerender } = render(<HistoryPanel session={s} busy={false} note={null} onGoto={vi.fn()} onDrop={vi.fn()} onAct={onAct} />);
    await act(async () => fireEvent.click(screen.getByTestId("history-undo-change-2")));
    expect(onAct).toHaveBeenCalledWith("revert", { steps: [2] });
    expect(screen.getByTestId("change-toast").textContent).toMatch(/^Undid change 2/);
    rerender(<HistoryPanel session={after(4, [{ n: 4, kind: "revert", at: AT }]).session} busy={false} note={null} onGoto={vi.fn()} onDrop={vi.fn()} onAct={onAct} />);
    await act(async () => fireEvent.click(screen.getByTestId("change-toast-action")));
    expect(onAct).toHaveBeenLastCalledWith("goto", { n: 3 });
    expect(screen.getByTestId("change-toast").textContent).toMatch(/^Brought back change 2/);
    expect(screen.getByTestId("change-toast-action").textContent).toBe("Undo");
  });

  it("the hover button undoes too; the current change is a plain History move", async () => {
    const onAct = vi.fn<NonNullable<HistoryPanelProps["onAct"]>>(async () => after(2));
    render(<HistoryPanel session={s} busy={false} note={null} onGoto={vi.fn()} onDrop={vi.fn()} onAct={onAct} />);
    await act(async () => fireEvent.click(screen.getByTestId("change-undo-1")));
    expect(onAct).toHaveBeenCalledWith("revert", { steps: [1] });
    await act(async () => fireEvent.click(screen.getByTestId("history-undo-change-3")));
    expect(onAct).toHaveBeenLastCalledWith("goto", { n: 2 });
  });

  it("Undo all changes on a screen asks first, then undoes that screen's changes in one go", async () => {
    const onAct = vi.fn<NonNullable<HistoryPanelProps["onAct"]>>(async () => after(4));
    render(<HistoryPanel session={s} busy={false} note={null} onGoto={vi.fn()} onDrop={vi.fn()} onAct={onAct} titles={new Map([["/pricing", "Pricing"]])} />);
    fireEvent.click(screen.getByRole("button", { name: "Undo all changes on Pricing" }));
    expect(onAct).not.toHaveBeenCalled();
    expect(screen.getByTestId("change-group-confirm").textContent).toMatch(/Undo 2 changes here\?/);
    await act(async () => fireEvent.click(screen.getByTestId("change-group-confirm-yes")));
    expect(onAct).toHaveBeenCalledWith("revert", { steps: [1, 3] });
    expect(screen.getByTestId("change-toast").textContent).toMatch(/^Undid 2 changes on Pricing/);
  });

  it("a refused undo (a later change built on it) says why and names the files", async () => {
    const onAct = vi.fn<NonNullable<HistoryPanelProps["onAct"]>>(async () => {
      throw new ApiError("Can't undo change 1: a later change also edited src/Pricing.tsx in the same place. Nothing was changed.", 409, "conflict", ["src/Pricing.tsx"]);
    });
    render(<HistoryPanel session={s} busy={false} note={null} onGoto={vi.fn()} onDrop={vi.fn()} onAct={onAct} />);
    await act(async () => fireEvent.click(screen.getByTestId("history-undo-change-1")));
    const toast = screen.getByTestId("change-toast");
    expect(toast.getAttribute("role")).toBe("alert");
    expect(toast.textContent).toMatch(/Couldn't undo change 1: Can't undo change 1.*\(src\/Pricing\.tsx\)/);
    expect(screen.queryByTestId("change-toast-action")).toBeNull();
  });

  it("undoOp: the newest run of changes is a History move, anything else a revert", () => {
    expect(undoOp(3, [3])).toEqual({ action: "goto", n: 2 });
    expect(undoOp(3, [2, 3])).toEqual({ action: "goto", n: 1 });
    expect(undoOp(3, [1, 3])).toEqual({ action: "revert", steps: [1, 3] });
    expect(undoOp(3, [2])).toEqual({ action: "revert", steps: [2] });
    expect(undoOp(2, [3, 0])).toBeNull();
  });
});
