/** Simple's hand-off sheet (#136): the same sheet Hand off opens, headed "Make it real", with no paths or diffs. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionHandoffRequest, SessionHandoffResponse, SessionInfo } from "../api.js";
import { SessionHandoffSheet } from "../SessionHandoff.js";
import { depthStore } from "./depth.js";
import { leavingCopy } from "./leaving.js";

afterEach(() => {
  cleanup();
  act(() => depthStore.set("pro"));
});

/** Words a Simple person should not have to know. */
const MACHINERY = /branch|pull request|\bPR\b|\.tsx|\bsrc\/|diff/i;

const session: SessionInfo = {
  id: "s1",
  name: "Billing polish",
  cur: 2,
  steps: [
    { n: 0, kind: "manual", summary: "Session start", at: "" },
    { n: 1, kind: "prompt", prompt: "Bolder header", src: "src/InvoiceTable.tsx:42:7", component: "InvoiceTable", files: ["src/InvoiceTable.tsx"], at: "" },
    { n: 2, kind: "prompt", prompt: "Relabel pay", files: ["src/Button.tsx"], at: "" },
  ],
};

const notes = [
  { id: "a", n: 1, src: "src/InvoiceTable.tsx:42:7", component: "InvoiceTable", text: "Keep the totals bold" },
  { id: "b", n: 2, src: "src/Gone.tsx:3:1", text: "Was here", detached: true },
];

const pr: SessionHandoffResponse = {
  kept: "inspa/billing-polish",
  handoff: { branch: "inspa/billing-polish", prUrl: "https://github.com/acme/shop/pull/7", screenshots: [] },
};

function open(onHandoff: (req: SessionHandoffRequest) => Promise<SessionHandoffResponse> = async () => pr) {
  render(
    <SessionHandoffSheet session={session} onHandoff={onHandoff} onClose={() => {}} onLoadDiff={async () => []} onLoadPrStatus={null} pinnedNotes={notes} />,
  );
  return screen.getByTestId("session-handoff");
}

describe("leavingCopy", () => {
  it("Simple speaks plainly: no branches, pull requests, files or diffs", () => {
    const c = leavingCopy("make-it-real");
    for (const text of [c.dialogLabel, c.title(1), c.title(3), c.note, c.submit, c.pending, c.doneTitle("pr"), c.doneTitle("pushed"), c.doneTitle("kept")]) {
      expect(text).not.toMatch(MACHINERY);
    }
    expect(c.title(1)).toBe("Make 1 change real");
    expect(c.title(3)).toBe("Make 3 changes real");
    expect(c.submit).toBe("Make it real");
  });

  it("a repo file's sheet says Send to dev (Terms retires Hand off, #565)", () => {
    const c = leavingCopy("hand-off");
    expect(c.dialogLabel).toBe("Send to dev");
    expect(c.title(1)).toBe("Send 1 change to dev");
    expect(c.title(2)).toBe("Send 2 changes to dev");
    expect(c.doneTitle("pushed")).toBe("Branch pushed");
    expect(c.doneTitle("pr")).toBe("Sent to dev");
    expect(c.sticker).toBe("Sent to dev");
    expect(c.submit).toBe("Send to dev");
    expect(c.pending).toBe("Sending…");
  });

  it("no sheet at any depth says Hand off any more", () => {
    for (const leaving of ["make-it-real", "hand-off"] as const) {
      const c = leavingCopy(leaving);
      const words = [
        c.dialogLabel,
        c.title(1),
        c.title(3),
        c.doneTitle("pr"),
        c.doneTitle("pushed"),
        c.doneTitle("kept"),
        c.sticker,
        c.note,
        c.submit,
        c.pending,
      ];
      for (const w of words) expect(w, `${leaving}: ${w}`).not.toMatch(/hand(ed|ing)?[ -]?off/i);
    }
  });
});

describe("the hand-off sheet by depth", () => {
  it("in Simple: a Make it real heading, plain names, no file list or diff", () => {
    act(() => depthStore.set("simple"));
    const sheet = open();
    expect(screen.getByRole("dialog", { name: "Make it real" })).toBe(sheet);
    expect(screen.getByTestId("handoff-title").textContent).toContain("Make 2 changes real");
    expect(screen.queryByTestId("handoff-files")).toBeNull();
    expect(screen.queryByTestId("handoff-view-diff")).toBeNull();
    expect(screen.getByTestId("handoff-step-1").textContent).toContain("Invoice table");
    expect(screen.getByTestId("handoff-note-1").textContent).toContain("Invoice table");
    expect(screen.getByTestId("handoff-note-2").textContent).toContain("(detached)");
    expect(screen.getByTestId("session-handoff-submit").textContent).toBe("Make it real");
    expect(sheet.textContent).not.toMatch(MACHINERY);
  });

  it("in Simple, sending it still sends the same request, and says it went for review", async () => {
    act(() => depthStore.set("simple"));
    const onHandoff = vi.fn(async (_req: SessionHandoffRequest) => pr);
    open(onHandoff);
    fireEvent.click(within(screen.getByTestId("handoff-step-2")).getByRole("checkbox"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("session-handoff-submit"));
    });
    expect(onHandoff).toHaveBeenCalledWith({ exclude: [2] });
    expect(screen.getByTestId("handoff-title").textContent).toContain("Sent for review");
  });

  it("in Pro: today's sheet, with files, diff and paths", () => {
    act(() => depthStore.set("pro"));
    open();
    expect(screen.getByRole("dialog", { name: "Send to dev" })).toBeTruthy();
    expect(screen.getByTestId("handoff-title").textContent).toContain("Send 2 changes to dev");
    expect(screen.getByTestId("handoff-files").textContent).toContain("src/Button.tsx");
    expect(screen.getByTestId("handoff-view-diff")).toBeTruthy();
    expect(screen.getByTestId("handoff-step-1").textContent).toContain("InvoiceTable · src/InvoiceTable.tsx:42");
    expect(screen.getByTestId("handoff-note-1").textContent).toContain("InvoiceTable · src/InvoiceTable.tsx:42");
    expect(screen.getByTestId("session-handoff-submit").textContent).toBe("Send to dev");
  });

  it("switching depth with the sheet open swaps the words at once", () => {
    act(() => depthStore.set("pro"));
    open();
    expect(screen.getByTestId("handoff-files")).toBeTruthy();
    act(() => depthStore.set("simple"));
    expect(screen.getByTestId("handoff-title").textContent).toContain("Make 2 changes real");
    expect(screen.queryByTestId("handoff-files")).toBeNull();
  });
});
