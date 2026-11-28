import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const APP = "http://localhost:5173";
const SRC = "src/billing/InvoicesPage.tsx:33:13";

function selectMsg(): SelectMessage {
  return {
    type: "inspa:select",
    version: PROTOCOL_VERSION,
    src: SRC,
    source: { file: "src/billing/InvoicesPage.tsx", line: 33, column: 13 },
    component: "InvoicesPage",
    tag: "button",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<InvoicesPage> src/billing/InvoicesPage.tsx:33",
    text: "New invoice",
  };
}

async function setup() {
  const api = { getConfig: vi.fn(async () => ({ appUrl: APP })), edit: vi.fn(async (_req: EditRequest) => ({ ok: true, files: ["src/billing/InvoicesPage.tsx"] })) };
  render(<App api={api as InspaApi} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: selectMsg(), origin: APP }));
  });
  return { api, input: screen.getByLabelText("Describe the change") as HTMLInputElement, dock: screen.getByTestId("dock") };
}

describe("The editor dock's composer offers the Ask options when you click into it", () => {
  it("opens the tray on focus, sends from it as the composer does, and folds it back", async () => {
    const { api, input, dock } = await setup();
    const tray = within(dock).getByTestId("dock-ask");
    expect(tray.hidden).toBe(true);

    fireEvent.focusIn(input);
    await waitFor(() => expect(tray.hidden).toBe(false));
    // What it acts on: the session, the screen, then the selected element.
    expect(within(tray).getByTestId("dock-ask-chips").textContent).toContain("<InvoicesPage>");
    expect(within(tray).getByTestId("dock-ask-agent").getAttribute("aria-disabled")).toBe("true");

    fireEvent.change(input, { target: { value: "make the padding bigger" } });
    const ask = within(tray).getByTestId("dock-ask-agent");
    expect(ask.textContent).toContain('"make the padding bigger"');
    expect(ask.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(ask);
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.prompt).toContain("make the padding bigger");
    expect(req.selection.src).toBe(SRC);
    // Sending folds the dock back.
    await waitFor(() => expect(tray.hidden).toBe(true));
  });
});
