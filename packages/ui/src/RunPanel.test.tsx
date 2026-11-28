// The right panel's Run tab (#147): Plan, Leash, Agent and When it lands, by data; Simple hides file paths; the tab
// rules (Run opens on an omnibar prompt, goes back to Design on land unless the designer moved).
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { depthStore } from "./modes/index.js";
import { lockName, RunPanel, runTabOnLand, runTabOnSend, stepCount, type RunLeash } from "./RunPanel.js";
import { RIGHT_TABS, rightTabs } from "./shell/RightPanel.js";

afterEach(() => {
  cleanup();
  act(() => depthStore.set("pro"));
});

const leash: RunLeash = { scope: "component", target: "InvoiceTable", locks: ["src/billing/InvoiceTotals.tsx:12"], rules: 3, askFirst: false };
const plan = { steps: ["Read InvoiceTable.tsx", "Tighten the row padding", "Check the totals row"], done: 1 };

describe("RunPanel (#147)", () => {
  it("shows the plan's steps as done / now / next, with step N of M", () => {
    render(<RunPanel run={{ state: "running", plan }} leash={leash} agent="Claude" />);
    expect(screen.getByTestId("run-step-count").textContent).toBe("Step 2 of 3");
    const steps = screen.getAllByTestId("run-step");
    expect(steps.map((s) => s.dataset.status)).toEqual(["done", "now", "next"]);
    expect(steps[1]!.getAttribute("aria-current")).toBe("step");
    expect(steps[0]!.textContent).toContain("✓");
    expect(screen.queryByTestId("run-progress")).toBeNull();
  });

  it("a run without a plan shows its progress line instead", () => {
    render(<RunPanel run={{ state: "running", progress: "Reading InvoiceTable.tsx" }} leash={leash} agent="Claude" />);
    expect(screen.getByTestId("run-progress").textContent).toBe("Reading InvoiceTable.tsx");
    expect(screen.queryByTestId("run-step")).toBeNull();
  });

  it("a landed plan has every step done", () => {
    render(<RunPanel run={{ state: "landed", plan: { ...plan, done: 3 } }} leash={leash} agent="Claude" />);
    expect(screen.getByTestId("run-step-count").textContent).toBe("All 3 steps done");
    expect(screen.getAllByTestId("run-step").every((s) => s.dataset.status === "done")).toBe(true);
  });

  it("shows the leash read-only: scope chip, locked names, rules, ask first", () => {
    render(<RunPanel run={{ state: "running", plan }} leash={{ ...leash, askFirst: true }} agent="Claude" />);
    const l = screen.getByTestId("run-leash");
    expect(screen.getByTestId("run-scope").textContent).toContain("Its component");
    expect(screen.getByTestId("run-scope-target").textContent).toBe("InvoiceTable");
    expect(screen.getByTestId("run-locks").textContent).toBe("InvoiceTotals src/billing/InvoiceTotals.tsx:12");
    expect(screen.getByTestId("run-rules").textContent).toBe("3 house rules in .inspa/rules.md");
    expect(screen.getByTestId("run-ask-first").textContent).toMatch(/^On/);
    expect(within(l).queryAllByRole("button")).toHaveLength(0);
    expect(within(l).queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("no locks, no rules, no controls", () => {
    const { rerender } = render(<RunPanel run={{ state: "running" }} leash={{ ...leash, locks: [], rules: 0, target: null }} agent="Claude" />);
    expect(screen.getByTestId("run-locks").textContent).toBe("Nothing");
    expect(screen.getByTestId("run-rules").textContent).toBe("No house rules");
    expect(screen.queryByTestId("run-scope-target")).toBeNull();
    rerender(<RunPanel run={{ state: "running" }} leash={null} agent="Claude" />);
    expect(screen.queryByTestId("run-leash")).toBeNull();
  });

  it("shows the agent and what happens when it lands", () => {
    render(<RunPanel run={{ state: "running" }} leash={leash} agent="Fake agent" />);
    expect(screen.getByTestId("run-agent-name").textContent).toBe("Fake agent");
    expect(screen.getByTestId("run-agent").textContent).toContain("Runs on your own Claude account. inspa has no model of its own.");
    expect(screen.getByTestId("run-lands").textContent).toContain("one step you can undo, compare or drop");
  });

  it("Simple shows Plan and Agent, and the leash's names without file paths", () => {
    act(() => depthStore.set("simple"));
    render(<RunPanel run={{ state: "running", plan }} leash={leash} agent="Claude" />);
    expect(screen.getByTestId("run-plan")).toBeTruthy();
    expect(screen.getByTestId("run-agent")).toBeTruthy();
    expect(screen.getByTestId("run-locks").textContent).toBe("InvoiceTotals");
    expect(screen.getByTestId("run-rules").textContent).toBe("3 house rules");
  });
});

describe("Run tab rules (#147)", () => {
  it("a prompt opens Run; landing goes back to Design unless the designer picked a tab", () => {
    expect(runTabOnSend()).toBe("run");
    expect(runTabOnLand("run")).toBe("inspector");
    expect(runTabOnLand("history")).toBe("history");
    expect(runTabOnLand("review")).toBe("review");
  });

  it("Run sits between Design and Changes, only while there is a run", () => {
    expect(rightTabs(false)).toBe(RIGHT_TABS);
    expect(rightTabs(true).map((t) => t.label)).toEqual(["Design", "Run", "Changes", "Review"]);
  });
});

describe("helpers", () => {
  it("lockName is the file's plain name", () => {
    expect(lockName("src/billing/InvoiceTable.tsx:42")).toBe("InvoiceTable");
    expect(lockName("App.tsx:3:1")).toBe("App");
  });
  it("stepCount", () => {
    expect(stepCount({ steps: ["a", "b"], done: 0 })).toBe("Step 1 of 2");
  });
});
