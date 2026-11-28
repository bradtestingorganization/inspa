/** The agent's activity (Ink v8): the session's runs as a transcript, and a prompt line that sends. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Activity } from "./Activity.js";
import type { ThreadEntry } from "./threadModel.js";

const done: ThreadEntry = {
  id: "t1",
  prompt: "make the header bold",
  selection: { src: "src/billing/InvoiceTable.tsx:14:5", component: "InvoiceTable" },
  status: "done",
  progress: ["Reading InvoiceTable.tsx", "Editing InvoiceTable.tsx"],
  headline: "Made the header bold",
  files: ["src/billing/InvoiceTable.tsx"],
  diffs: [{ file: "src/billing/InvoiceTable.tsx", status: "modified", diff: "", added: 1, removed: 1 }],
};
const failed: ThreadEntry = { ...done, id: "t2", status: "error", error: "src/x.tsx:3 is locked from the agent", progress: [], files: [] };

afterEach(cleanup);

describe("Activity", () => {
  it("shows each run: prompt and element, steps, result with +/− per file, or the error", () => {
    render(<Activity entries={[done, failed]} agent="claude" onClose={() => {}} onSend={() => {}} blocked={null} />);
    const [a, b] = screen.getAllByTestId("activity-entry");
    expect(a!.textContent).toContain("> make the header bold");
    expect(a!.textContent).toContain("<InvoiceTable> src/billing/InvoiceTable.tsx:14");
    expect(a!.textContent).toContain("Editing InvoiceTable.tsx");
    expect(a!.textContent).toContain("✓ Made the header bold");
    expect(a!.textContent).toContain("+1 −1");
    expect(b!.textContent).toContain("✗ src/x.tsx:3 is locked from the agent");
  });

  it("sends what is typed, and not while blocked", () => {
    const onSend = vi.fn();
    const { rerender } = render(<Activity entries={[]} agent="claude" onClose={() => {}} onSend={onSend} blocked={null} />);
    fireEvent.change(screen.getByLabelText("Ask the agent"), { target: { value: "tighter rows" } });
    fireEvent.submit(screen.getByLabelText("Ask the agent").closest("form")!);
    expect(onSend).toHaveBeenCalledWith("tighter rows");
    rerender(<Activity entries={[]} agent="claude" onClose={() => {}} onSend={onSend} blocked="Select an element in your app first" />);
    fireEvent.change(screen.getByLabelText("Ask the agent"), { target: { value: "again" } });
    fireEvent.submit(screen.getByLabelText("Ask the agent").closest("form")!);
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});
