/** The "Refining: <last prompt>" chip for chain editing (#207). */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, EditResult, InspaApi, UndoResult } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const FILE = "src/billing/InvoiceTable.tsx";

function select() {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: APP,
        data: {
          type: "inspa:select",
          version: PROTOCOL_VERSION,
          src: `${FILE}:42:7`,
          source: { file: FILE, line: 42, column: 7 },
          component: "InvoiceTable",
          tag: "td",
          props: {},
          rect: { x: 0, y: 0, width: 10, height: 10 },
          label: `<InvoiceTable> ${FILE}:42`,
          text: "Northwind",
        },
      }),
    );
  });
}

async function setup(edit: (req: EditRequest) => Promise<EditResult> = async () => ({ ok: true, message: "ok", files: [FILE] })) {
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(edit),
    undo: vi.fn(async (): Promise<UndoResult> => ({ files: [FILE] })),
  } satisfies InspaApi;
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  select();
  return api;
}

async function prompt(text: string) {
  fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /apply/i }));
  });
}

const chip = () => screen.queryByTestId("refining-chip");

describe("Refining chip", () => {
  it("appears after an edit, follows the latest prompt, and clears to start fresh", async () => {
    const api = await setup();
    expect(chip()).toBeNull();
    await prompt("bigger");
    expect(api.edit.mock.calls[0]![0]).toMatchObject({ prompt: "bigger", fresh: true });
    expect(chip()?.textContent).toContain("Refining: bigger");
    expect(screen.getByRole("status").textContent).toBe("ok"); // the selection stayed (#128)

    await prompt("a bit less");
    expect(api.edit.mock.calls[1]![0].fresh).toBeUndefined(); // builds on the history
    expect(chip()?.textContent).toContain("Refining: a bit less");
    expect(chip()?.textContent).toContain("(+1 earlier)");

    fireEvent.click(screen.getByRole("button", { name: "Start fresh" }));
    expect(chip()).toBeNull();
    await prompt("new idea");
    expect(api.edit.mock.calls[2]![0]).toMatchObject({ prompt: "new idea", fresh: true });
    expect(chip()?.textContent).toContain("Refining: new idea");
  });

  it("does not appear after an edit that changed nothing, and steps back on undo", async () => {
    let files = [FILE];
    await setup(async () => ({ ok: true, files }));
    await prompt("one");
    await prompt("two");
    expect(chip()?.textContent).toContain("Refining: two");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^undo$/i }));
    });
    expect(chip()?.textContent).toContain("Refining: one");
    files = [];
    await prompt("nothing");
    expect(chip()?.textContent).toContain("Refining: one");
  });
});
