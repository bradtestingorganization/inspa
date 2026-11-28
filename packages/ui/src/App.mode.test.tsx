// Switching the canvas mode clears the selection (#523).
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import { openPanel, type PanelName } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const SAVE = "src/billing/InvoicesPage.tsx:33:13";
const CANCEL = "src/billing/InvoicesPage.tsx:34:13";
const BUTTON = "src/ui/Button.tsx:5:3";

function info(usage: string, text: string, nodeId: string) {
  return {
    src: BUTTON,
    source: { file: "src/ui/Button.tsx", line: 5, column: 3 },
    component: "Button",
    usage,
    tag: "button",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: "<Button> src/ui/Button.tsx:5",
    text,
    nodeId,
  };
}
const single = (): SelectMessage => ({ type: "inspa:select", version: PROTOCOL_VERSION, ...info(SAVE, "Save", "n1") });
const multi = (): SelectMessage => ({
  type: "inspa:select",
  version: PROTOCOL_VERSION,
  ...info(CANCEL, "Cancel", "n2"),
  multi: [info(SAVE, "Save", "n1"), info(CANCEL, "Cancel", "n2")],
});

const COMPUTED = { width: "120px", height: "32px", padding: "8px", margin: "0px", display: "inline-block", color: "rgb(255, 255, 255)" };

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

function mockApi(): InspaApi & { edit: ReturnType<typeof vi.fn> } {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({
      files: ["src/tokens.css"],
      tokens: [
        { name: "--space-2", value: "8px", file: "src/tokens.css" },
        { name: "--space-3", value: "12px", file: "src/tokens.css" },
      ],
    })),
    edit: vi.fn(async () => ({ ok: true, files: ["src/billing/InvoicesPage.tsx"] })),
  };
}

async function setup(api = mockApi()) {
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
  const spy = vi.spyOn(frame.contentWindow!, "postMessage");
  const sent = () => spy.mock.calls.map((c) => c[0] as { type: string; [k: string]: unknown });
  return { api, spy, sent };
}

// Ink v8: Select and Interact are tools in the dock; Design (the handles) is a toggle in the Design tab.
const modeButton = (name: string) =>
  name === "Design" ? (tab("Inspector"), screen.getByRole("button", { name: /^Design\s*Handles/ })) : screen.getByTestId(name === "Select" ? "tool-select" : "tool-interact");
const tab = (name: PanelName) => openPanel(name);
const chip = () => {
  tab("Prompt");
  return screen.getByTestId("selection-chip").textContent ?? "";
};
const inspector = () => screen.getByRole("complementary", { name: "Inspector" });

function expectCleared(sent: () => Array<{ type: string }>, before: number) {
  expect(chip()).toContain("Click an element");
  expect(screen.queryByTestId("selection-list")).toBeNull();
  tab("Inspector");
  // Nothing selected (#146): the Design tab's empty state.
  expect(within(inspector()).getByText("Nothing selected")).toBeTruthy();
  expect(sent().slice(before).some((m) => m.type === "inspa:clear")).toBe(true);
}

describe("canvas mode switch clears the selection (#523)", () => {
  it("Select → Design → Interact → Select: each switch drops the selection and tells the frame", async () => {
    const { sent } = await setup();
    for (const next of ["Design", "Interact", "Select"]) {
      post(single());
      expect(chip()).toContain("<Button>");
      const before = sent().length;
      fireEvent.click(modeButton(next));
      // The handles toggle lives with the selection, which the switch clears; the dock's tools stay.
      if (next !== "Design") expect(modeButton(next).getAttribute("aria-pressed")).toBe("true");
      expect(sent().slice(before).some((m) => m.type === "inspa:mode")).toBe(true);
      expectCleared(sent, before);
    }
  });

  it("clears a multi-selection too", async () => {
    const { sent } = await setup();
    post(multi());
    expect(chip()).toContain("2 elements");
    const before = sent().length;
    fireEvent.click(modeButton("Interact"));
    expectCleared(sent, before);
  });

  it("the V shortcut clears it as well", async () => {
    const { sent } = await setup();
    post(single());
    const before = sent().length;
    fireEvent.keyDown(document.body, { key: "v" });
    await act(async () => {});
    expect(modeButton("Interact").getAttribute("aria-pressed")).toBe("true");
    expectCleared(sent, before);
  });

  it("choosing the mode that is already on does nothing", async () => {
    const { sent } = await setup();
    post(single());
    const before = sent().length;
    fireEvent.click(modeButton("Select"));
    expect(chip()).toContain("<Button>");
    expect(sent().slice(before).some((m) => m.type === "inspa:clear" || m.type === "inspa:mode")).toBe(false);
  });

  it("a pending keyboard nudge is discarded, not applied", async () => {
    const { api, sent } = await setup();
    tab("Inspector");
    post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: CANCEL, style: COMPUTED });
    post(single());
    post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: SAVE, style: COMPUTED });
    await within(inspector()).findByRole("button", { name: "Larger padding" });
    fireEvent.keyDown(document.body, { key: "ArrowDown" });
    await act(async () => {});
    expect(within(inspector()).getByTestId("inspector-pending").textContent).not.toBe("No changes");
    const before = sent().length;
    fireEvent.click(modeButton("Interact"));
    await act(async () => {});
    expect(sent().slice(before).some((m) => m.type === "inspa:discard-preview")).toBe(true);
    expectCleared(sent, before);
    expect(api.edit).not.toHaveBeenCalled();
  });
});
