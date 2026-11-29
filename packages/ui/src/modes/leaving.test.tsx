/** Simple's hand-off sheet (#136): the same sheet Hand off opens, headed "Send to dev" (#722), with no paths or diffs. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionHandoffRequest, SessionHandoffResponse, SessionInfo } from "../api.js";
import { SessionHandoffSheet } from "../SessionHandoff.js";
import { depthStore } from "./depth.js";
import { FILE_DEPTHS, showsGit, type FileDepth } from "./fileDepth.js";
import { LEAVING_OUTCOMES, leavingCopy } from "./leaving.js";
import { MADE_REAL_COPY } from "./MadeReal.js";
import { MAKE_IT_REAL_TITLE } from "./MakeItReal.js";
import { gitWordsIn, shellDepth } from "./shell.js";

/** Every string a person can read at `depth`: the sheet's words, and the draft's own way-out strings. */
function stringsAt(depth: FileDepth): string[] {
  const c = leavingCopy(depth);
  const out = [c.dialogLabel, c.sticker, c.note, c.submit, c.pending];
  for (const n of [0, 1, 3]) out.push(c.title(n));
  for (const o of LEAVING_OUTCOMES) out.push(c.doneTitle(o));
  const shell = shellDepth(depth);
  out.push(shell.leaving.label, shell.placeholder);
  if (depth === "draft") {
    out.push(MAKE_IT_REAL_TITLE);
    for (const o of LEAVING_OUTCOMES) out.push(MADE_REAL_COPY[o].body, MADE_REAL_COPY[o].link ?? "");
  }
  return out.filter((s) => s !== "");
}

describe("the git-word guard over the way out (Decisions › No git words, #722)", () => {
  for (const depth of FILE_DEPTHS) {
    it(`${depth}: ${showsGit(depth) ? "git words allowed" : "no git words in any string"}`, () => {
      const strings = stringsAt(depth);
      expect(strings.length).toBeGreaterThan(10);
      if (!showsGit(depth)) {
        for (const s of strings) expect(gitWordsIn(s), `${depth}: ${s}`).toEqual([]);
      } else {
        // With "I ship code" the sheet names the pull request and the branch: that's the point of the setting.
        expect(strings.some((s) => gitWordsIn(s).length > 0)).toBe(true);
      }
    });
  }
});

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
    expect(c.dialogLabel).toBe("Send to dev");
    expect(c.title(1)).toBe("Send 1 change to dev");
    expect(c.title(3)).toBe("Send 3 changes to dev");
    expect(c.submit).toBe("Send to dev");
  });

  it('"Make it real" names no sheet and no send button (Decisions › Words: it means only linking a draft to a repo)', () => {
    for (const depth of FILE_DEPTHS) {
      for (const s of stringsAt(depth)) {
        // The draft's people-island button (SH-17, `shellDepth("draft").leaving`) is the link action, so it may say it.
        if (depth === "draft" && s === shellDepth("draft").leaving.label) continue;
        expect(s, `${depth}: ${s}`).not.toMatch(/make (it|\d+ changes?) real/i);
      }
    }
  });

  it("a repo file's sheet says Send to dev (Terms retires Hand off, #565)", () => {
    const c = leavingCopy("repo");
    expect(c.dialogLabel).toBe("Send to dev");
    expect(c.title(1)).toBe("Send 1 change to dev");
    expect(c.title(2)).toBe("Send 2 changes to dev");
    expect(c.doneTitle("pushed")).toBe("One click left");
    expect(c.doneTitle("pr")).toBe("Sent to dev");
    expect(c.sticker).toBe("Sent to dev");
    expect(c.submit).toBe("Send to dev");
    expect(c.pending).toBe("Sending…");
    expect(c.note).not.toContain("One branch and a draft PR");
  });

  it('"I ship code" on a repo file: Open pull request, and Branch pushed once pushed', () => {
    const c = leavingCopy("repo+code");
    expect(c.dialogLabel).toBe("Open pull request");
    expect(c.submit).toBe("Open pull request");
    expect(c.title(2)).toBe("Open a pull request with 2 changes");
    expect(c.doneTitle("pushed")).toBe("Branch pushed");
    expect(c.doneTitle("pr")).toBe("Pull request opened");
  });

  it("the classic leaving flag still maps: make-it-real is a draft's words, hand-off a repo file's", () => {
    expect(leavingCopy("make-it-real")).toBe(leavingCopy("draft"));
    expect(leavingCopy("hand-off")).toBe(leavingCopy("repo"));
  });

  it("no sheet at any depth says Hand off any more", () => {
    for (const leaving of FILE_DEPTHS) {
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
  it("in Simple: a Send to dev heading, plain names, no file list or diff", () => {
    act(() => depthStore.set("simple"));
    const sheet = open();
    expect(screen.getByRole("dialog", { name: "Send to dev" })).toBe(sheet);
    expect(screen.getByTestId("handoff-title").textContent).toContain("Send 2 changes to dev");
    expect(screen.queryByTestId("handoff-files")).toBeNull();
    expect(screen.queryByTestId("handoff-view-diff")).toBeNull();
    expect(screen.getByTestId("handoff-step-1").textContent).toContain("Invoice table");
    expect(screen.getByTestId("handoff-note-1").textContent).toContain("Invoice table");
    expect(screen.getByTestId("handoff-note-2").textContent).toContain("(detached)");
    expect(screen.getByTestId("session-handoff-submit").textContent).toBe("Send to dev");
    expect(sheet.textContent).not.toMatch(MACHINERY);
    expect(sheet.textContent).not.toMatch(/make it real/i);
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
    expect(screen.getByTestId("handoff-title").textContent).toContain("Send 2 changes to dev");
    expect(screen.queryByTestId("handoff-files")).toBeNull();
  });
});
