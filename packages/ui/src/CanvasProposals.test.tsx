/**
 * Component proposals on the canvas (Ink's Scratch rule): the sheet in Scratch, its Design panel (name, props,
 * variants, Add variant, Promote with matches, Discard), the layout kept in step with the files, and the handoff's
 * "Not included" line. The live render inside a sheet is the plugin's (vite-plugin test/proposal.test.ts).
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProposalInfo, SessionInfo } from "./api.js";
import { syncProposalSheets, withProposalSheet } from "./app/useCanvasProposals.js";
import { Canvas } from "./Canvas.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import { type ProposalActions, proposalPrompt, VARIANT_CHIPS } from "./CanvasProposals.js";
import { depthStore } from "./modes/index.js";
import { scratchLeftOut } from "./scratchModel.js";
import { SessionHandoffSheet } from "./SessionHandoff.js";
import { ViewScope } from "./stores/viewStore.js";

afterEach(cleanup);

const P: ProposalInfo = {
  name: "StatusCell",
  file: "src/billing/InvoiceTable.tsx",
  from: "src/billing/InvoiceTable.tsx:31:13",
  tag: "td",
  target: "src/components/StatusCell.tsx",
  proposalFile: "inspa/drafts/status-cell/StatusCell.tsx",
  route: "/__inspa/proposal/StatusCell",
  props: ["inv"],
  variants: ["Default", "Paid"],
  rootSrc: "inspa/drafts/status-cell/StatusCell.tsx:12:5",
};

const BASE: WorkspaceDoc = { schemaVersion: 2, screens: [{ id: "s1", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 }] };

function actions(over: Partial<ProposalActions> = {}): ProposalActions {
  return {
    rename: vi.fn(async () => undefined),
    discard: vi.fn(async () => undefined),
    matches: vi.fn(async () => [{ src: "src/billing/Overdue.tsx:7:7", file: "src/billing/Overdue.tsx", line: 7, column: 7, preview: "<td>" }]),
    promote: vi.fn(async () => undefined),
    prompt: vi.fn(async () => undefined),
    ...over,
  };
}

function Harness({ acts, proposals = [P] }: { acts: ProposalActions; proposals?: ProposalInfo[] }) {
  const [doc, setDoc] = useState(() => withProposalSheet(BASE, "StatusCell"));
  return (
    <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.5 } }}>
      <Canvas appUrl="http://localhost:5173/" doc={doc} onChange={setDoc} routes={[]} onOpen={() => undefined} proposals={proposals} proposalActions={acts} />
    </ViewScope>
  );
}

describe("proposal sheets in Scratch", () => {
  it("withProposalSheet puts one sheet per proposal in the Scratch section; sync adds missing ones and drops gone ones", () => {
    const doc = withProposalSheet(BASE, "StatusCell");
    expect(doc.scratch).toEqual([expect.objectContaining({ kind: "proposal", name: "StatusCell" })]);
    expect(doc.sections?.find((s) => s.kind === "scratch")?.scratch).toEqual([doc.scratch![0]!.id]);
    // The sheet sits right of the screens, never on one.
    expect(doc.scratch![0]!.x).toBeGreaterThan(1280);
    expect(withProposalSheet(doc, "StatusCell")).toBe(doc);
    const synced = syncProposalSheets(doc, [{ name: "PillCell" }]);
    expect(synced.scratch?.map((i) => i.name)).toEqual(["PillCell"]);
    expect(syncProposalSheets(synced, [{ name: "PillCell" }])).toBe(synced);
  });

  it("draws the sheet with the Proposal badge and its live variants; a click opens its Design panel", async () => {
    const acts = actions();
    render(<Harness acts={acts} />);
    const sheet = screen.getByTestId("proposal-sheet");
    expect(sheet.className).toContain("ip-proposal");
    expect(within(sheet).getByText("Proposal").className).toContain("ip-badge--scratch");
    expect(sheet.textContent).toContain("2 variants · not in repo");
    expect((within(sheet).getByTitle("Proposal StatusCell") as HTMLIFrameElement).src).toBe("http://localhost:5173/__inspa/proposal/StatusCell");

    fireEvent.pointerDown(sheet.querySelector(".ip-proposal-body")!);
    fireEvent.pointerUp(sheet.querySelector(".ip-proposal-body")!);
    const panel = await screen.findByTestId("proposal-panel");
    expect((within(panel).getByLabelText("Proposal name") as HTMLInputElement).value).toBe("StatusCell");
    expect(within(panel).getByTestId("proposal-props").textContent).toBe("inv");
    expect(within(panel).getByTestId("proposal-variants").textContent).toBe("DefaultPaid");
    expect(panel.textContent).toContain("Make it real writes src/components/StatusCell.tsx");

    // Add variant: a chip prompts the proposal.
    await act(async () => {
      fireEvent.click(within(panel).getByRole("button", { name: VARIANT_CHIPS[1]!.label }));
    });
    expect(acts.prompt).toHaveBeenCalledWith("StatusCell", VARIANT_CHIPS[1]!.prompt);
    fireEvent.change(within(panel).getByLabelText("Prompt the proposal"), { target: { value: "Add a Danger tone" } });
    await act(async () => {
      fireEvent.click(within(panel).getByRole("button", { name: "Ask" }));
    });
    expect(acts.prompt).toHaveBeenLastCalledWith("StatusCell", "Add a Danger tone");

    // Rename on blur.
    const name = within(panel).getByLabelText("Proposal name");
    fireEvent.change(name, { target: { value: "PillCell" } });
    await act(async () => {
      fireEvent.blur(name);
    });
    expect(acts.rename).toHaveBeenCalledWith("StatusCell", "PillCell");
  });

  it("Promote lists the other spots with the same markup to confirm, then promotes with the ticked ones", async () => {
    const acts = actions();
    render(<Harness acts={acts} />);
    fireEvent.pointerDown(screen.getByTestId("proposal-sheet").querySelector(".ip-proposal-body")!);
    const panel = await screen.findByTestId("proposal-panel");
    await act(async () => {
      fireEvent.click(within(panel).getByTestId("proposal-promote"));
    });
    const matches = within(panel).getByTestId("proposal-matches");
    expect(matches.textContent).toContain("Overdue.tsx:7");
    fireEvent.click(within(matches).getByRole("checkbox"));
    expect(within(panel).getByTestId("proposal-promote-confirm").textContent).toBe("Make it real and swap 2 spots");
    await act(async () => {
      fireEvent.click(within(panel).getByTestId("proposal-promote-confirm"));
    });
    expect(acts.promote).toHaveBeenCalledWith("StatusCell", ["src/billing/Overdue.tsx:7:7"]);
    // The panel closes with the promote.
    expect(screen.queryByTestId("proposal-panel")).toBeNull();
  });

  it("says Make it real, never the retired Promote or Scratch (master doc › Terms)", async () => {
    render(<Harness acts={actions()} />);
    fireEvent.pointerDown(screen.getByTestId("proposal-sheet").querySelector(".ip-proposal-body")!);
    const panel = await screen.findByTestId("proposal-panel");
    expect(within(panel).getByTestId("proposal-promote").textContent).toBe("Make it real…");
    expect(panel.textContent).toContain("Nothing in your repo changes until Make it real.");
    await act(async () => {
      fireEvent.click(within(panel).getByTestId("proposal-promote"));
    });
    expect(within(panel).getByTestId("proposal-matches").querySelector(".ip-cp-title")?.textContent).toBe("Make it real");
    expect(within(panel).getByTestId("proposal-promote-confirm").textContent).toBe("Make it real");
    expect(panel.textContent).not.toMatch(/Promot|Scratch/);
  });

  it("Discard removes the proposal; a refusal shows in the panel", async () => {
    const acts = actions({ promote: vi.fn(async () => Promise.reject(new Error("The <td> StatusCell came from has changed"))) });
    render(<Harness acts={acts} />);
    fireEvent.pointerDown(screen.getByTestId("proposal-sheet").querySelector(".ip-proposal-body")!);
    const panel = await screen.findByTestId("proposal-panel");
    await act(async () => {
      fireEvent.click(within(panel).getByTestId("proposal-promote"));
    });
    await act(async () => {
      fireEvent.click(within(panel).getByTestId("proposal-promote-confirm"));
    });
    expect(within(panel).getByTestId("proposal-error").textContent).toContain("has changed");
    fireEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
    await act(async () => {
      fireEvent.click(within(panel).getByTestId("proposal-discard"));
    });
    expect(acts.discard).toHaveBeenCalledWith("StatusCell");
  });

  it("a sheet whose proposal is gone isn't drawn", () => {
    render(<Harness acts={actions()} proposals={[]} />);
    expect(screen.queryByTestId("proposal-sheet")).toBeNull();
  });

  it("the agent's prompt keeps the edit to the proposal file and its variants export", () => {
    const text = proposalPrompt(P, "Add a Hover variant.");
    expect(text).toContain("Change only inspa/drafts/status-cell/StatusCell.tsx");
    expect(text).toContain("proposalVariants");
    expect(text).toContain("Add a Hover variant.");
  });
});

describe("handoff: scratch left out", () => {
  it("words what Scratch holds that the handoff leaves out", () => {
    expect(scratchLeftOut([])).toBeNull();
    expect(scratchLeftOut([{ kind: "proposal" }, { kind: "note" }, { kind: "note" }, { kind: "draft" }])).toBe(
      "Not included: 1 proposal and 2 notes from your drafts",
    );
    expect(scratchLeftOut([{ kind: "proposal" }, { kind: "proposal" }])).toBe("Not included: 2 proposals from your drafts");
  });

  it("the handoff sheet shows it", () => {
    const session: SessionInfo = {
      id: "s1",
      name: "Billing",
      cur: 1,
      steps: [
        { n: 0, kind: "manual", summary: "Session start", at: "" },
        { n: 1, kind: "prompt", prompt: "Bolder", files: ["src/A.tsx"], at: "" },
      ],
    };
    render(
      <SessionHandoffSheet
        session={session}
        onHandoff={vi.fn()}
        onClose={vi.fn()}
        onLoadPrStatus={null}
        leftOut="Not included: 1 proposal and 2 notes from your drafts"
      />,
    );
    expect(screen.getByTestId("handoff-left-out").textContent).toContain("Not included: 1 proposal and 2 notes from your drafts");
  });
});

describe("the draft import warning on a proposal (#392)", () => {
  afterEach(() => act(() => depthStore.set("pro")));
  const SENTENCE = "This draft uses something the app doesn't have.";
  const LINE = "inspa/drafts/status-cell/StatusCell.tsx:1 left-pad (draft-imports-outside: a draft imports only what the app could)";
  const crossing = { ...P, draftImports: { findings: [], lines: [LINE], sentence: SENTENCE } } as ProposalInfo;
  const openPanel = async (proposals: ProposalInfo[]) => {
    render(<Harness acts={actions()} proposals={proposals} />);
    fireEvent.pointerDown(screen.getByTestId("proposal-sheet").querySelector(".ip-proposal-body")!);
    fireEvent.pointerUp(screen.getByTestId("proposal-sheet").querySelector(".ip-proposal-body")!);
    return screen.findByTestId("proposal-panel");
  };

  it("a clean proposal's panel has no warning", async () => {
    const panel = await openPanel([P]);
    expect(within(panel).queryByTestId("proposal-draft-imports")).toBeNull();
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it("with file paths shown: the sentence and each file:line specifier", async () => {
    act(() => depthStore.set("pro"));
    const note = within(await openPanel([crossing])).getByTestId("proposal-draft-imports");
    expect(note.getAttribute("role")).toBe("alert");
    expect(note.className).toContain("ip-guard-warn");
    expect(note.textContent).toContain(SENTENCE);
    expect(within(note).getByText(LINE).tagName).toBe("CODE");
  });

  it("without file paths: the plain sentence only, no path", async () => {
    act(() => depthStore.set("simple"));
    const note = within(await openPanel([crossing])).getByTestId("proposal-draft-imports");
    expect(note.textContent).toBe(SENTENCE);
    expect(note.querySelector("ul")).toBeNull();
    expect(note.textContent).not.toMatch(/\/|\.tsx|left-pad/);
  });
});
