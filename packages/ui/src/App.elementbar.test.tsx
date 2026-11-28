// The element bar (in-place editing) in the App: selecting an element in the frame shows the bar next to it, with
// the options for its kind, and its options are the Design tab's: a size click is a direct edit at once.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditRequest, InspaApi, TailwindEditRequest } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION, type SelectMessage } from "./protocol.js";
import { registerTokenFallbacks } from "./tokens.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
  registerTokenFallbacks([]);
});

const APP = "http://localhost:5173";
const SRC = "src/Card.tsx:6:7";

const TOKENS = [
  { name: "--space-1", value: "4px", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
  { name: "--font-size-md", value: "14px", file: "src/tokens.css" },
  { name: "--font-size-lg", value: "18px", file: "src/tokens.css" },
];

const COMPUTED = {
  padding: "0px",
  display: "block",
  "font-size": "14px",
  "font-weight": "400",
  "text-align": "start",
  color: "rgb(14, 15, 18)",
  "background-color": "rgba(0, 0, 0, 0)",
  "border-radius": "0px",
};

function selectMsg(over: Partial<SelectMessage> = {}): SelectMessage {
  return {
    type: "inspa:select",
    version: PROTOCOL_VERSION,
    src: SRC,
    source: { file: "src/Card.tsx", line: 6, column: 7 },
    component: "Card",
    tag: "h2",
    props: {},
    rect: { x: 24, y: 120, width: 240, height: 28 },
    label: "<h2> src/Card.tsx:6",
    text: "Invoices",
    ...over,
  };
}

function post(data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin: APP }));
  });
}

type Mocked = InspaApi & { edit: ReturnType<typeof vi.fn>; tailwindEdit: ReturnType<typeof vi.fn> };

function mockApi(over: Partial<Record<string, unknown>> = {}): Mocked {
  return {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    getTokens: vi.fn(async () => ({ files: [], tokens: TOKENS })),
    tailwindEdit: vi.fn(async (_req: TailwindEditRequest) => ({ files: ["src/Card.tsx"], message: "<h2> text-sm → text-lg (Tailwind classes)", offSystem: [] })),
    edit: vi.fn(async () => ({ ok: true, files: ["src/Card.css"], message: "Done" })),
    ...over,
  } as unknown as Mocked;
}

async function setup(api: Mocked, over: Partial<SelectMessage> = {}) {
  render(<App api={api} search="" />);
  await screen.findByTitle("Your app");
  await act(async () => {});
  post({ type: "inspa:computed-style", version: PROTOCOL_VERSION, src: over.src ?? SRC, style: COMPUTED });
  post(selectMsg(over));
}

const bar = () => screen.queryByTestId("element-bar");

describe("The element bar (in-place editing)", () => {
  it("selecting a text element shows the bar over the frame with the text options", async () => {
    await setup(mockApi());
    const b = await screen.findByTestId("element-bar");
    expect(screen.getByTestId("frame-box").contains(b)).toBe(true);
    expect(b.getAttribute("data-kind")).toBe("text");
    expect(b.querySelector(".ip-ebar-chip")!.textContent).toBe("h2");
    for (const id of ["ebar-select-parent", "ebar-font-size", "ebar-weight", "ebar-color", "ebar-align-left", "ebar-more"]) expect(screen.getByTestId(id), id).toBeTruthy();
    expect(screen.queryByTestId("ebar-ask")).toBeNull();
    // Above the element and the overlay's selection chip over it: 120 − 28 − 8 − 32.
    expect(b.style.top).toBe("52px");
  });

  it("a size click is a direct edit at once (Tailwind classes, no agent), like the Design tab's chips", async () => {
    const api = mockApi({ getTailwind: vi.fn(async () => ({ version: 4 as const, file: "src/index.css" })) });
    await setup(api);
    await screen.findByTestId("element-bar");
    await waitFor(() => expect((screen.getByTestId("ebar-font-size-more") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("ebar-font-size-more"));
    await waitFor(() => expect(api.tailwindEdit).toHaveBeenCalledTimes(1));
    expect(api.tailwindEdit.mock.calls[0]![0]).toEqual({
      items: [{ src: SRC, changes: [{ prop: "font-size", value: "var(--font-size-lg)", token: "--font-size-lg" }] }],
    });
    await waitFor(() => expect(screen.getByRole("status").getAttribute("data-state")).toBe("done"));
    expect(screen.getByRole("status").textContent).toContain("text-sm → text-lg");
    expect(api.edit).not.toHaveBeenCalled();
    // Nothing is left pending: it applied.
    expect(screen.queryByRole("button", { name: "Apply styles" })).toBeNull();
  });

  it("without Tailwind the click is the Design tab's structured edit of that one property", async () => {
    const api = mockApi();
    await setup(api);
    await screen.findByTestId("element-bar");
    fireEvent.click(screen.getByTestId("ebar-align-center"));
    await waitFor(() => expect(api.edit).toHaveBeenCalledTimes(1));
    const req = api.edit.mock.calls[0]![0] as EditRequest;
    expect(req.prompt).toContain("text-align: center");
    expect(req.selection.src).toBe(SRC);
  });

  it("is hidden while an edit runs, in Interact mode and on a multi-selection; Esc hides it", async () => {
    let finish: (v: unknown) => void = () => undefined;
    const api = mockApi({ edit: vi.fn(() => new Promise((r) => (finish = r))) });
    await setup(api);
    await screen.findByTestId("element-bar");
    fireEvent.click(screen.getByTestId("ebar-align-center"));
    await waitFor(() => expect(bar()).toBeNull()); // the edit runs
    await act(async () => finish({ ok: true, files: ["src/Card.css"], message: "Done" }));
    await waitFor(() => expect(bar()).not.toBeNull());

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(bar()).toBeNull());
    post(selectMsg({ src: "src/Card.tsx:9:3", text: "Due" }));
    await waitFor(() => expect(bar()).not.toBeNull());

    post(
      selectMsg({
        multi: [
          { ...selectMsg({ src: "src/Card.tsx:9:3", text: "Due" }), nodeId: 1 },
          { ...selectMsg(), nodeId: 2 },
        ] as never,
      }),
    );
    await waitFor(() => expect(bar()).toBeNull());
  });

  it("Select parent asks the overlay to walk the selection up (its Alt+↑)", async () => {
    await setup(mockApi());
    await screen.findByTestId("element-bar");
    const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
    const spy = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Select parent" }));
    expect(spy).toHaveBeenCalledWith({ type: "inspa:navigate", version: PROTOCOL_VERSION, to: "parent" }, APP);
  });

  it("steps aside while the composer has focus", async () => {
    await setup(mockApi());
    await screen.findByTestId("element-bar");
    act(() => (screen.getByLabelText("Describe the change") as HTMLElement).focus());
    await waitFor(() => expect(bar()).toBeNull()); // out of the way while typing
  });

  it("Edit text asks the overlay to edit the selection's text in place", async () => {
    const api = mockApi({ readText: vi.fn(), editText: vi.fn() });
    await setup(api);
    await screen.findByTestId("element-bar");
    const frame = screen.getByTitle("Your app") as HTMLIFrameElement;
    const spy = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => undefined);
    fireEvent.click(screen.getByTestId("ebar-edit-text"));
    expect(spy).toHaveBeenCalledWith({ type: "inspa:text-ask", version: PROTOCOL_VERSION, src: SRC }, APP);
  });
});
