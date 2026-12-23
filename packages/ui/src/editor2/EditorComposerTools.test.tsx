// The bottom tool bar, mounted in a real Editor under jsdom.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createDocStore, createSessionStore, createViewStore, Editor, NO_SNAPSHOTS, type EditorCommands, type Frame } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const FRAME: Frame = { id: "inv", name: "Invoices", route: "/invoices", x: 100, y: 50, w: 640, h: 400, src: "http://localhost:5173/invoices" };

beforeEach(() => {
  vi.stubGlobal("CSS", undefined);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1440);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(900);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } })),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(commands?: EditorCommands) {
  const view = createViewStore({ reducedMotion: true, placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  const doc = createDocStore({ frames: [FRAME], loaded: true });
  render(<Editor session={createSessionStore({})} doc={doc} view={view} snapshots={NO_SNAPSHOTS} commands={commands} />);
}

const canComment: EditorCommands = {
  panels: { loadNotes: async () => [], addNote: async () => ({ id: "n1", n: 1, text: "", resolved: false }) },
} as unknown as EditorCommands;

describe("the bottom tool bar", () => {
  it("has no Comment while the host can't add one", () => {
    mount({} as EditorCommands);
    expect(screen.queryByTestId("composer-tool-move")).toBeTruthy();
    expect(screen.queryByTestId("composer-tool-comment")).toBeNull();
  });

  it("holds one tool at a time, by click or by key, and Comment opens the comments", async () => {
    mount(canComment);
    const pressed = () => [...screen.getByTestId("composer-tools").querySelectorAll<HTMLElement>('[aria-pressed="true"]')].map((b) => b.dataset.testid);
    expect(pressed()).toEqual(["composer-tool-move"]);
    await act(async () => fireEvent.click(screen.getByTestId("composer-tool-comment")));
    expect(pressed()).toEqual(["composer-tool-comment"]);
    expect(screen.getByTestId("comments-tab")).toBeTruthy();
    await act(async () => fireEvent.keyDown(document.body, { key: "d", code: "KeyD" }));
    expect(pressed()).toEqual(["composer-tool-draw"]);
    await act(async () => fireEvent.keyDown(document.body, { key: "v", code: "KeyV" }));
    expect(pressed()).toEqual(["composer-tool-move"]);
  });

  it("shows the hand on the tool in use while Space is held over the canvas", async () => {
    mount(canComment);
    const move = screen.getByTestId("composer-tool-move");
    await act(async () => fireEvent.keyDown(document.body, { key: " ", code: "Space" }));
    expect(move.dataset.hand).toBe("");
    await act(async () => fireEvent.keyUp(document.body, { key: " ", code: "Space" }));
    expect(move.dataset.hand).toBeUndefined();
  });
});
