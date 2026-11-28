/** The Undo button for the last agent edit (#107). */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type EditResult, type InspaApi, type UndoResult } from "./api.js";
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

async function setup(opts: { edit?: () => Promise<EditResult>; undo?: () => Promise<UndoResult> } = {}) {
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(opts.edit ?? (async () => ({ ok: true, message: "Made it denser", files: [FILE] }))),
    undo: vi.fn(opts.undo ?? (async () => ({ files: [FILE] }))),
  } satisfies InspaApi;
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  return api;
}

async function runEdit(prompt = "denser") {
  select();
  fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: prompt } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /apply/i }));
  });
}

/** The top bar's Undo (#209): always there, enabled only when the last edit can be undone. */
const undoButton = () => {
  const b = screen.getByRole("button", { name: /undo/i }) as HTMLButtonElement;
  return b.disabled ? null : b;
};

describe("Undo button", () => {
  it("is disabled until an edit changes files, then undoes it and hides again", async () => {
    const api = await setup();
    expect(undoButton()).toBeNull();
    await runEdit();
    expect(screen.getByRole("status").textContent).toBe("Made it denser");
    await act(async () => {
      fireEvent.click(undoButton()!);
    });
    expect(api.undo).toHaveBeenCalledTimes(1);
    expect(undoButton()).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(`Undid the last edit — restored ${FILE}.`);
  });

  it("is not shown after an edit that changed nothing, or when the server has no undo", async () => {
    await setup({ edit: async () => ({ ok: true, files: [] }) });
    await runEdit();
    expect(undoButton()).toBeNull();
    cleanup();

    const api: InspaApi = {
      getConfig: async () => ({ appUrl: APP }),
      edit: async () => ({ ok: true, files: [FILE] }),
    };
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    await runEdit();
    expect(undoButton()).toBeNull();
  });

  it("hides while the next edit runs", async () => {
    let finish!: (r: EditResult) => void;
    let calls = 0;
    await setup({
      edit: () => (++calls === 1 ? Promise.resolve({ ok: true, files: [FILE] }) : new Promise((r) => (finish = r))),
    });
    await runEdit();
    expect(undoButton()).not.toBeNull();
    await runEdit("again");
    expect(undoButton()).toBeNull();
    await act(async () => finish({ ok: true, files: [FILE] }));
    expect(undoButton()).not.toBeNull();
  });

  it("explains a conflict and hides the button", async () => {
    await setup({
      undo: async () => {
        throw new ApiError(`Can't undo: ${FILE} changed after the agent's edit.`, 409, "conflict", [FILE]);
      },
    });
    await runEdit();
    await act(async () => {
      fireEvent.click(undoButton()!);
    });
    expect(screen.getByTestId("undo-note").textContent).toContain(`Couldn't undo: Can't undo: ${FILE} changed`);
    expect(undoButton()).toBeNull();
  });

  it("keeps the button after a network failure so the designer can retry", async () => {
    await setup({
      undo: async () => {
        throw new Error("Failed to fetch");
      },
    });
    await runEdit();
    await act(async () => {
      fireEvent.click(undoButton()!);
    });
    expect(screen.getByTestId("undo-note").textContent).toContain("Couldn't undo: Failed to fetch");
    expect(undoButton()).not.toBeNull();
  });
});
