/** Drag to reorder in the UI (#340): a drop moves the JSX through `moveElement`, no agent, one step. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type InspaApi } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const DEF = "src/components/Button.tsx:10:10";
const EXPORT = "src/billing/InvoicesPage.tsx:32:13";
const NEW = "src/billing/InvoicesPage.tsx:33:13";

function fromApp(data: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data } }));
  });
}

const drop = (extra: Record<string, unknown> = {}) =>
  fromApp({
    type: "inspa:reorder-preview",
    src: DEF,
    usage: EXPORT,
    component: "Button",
    tag: "button",
    afterSrc: NEW,
    siblingComponent: "Button",
    via: "drag",
    ...extra,
  });

async function setup(moveElement: InspaApi["moveElement"]) {
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true, files: [] })),
    undo: vi.fn(async () => ({ files: [] })),
    moveElement: vi.fn(moveElement!),
  } satisfies InspaApi;
  render(<App api={api} search="" />);
  const frame = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
  await act(async () => {});
  const sent: Array<{ type: string }> = [];
  vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation((m: unknown) => void sent.push(m as { type: string }));
  return { api, sent };
}

describe("drag to reorder (#340)", () => {
  it("a drop moves the JSX with no agent, then drops the order preview", async () => {
    const { api, sent } = await setup(async () => ({
      file: "src/billing/InvoicesPage.tsx",
      src: NEW,
      files: ["src/billing/InvoicesPage.tsx"],
      message: "Move <Button> after <Button>",
      step: 1,
    }));
    drop();
    await act(async () => {});
    expect(api.moveElement).toHaveBeenCalledWith({ src: EXPORT, target: NEW, where: "after" });
    expect(api.edit).not.toHaveBeenCalled();
    expect(screen.getAllByRole("status").some((s) => s.textContent?.includes("Move <Button> after <Button>"))).toBe(true);
    expect(sent.some((m) => m.type === "inspa:clear-order")).toBe(true);
    expect(screen.queryByTestId("pending-changes")).toBeNull();
  });

  it("a move the agent must do stays pending for Apply", async () => {
    const { api } = await setup(async () => {
      throw new ApiError("The target is in src/B.tsx; moving it across files needs your agent.", 422, "cross-file");
    });
    drop();
    await act(async () => {});
    expect(api.moveElement).toHaveBeenCalled();
    expect((await screen.findByTestId("pending-changes")).textContent).toContain("after <Button>");
    expect(screen.getByTestId("move-note").textContent).toContain("Press Apply changes");
  });

  it("a list item doesn't move: the note offers to reorder the data with a prompt", async () => {
    const { api } = await setup(async () => {
      throw new Error("must not be called");
    });
    drop({ list: true, afterSrc: EXPORT });
    await act(async () => {});
    expect(api.moveElement).not.toHaveBeenCalled();
    expect(screen.getByTestId("move-note").textContent).toContain("comes from a list (.map)");
    fireEvent.click(screen.getByTestId("move-note-prompt"));
    expect((screen.getByLabelText("Describe the change") as HTMLInputElement).value).toContain("Reorder the list's data");
  });

  it("⌘/Ctrl+Alt+↓ in the UI asks the overlay to move the selection", async () => {
    const { sent } = await setup(async () => {
      throw new Error("unused");
    });
    fromApp({
      type: "inspa:select",
      src: DEF,
      source: { file: "src/components/Button.tsx", line: 10, column: 10 },
      component: "Button",
      usage: EXPORT,
      tag: "button",
      props: {},
      rect: { x: 0, y: 0, width: 10, height: 10 },
      label: "<Button> src/components/Button.tsx:10",
      text: "Export",
    });
    await act(async () => {});
    fireEvent.keyDown(window, { key: "ArrowDown", altKey: true, ctrlKey: true });
    expect(sent).toContainEqual({ type: "inspa:move-selection", version: PROTOCOL_VERSION, dir: 1 });
  });
});
