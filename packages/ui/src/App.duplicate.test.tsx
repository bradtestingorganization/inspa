/** Duplicate / delete in the UI (#381): ⌘D and Delete edit the JSX through `structureEdit`, no agent, one step. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type InspaApi, type StructureRequest, type StructureResponse } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const BUTTON = "src/components/Button.tsx:10:10";
const EXPORT = "src/billing/InvoicesPage.tsx:32:13";
const NEW = "src/billing/InvoicesPage.tsx:33:13";

function info(usage: string, text: string, nodeId: string) {
  return {
    src: BUTTON,
    source: { file: "src/components/Button.tsx", line: 10, column: 10 },
    component: "Button",
    usage,
    tag: "button",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<Button> src/components/Button.tsx:10",
    text,
    nodeId,
  };
}

function fromApp(data: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data } }));
  });
}

const selectExport = () => fromApp({ type: "inspa:select", ...info(EXPORT, "Export", "n1") } as unknown as Record<string, unknown>);
const selectBoth = () => {
  const a = info(EXPORT, "Export", "n1");
  const b = info(NEW, "New invoice", "n2");
  fromApp({ type: "inspa:select", ...b, multi: [a, b] } as unknown as SelectMessage & Record<string, unknown>);
};

async function setup(structureEdit: (req: StructureRequest) => Promise<StructureResponse>) {
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true, files: [] })),
    undo: vi.fn(async () => ({ files: [] })),
    structureEdit: vi.fn(structureEdit),
  } satisfies InspaApi;
  render(<App api={api} search="" />);
  const frame = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
  await act(async () => {});
  const sent: Array<{ type: string; src?: string }> = [];
  vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation((m: unknown) => void sent.push(m as { type: string }));
  return { api, sent };
}

const ok = (op: "duplicate" | "delete", message: string, srcs: string[] = []): StructureResponse => ({
  op,
  file: "src/billing/InvoicesPage.tsx",
  src: srcs[0] ?? EXPORT,
  srcs,
  files: ["src/billing/InvoicesPage.tsx"],
  message,
  step: 1,
});

describe("duplicate and delete (#381)", () => {
  it("⌘D duplicates the selected instance's call site, no agent, and selects the copy", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { api, sent } = await setup(async () => ok("duplicate", "Duplicated <Button> (InvoicesPage.tsx:32)", [NEW]));
      selectExport();
      fireEvent.keyDown(window, { key: "d", ctrlKey: true });
      await act(async () => {});
      expect(api.structureEdit).toHaveBeenCalledWith({ op: "duplicate", srcs: [EXPORT] });
      expect(api.edit).not.toHaveBeenCalled();
      expect(screen.getAllByRole("status").some((s) => s.textContent?.includes("Duplicated <Button> (InvoicesPage.tsx:32)"))).toBe(true);
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
      expect(sent.some((m) => m.type === "inspa:select-src" && m.src === NEW)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Delete removes every element of a multi-selection in one request", async () => {
    const { api } = await setup(async () => ok("delete", "Deleted <Button> (InvoicesPage.tsx:32), <Button> (InvoicesPage.tsx:33)"));
    selectBoth();
    fireEvent.keyDown(window, { key: "Delete" });
    await act(async () => {});
    expect(api.structureEdit).toHaveBeenCalledWith({ op: "delete", srcs: [EXPORT, NEW] });
    expect(screen.getAllByRole("status").some((s) => s.textContent?.includes("Deleted <Button> (InvoicesPage.tsx:32), <Button>"))).toBe(true);
  });

  it("does nothing with no selection, or while typing in a field", async () => {
    const { api } = await setup(async () => ok("delete", "x"));
    fireEvent.keyDown(window, { key: "Backspace" });
    selectExport();
    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "Backspace" });
    input.remove();
    await act(async () => {});
    expect(api.structureEdit).not.toHaveBeenCalled();
  });

  it("a refusal shows a short note and is not an error", async () => {
    const { api } = await setup(async () => {
      throw new ApiError("<li> is rendered from a list (`.map`), so it can't be deleted on its own: change the data instead.", 422, "list");
    });
    selectExport();
    fireEvent.keyDown(window, { key: "Backspace" });
    await act(async () => {});
    expect(api.structureEdit).toHaveBeenCalled();
    expect(screen.getByTestId("structure-note").textContent).toContain("rendered from a list");
  });

  it("the palette lists Duplicate and Delete element for a selection", async () => {
    await setup(async () => ok("duplicate", "x", [NEW]));
    selectExport();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = within(await screen.findByRole("dialog")).getByRole("combobox");
    fireEvent.change(input, { target: { value: "delete element" } });
    expect(screen.getAllByRole("option").some((o) => o.textContent?.includes("Delete element"))).toBe(true);
    fireEvent.change(input, { target: { value: "duplicate" } });
    expect(screen.getAllByRole("option").some((o) => o.textContent?.includes("Duplicate"))).toBe(true);
  });
});
