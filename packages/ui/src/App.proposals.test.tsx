/** Component proposals (Ink's Scratch rule): Make component proposes by default; "Write components straight to the repo" keeps the old path. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InspaApi, ProposalInfo } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";

afterEach(cleanup);
beforeEach(() => localStorage.clear());

const APP = "http://localhost:5173";
const SRC = "src/billing/InvoiceTable.tsx:31:13";
const PROPOSAL: ProposalInfo = {
  name: "StatusCell",
  file: "src/billing/InvoiceTable.tsx",
  from: SRC,
  tag: "td",
  target: "src/components/StatusCell.tsx",
  proposalFile: ".inspa/proposals/StatusCell.tsx",
  route: "/__inspa/proposal/StatusCell",
  props: ["inv"],
  variants: ["Default"],
  rootSrc: ".inspa/proposals/StatusCell.tsx:12:5",
};

function fromApp(data: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data } }));
  });
}
function select() {
  fromApp({
    type: "inspa:select",
    src: SRC,
    source: { file: "src/billing/InvoiceTable.tsx", line: 31, column: 13 },
    component: "InvoiceTable",
    tag: "td",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<InvoiceTable> src/billing/InvoiceTable.tsx:31",
    text: "Paid",
  });
}

async function setup() {
  let list: ProposalInfo[] = [];
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true, files: [] })),
    undo: vi.fn(async () => ({ files: [] })),
    createComponent: vi.fn(async () => ({ file: "src/billing/InvoiceTable.tsx", componentFile: "src/components/StatusCell.tsx", src: SRC, files: ["src/billing/InvoiceTable.tsx", "src/components/StatusCell.tsx"], message: "Create component <StatusCell> from <td>", step: 1 })),
    listProposals: vi.fn(async () => list),
    createProposal: vi.fn(async () => {
      list = [PROPOSAL];
      return { proposal: PROPOSAL, files: [PROPOSAL.proposalFile], message: "Proposed <StatusCell> (scratch, not in the repo)", step: 1 };
    }),
  } satisfies InspaApi;
  const onProposal = vi.fn();
  render(<App api={api} search="" onProposal={onProposal} />);
  const frame = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
  await act(async () => {});
  const spy = vi.spyOn(frame.contentWindow!, "postMessage");
  fromApp({ type: "inspa:ready", url: `${APP}/` });
  await act(async () => {});
  const markers = () =>
    spy.mock.calls.map((c) => c[0] as { type: string; proposals?: unknown }).filter((m) => m.type === "inspa:proposed-markers").map((m) => m.proposals);
  return { api, onProposal, markers };
}

describe("Make component → proposal", () => {
  it("proposes by default: no src write, the canvas gets the proposal, and the origin is outlined", async () => {
    const { api, onProposal, markers } = await setup();
    expect(markers().at(-1)).toEqual([]);
    select();
    fireEvent.click(await screen.findByRole("button", { name: "Create component…" }));
    const dialog = await screen.findByTestId("create-component");
    expect(dialog.textContent).toContain("Propose a component from <td>");
    expect((screen.getByTestId("create-component-straight") as HTMLInputElement).checked).toBe(false);
    fireEvent.change(screen.getByLabelText("Component name"), { target: { value: "StatusCell" } });
    fireEvent.submit(dialog);
    await act(async () => {});
    expect(api.createProposal).toHaveBeenCalledWith(expect.objectContaining({ src: SRC, name: "StatusCell" }));
    expect(api.createComponent).not.toHaveBeenCalled();
    expect(onProposal).toHaveBeenCalledWith(PROPOSAL);
    expect((await screen.findAllByText(/Proposed <StatusCell> in Scratch\. Nothing in your repo changed/)).length).toBeGreaterThan(0);
    await act(async () => {});
    expect(markers().at(-1)).toEqual([{ src: SRC, name: "StatusCell" }]);
  });

  it("'Write components straight to the repo' writes it now, and is remembered", async () => {
    const { api } = await setup();
    select();
    fireEvent.click(await screen.findByRole("button", { name: "Create component…" }));
    fireEvent.click(screen.getByTestId("create-component-straight"));
    const dialog = screen.getByTestId("create-component");
    expect(dialog.textContent).toContain("Create component from <td>");
    fireEvent.change(screen.getByLabelText("Component name"), { target: { value: "StatusCell" } });
    fireEvent.submit(dialog);
    await act(async () => {});
    expect(api.createComponent).toHaveBeenCalledWith(expect.objectContaining({ src: SRC, name: "StatusCell" }));
    expect(api.createProposal).not.toHaveBeenCalled();
    expect(localStorage.getItem("inspa.components.writeStraight")).toBe("1");
  });
});
