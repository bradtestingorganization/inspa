/** Design check in the Hand off sheet (#452). */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, createApi, type SessionCheck, type SessionHandoffResponse, type SessionInfo } from "./api.js";
import { checkSummary } from "./HandoffCheck.js";
import { SessionHandoffSheet } from "./SessionHandoff.js";

afterEach(cleanup);

const session: SessionInfo = {
  id: "s1",
  name: "Billing polish",
  cur: 2,
  steps: [
    { n: 0, kind: "manual", summary: "Session start", at: "" },
    { n: 1, kind: "prompt", prompt: "Raw hex", files: ["src/InvoiceTable.tsx"], at: "" },
    { n: 2, kind: "prompt", prompt: "Spacing", files: ["src/tokens.css"], at: "" },
  ],
};

const dirty: SessionCheck = {
  findings: [
    { file: "src/InvoiceTable.tsx", line: 44, kind: "color", value: "#fde68a", suggestion: "--color-surface", src: "src/InvoiceTable.tsx:42" },
    { file: "src/tokens.css", line: 3, kind: "spacing", value: "13px" },
  ],
};

const manual: SessionHandoffResponse = {
  kept: "inspa/billing-polish",
  handoff: { branch: "inspa/billing-polish", prUrl: null, screenshots: [], manualSteps: "1. git push", manualReason: "gh isn't installed." },
};

async function sheet(onLoadCheck: (exclude: number[]) => Promise<SessionCheck>, onHandoff = vi.fn(async () => manual)) {
  const onClose = vi.fn();
  const onSelectFinding = vi.fn();
  await act(async () => {
    render(
      <SessionHandoffSheet
        session={session}
        onHandoff={onHandoff}
        onClose={onClose}
        onLoadCheck={onLoadCheck}
        onSelectFinding={onSelectFinding}
      />,
    );
  });
  return { onClose, onSelectFinding, onHandoff };
}

describe("Hand off sheet design check (#452)", () => {
  it("shows the count and each finding with file:line, value and suggested token", async () => {
    const load = vi.fn(async () => dirty);
    await sheet(load);
    expect(load).toHaveBeenCalledWith([]);
    const check = screen.getByTestId("handoff-check");
    expect(screen.getByTestId("handoff-check-summary").textContent).toBe("2 off-system values (1 colour, 1 spacing)");
    expect(screen.getByTestId("handoff-finding-0").textContent).toBe("src/InvoiceTable.tsx:44 colour #fde68a → use --color-surface");
    expect(screen.getByTestId("handoff-finding-1").textContent).toBe("src/tokens.css:3 spacing 13px (no matching token)");
    expect(check.textContent).toContain("go into the PR");
    // A CSS finding has no element to select.
    expect(within(screen.getByTestId("handoff-finding-1")).queryByRole("button")).toBeNull();
  });

  it("a clean session says so", async () => {
    await sheet(async () => ({ findings: [] }));
    expect(screen.getByTestId("handoff-check-summary").textContent).toBe("No off-system values");
  });

  it("clicking a finding closes the sheet and selects its element", async () => {
    const { onClose, onSelectFinding } = await sheet(async () => dirty);
    fireEvent.click(within(screen.getByTestId("handoff-finding-0")).getByRole("button"));
    expect(onClose).toHaveBeenCalled();
    expect(onSelectFinding).toHaveBeenCalledWith("src/InvoiceTable.tsx:42");
  });

  it("unticking a step re-runs the check for the remaining steps; stale answers are dropped", async () => {
    let resolveFirst: (c: SessionCheck) => void = () => undefined;
    const load = vi.fn((exclude: number[]) =>
      exclude.length ? Promise.resolve<SessionCheck>({ findings: [] }) : new Promise<SessionCheck>((r) => (resolveFirst = r)),
    );
    await sheet(load);
    expect(screen.getByTestId("handoff-check").dataset.state).toBe("loading");
    await act(async () => {
      fireEvent.click(within(screen.getByTestId("handoff-step-1")).getByRole("checkbox"));
    });
    expect(load).toHaveBeenLastCalledWith([1]);
    expect(screen.getByTestId("handoff-check-summary").textContent).toBe("No off-system values");
    await act(async () => resolveFirst(dirty)); // the earlier, stale answer
    expect(screen.getByTestId("handoff-check-summary").textContent).toBe("No off-system values");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("never blocks the handoff, and says when the check couldn't run", async () => {
    const { onHandoff } = await sheet(async () => {
      throw new ApiError("clash", 409, "conflict");
    });
    expect(screen.getByTestId("handoff-check-error").textContent).toContain("clash");
    await act(async () => {
      fireEvent.click(screen.getByTestId("session-handoff-submit"));
    });
    expect(onHandoff).toHaveBeenCalled();
    cleanup();
    await sheet(async () => dirty);
    expect((screen.getByTestId("session-handoff-submit") as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows contrast failures with ratio and nearest passing token, like the PR body (#466)", async () => {
    const withContrast: SessionCheck = {
      findings: [],
      contrast: [
        {
          file: "src/Card.tsx",
          line: 4,
          foreground: "#aaaaaa",
          background: "#ffffff",
          ratio: 2.32,
          required: 4.5,
          large: false,
          suggestion: { property: "color", token: "--color-text", ratio: 17.4 },
          src: "src/Card.tsx:2",
        },
        { file: "src/a.css", line: 2, foreground: "var(--faint)", background: "#fff", ratio: 1.9, required: 3, large: true },
      ],
    };
    const { onSelectFinding } = await sheet(async () => withContrast);
    expect(screen.getByTestId("handoff-check-summary").textContent).toBe("No off-system values, 2 contrast failures");
    expect(screen.getByTestId("handoff-contrast-0").textContent).toBe(
      "src/Card.tsx:4 contrast #aaaaaa on #ffffff is 2.32:1, needs 4.5:1 → use --color-text for color (17.4:1)",
    );
    expect(screen.getByTestId("handoff-contrast-1").textContent).toBe(
      "src/a.css:2 contrast var(--faint) on #fff is 1.9:1, needs 3:1 (large text) (no passing token)",
    );
    expect(screen.getByTestId("handoff-check").textContent).toContain("go into the PR");
    expect(within(screen.getByTestId("handoff-contrast-1")).queryByRole("button")).toBeNull();
    fireEvent.click(within(screen.getByTestId("handoff-contrast-0")).getByRole("button"));
    expect(onSelectFinding).toHaveBeenCalledWith("src/Card.tsx:2");
  });

  it("checkSummary", () => {
    expect(checkSummary([])).toBe("No off-system values");
    expect(checkSummary([{ file: "a", line: 1, kind: "color", value: "#000" }])).toBe("1 off-system value (1 colour)");
    // #752: font sizes and radii are counted by name.
    const f = (kind: string, value: string) => ({ file: "a", line: 1, kind, value });
    expect(checkSummary([f("font-size", "15px"), f("radius", "6px"), f("radius", "3px"), f("spacing", "7px"), f("shadow", "x")])).toBe(
      "5 off-system values (1 spacing, 1 font size, 2 radii, 1 other)",
    );
    expect(checkSummary([], [{ file: "a", line: 1, foreground: "#999", background: "#fff", ratio: 2.85, required: 4.5, large: false }])).toBe(
      "No off-system values, 1 contrast failure",
    );
  });
});

describe("api.sessionCheck", () => {
  it("GETs the check for the unticked steps and keeps well-formed findings", async () => {
    const fetchImpl = vi.fn(
      async (_url: string) =>
        new Response(JSON.stringify({ check: { findings: [{ file: "a.tsx", line: 2, kind: "color", value: "#111", src: "a.tsx:1", extra: 1 }, { bad: true }] } })),
    );
    const check = await createApi("", fetchImpl as unknown as typeof fetch).sessionCheck!([1, 3]);
    expect(fetchImpl.mock.calls[0]![0]).toBe("/api/session/check?exclude=1,3");
    expect(check).toEqual({ findings: [{ file: "a.tsx", line: 2, kind: "color", value: "#111", src: "a.tsx:1" }] });
  });

  it("keeps well-formed contrast findings (#466)", async () => {
    const good = { file: "a.css", line: 2, foreground: "#999", background: "#fff", ratio: 2.85, required: 4.5, large: false, suggestion: { property: "color", token: "--t", ratio: 9 } };
    const fetchImpl = async () =>
      new Response(JSON.stringify({ check: { findings: [], contrast: [good, { file: "b.css" }, { ...good, suggestion: { property: "x" } }] } }));
    const check = await createApi("", fetchImpl as unknown as typeof fetch).sessionCheck!([]);
    const { suggestion: _drop, ...noSuggestion } = good;
    expect(check).toEqual({ findings: [], contrast: [good, noSuggestion] });
  });

  it("passes the check's own error through, and turns a 409 into an ApiError", async () => {
    const ok = async () => new Response(JSON.stringify({ check: { error: "no merge base" } }));
    expect(await createApi("", ok as unknown as typeof fetch).sessionCheck!([])).toEqual({ error: "no merge base" });
    const conflict = async () => new Response(JSON.stringify({ ok: false, reason: "conflict", error: "clash", files: ["a.tsx"] }), { status: 409 });
    const err = await createApi("", conflict as unknown as typeof fetch).sessionCheck!([1]).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 409, reason: "conflict", files: ["a.tsx"], message: "clash" });
  });
});
