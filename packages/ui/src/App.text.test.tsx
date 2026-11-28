/** Inline text editing in the UI (#236): overlay double-click → server check → begin → commit as a session step. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type InspaApi, type TextInfo } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const SRC = "src/billing/InvoicesPage.tsx:30:7";

function fromApp(data: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data } }));
  });
}

function select() {
  fromApp({
    type: "inspa:select",
    src: SRC,
    source: { file: "src/billing/InvoicesPage.tsx", line: 30, column: 7 },
    component: "InvoicesPage",
    tag: "h1",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: `<InvoicesPage> src/billing/InvoicesPage.tsx:30`,
    text: "Invoices",
  });
}

async function setup(info: TextInfo, editText?: InspaApi["editText"]) {
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true, files: [] })),
    undo: vi.fn(async () => ({ files: [] })),
    readText: vi.fn(async () => info),
    editText:
      editText ??
      vi.fn(async () => ({
        file: "src/billing/InvoicesPage.tsx",
        src: SRC,
        files: ["src/billing/InvoicesPage.tsx"],
        diffs: [{ file: "src/billing/InvoicesPage.tsx", status: "modified", diff: "@@ -30 +30 @@\n-Invoices\n+Bills\n", added: 1, removed: 1 }],
        message: 'Text: "Invoices" → "Bills"',
        step: 1,
      })),
  } satisfies InspaApi;
  render(<App api={api} search="" />);
  const frame = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
  const posted: unknown[] = [];
  vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation((m: unknown) => void posted.push(m));
  await act(async () => {});
  select();
  return { api, posted };
}

describe("inline text editing (#236)", () => {
  it("static text: tells the overlay to begin, then commits through editText and shows the result", async () => {
    const { api, posted } = await setup({ editable: true, text: "Invoices", src: SRC });
    fromApp({ type: "inspa:text-request", src: SRC, text: "Invoices" });
    await act(async () => {});
    expect(api.readText).toHaveBeenCalledWith(SRC, undefined, "Invoices");
    expect(posted).toContainEqual({ type: "inspa:text-begin", version: PROTOCOL_VERSION, src: SRC });

    fromApp({ type: "inspa:text-commit", src: SRC, text: "Bills", before: "Invoices" });
    await act(async () => {});
    expect(api.editText).toHaveBeenCalledWith({ src: SRC, text: "Bills", expect: "Invoices" });
    expect(api.edit).not.toHaveBeenCalled(); // no agent
    expect(document.body.textContent).toContain('Text: "Invoices" → "Bills"');
    expect(screen.getByTestId("refining-chip").textContent).toContain('Text: "Invoices" → "Bills"');
  });

  it("text from code: no editing, says why, and 'Use the prompt' prefills it", async () => {
    const { posted } = await setup({
      editable: false,
      reason: "expression",
      expr: "invoice.number",
      message: "This text comes from code ({invoice.number}); use the prompt.",
    });
    fromApp({ type: "inspa:text-request", src: SRC, text: "INV-001" });
    await act(async () => {});
    expect(posted.some((m) => (m as { type: string }).type === "inspa:text-begin")).toBe(false);
    expect(screen.getByTestId("text-note").textContent).toContain("This text comes from code ({invoice.number}); use the prompt.");
    fireEvent.click(screen.getByTestId("text-note-prompt"));
    expect((screen.getByLabelText("Describe the change") as HTMLInputElement).value).toBe('Change the text "INV-001" to: ');
    expect(screen.queryByTestId("text-note")).toBeNull();
  });

  it("a failed commit reverts the overlay's text and shows the error", async () => {
    const { posted } = await setup({ editable: true, text: "Invoices", src: SRC }, vi.fn(async () => {
      throw new ApiError("The text in the source no longer matches the page; reload the app and try again.", 422, "stale");
    }));
    fromApp({ type: "inspa:text-commit", src: SRC, text: "Bills", before: "Invoices" });
    await act(async () => {});
    expect(posted).toContainEqual({ type: "inspa:text-revert", version: PROTOCOL_VERSION, src: SRC });
    expect(document.body.textContent).toContain("Couldn't change the text: The text in the source no longer matches the page");
  });

  it("#337: shows where traced text lives, and sends the literal back as `at`", async () => {
    const { api, posted } = await setup({
      editable: true, text: "Invoices", src: SRC, kind: "prop", at: "src/billing/InvoicesPage.tsx:28:15", file: "src/billing/InvoicesPage.tsx", line: 28, via: "<PageHeader title>",
    });
    fromApp({ type: "inspa:text-request", src: SRC, text: "Invoices", count: 1 });
    await act(async () => {});
    expect(posted).toContainEqual({ type: "inspa:text-begin", version: PROTOCOL_VERSION, src: SRC });
    expect(screen.getByTestId("text-source").textContent).toBe("Editing text in src/billing/InvoicesPage.tsx:28 (<PageHeader title>)");
    fromApp({ type: "inspa:text-commit", src: SRC, text: "Bills", before: "Invoices" });
    await act(async () => {});
    expect(api.editText).toHaveBeenCalledWith({ src: SRC, text: "Bills", expect: "Invoices", at: "src/billing/InvoicesPage.tsx:28:15" });
    expect(screen.queryByTestId("text-source")).toBeNull();
  });

  const MAP = { editable: true as const, text: "Overdue", src: SRC, kind: "constant" as const, at: "src/components/StatusPill.tsx:8:12", via: "STATUS_LABEL" };

  it("#337: shared text asks first; Everywhere (N) edits the literal", async () => {
    const { api } = await setup(MAP);
    fromApp({ type: "inspa:text-request", src: SRC, text: "Overdue", count: 3 });
    await act(async () => {});
    expect(screen.getByTestId("text-source").textContent).toContain("src/components/StatusPill.tsx:8 (STATUS_LABEL) · used by 3 elements");
    fromApp({ type: "inspa:text-commit", src: SRC, text: "Late", before: "Overdue" });
    await act(async () => {});
    expect(api.editText).not.toHaveBeenCalled();
    const choice = screen.getByTestId("text-choice");
    expect(choice.textContent).toContain('"Overdue" is shared');
    fireEvent.click(screen.getByRole("button", { name: "Everywhere (3)" }));
    await act(async () => {});
    expect(api.editText).toHaveBeenCalledWith({ src: SRC, text: "Late", expect: "Overdue", at: MAP.at });
    expect(api.edit).not.toHaveBeenCalled();
  });

  it("#337: This one only reverts the overlay and asks the agent with a precise prompt", async () => {
    const { api, posted } = await setup(MAP);
    fromApp({ type: "inspa:text-request", src: SRC, text: "Overdue", count: 3 });
    await act(async () => {});
    fromApp({ type: "inspa:text-commit", src: SRC, text: "Late", before: "Overdue" });
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "This one only" }));
    await act(async () => {});
    expect(posted).toContainEqual({ type: "inspa:text-revert", version: PROTOCOL_VERSION, src: SRC });
    expect(api.editText).not.toHaveBeenCalled();
    expect(api.edit).toHaveBeenCalledTimes(1);
    expect(JSON.stringify((api.edit.mock.calls[0] as unknown[])[0])).toContain(
      'Change the text \\"Overdue\\" to \\"Late\\" on this element only. The text comes from src/components/StatusPill.tsx:8, which 3 elements on the page show. Leave the other elements\' text as it is.',
    );
  });

  it("#337: no literal found → editing still starts, labelled as an agent edit, and the commit goes to the agent", async () => {
    const { api, posted } = await setup({
      editable: false, reason: "untraced", agent: true, expr: "t(\"delete\")", message: "Inspa can't find a literal for this text (it comes from {t(\"delete\")}); the agent will make the change.",
    });
    fromApp({ type: "inspa:text-request", src: SRC, text: "Delete", count: 1 });
    await act(async () => {});
    expect(posted).toContainEqual({ type: "inspa:text-begin", version: PROTOCOL_VERSION, src: SRC });
    expect(screen.getByTestId("text-source").textContent).toContain("Agent edit: Inspa can't find a literal");
    fromApp({ type: "inspa:text-commit", src: SRC, text: "Erase", before: "Delete" });
    await act(async () => {});
    expect(api.editText).not.toHaveBeenCalled();
    expect(JSON.stringify((api.edit.mock.calls[0] as unknown[])[0])).toContain('Change the text \\"Delete\\" to \\"Erase\\" on this element.');
  });
});

describe("stress test pauses inline text editing (#428)", () => {
  it("Long text on: a double-click doesn't begin editing and says why; off again: it does", async () => {
    const { api, posted } = await setup({ editable: true, text: "Invoices", src: SRC });
    fireEvent.click(screen.getByTestId("stress-toggle"));
    fireEvent.click(screen.getByTestId("stress-long-text"));
    expect(posted).toContainEqual({ type: "inspa:stress", version: PROTOCOL_VERSION, modes: ["long-text"] });
    expect(screen.getByTestId("stress-toggle").textContent).toBe("Stress (1)");
    fromApp({ type: "inspa:text-request", src: SRC, text: "[Ïñvóíçéš ····]" });
    await act(async () => {});
    expect(api.readText).not.toHaveBeenCalled();
    expect(posted).not.toContainEqual(expect.objectContaining({ type: "inspa:text-begin" }));
    expect(document.body.textContent).toContain("inline text editing and Apply are paused");
    // Closing the panel turns every stress off.
    fireEvent.click(screen.getByTestId("stress-toggle"));
    expect(posted).toContainEqual({ type: "inspa:stress", version: PROTOCOL_VERSION, modes: [] });
    fromApp({ type: "inspa:text-request", src: SRC, text: "Invoices" });
    await act(async () => {});
    expect(posted).toContainEqual({ type: "inspa:text-begin", version: PROTOCOL_VERSION, src: SRC });
  });
});
