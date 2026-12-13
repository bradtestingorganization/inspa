// The composer's comments row and the Space hand (#609, #1310, master doc › V3-08 Composer CM-2), mounted in a real Editor
// under jsdom. There is no Comment tool: the + menu's "Show comments" row (C) calls the rail's C handler (comments shown or
// hidden on the canvas), shown only while the host can add a comment; Space held over the canvas shows the hand in the
// active tool's slot.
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

const openPlus = async () => {
  // The + chip is on the open composer's controls row.
  if (!screen.queryByTestId("composer-plus")) {
    const input = screen.getByTestId("composer-input");
    await act(async () => {
      input.focus();
      fireEvent.focus(input);
      fireEvent.mouseDown(input);
    });
  }
  await act(async () => fireEvent.click(screen.getByTestId("composer-plus")));
  return screen.getByTestId("composer-plus-menu");
};

describe("the composer's comments row and hand (V3-08 CM-2, #1310)", () => {
  it("has no Comment tool, and no comments row while the host can't add a comment", async () => {
    mount({} as EditorCommands);
    expect(screen.queryByTestId("composer-tool-select")).toBeTruthy();
    expect(screen.queryByTestId("composer-tool-comment")).toBeNull();
    await openPlus();
    expect(screen.queryByTestId("composer-plus-comments")).toBeNull();
  });

  it("the tools segment is Select, Interact, Draw; the + menu's 'Show comments (C)' row is a checkbox that toggles the comments like C (on by default)", async () => {
    mount(canComment);
    expect(screen.queryByTestId("composer-tool-comment")).toBeNull();
    const ids = [...screen.getByTestId("composer-tools").querySelectorAll("button")].map((b) => b.dataset.testid);
    expect(ids).toEqual(["composer-tool-select", "composer-tool-interact", "composer-tool-draw"]);
    expect(screen.getByTestId("composer-tools").querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
    await openPlus();
    const row = screen.getByTestId("composer-plus-comments");
    expect(row.getAttribute("role")).toBe("menuitemcheckbox");
    expect(row.textContent).toContain("Show comments");
    expect(row.textContent).toContain("C");
    expect(row.getAttribute("aria-checked")).toBe("true");
    await act(async () => fireEvent.click(row));
    // A pick closes the menu; reopened, the row reads the comments hidden.
    expect(screen.queryByTestId("composer-plus-menu")).toBeNull();
    await openPlus();
    expect(screen.getByTestId("composer-plus-comments").getAttribute("aria-checked")).toBe("false");
    await act(async () => fireEvent.click(screen.getByTestId("composer-plus")));
    await act(async () => fireEvent.keyDown(document.body, { key: "c", code: "KeyC" }));
    await openPlus();
    expect(screen.getByTestId("composer-plus-comments").getAttribute("aria-checked")).toBe("true");
  });

  it("shows the hand in the active tool's slot while Space is held over the canvas", async () => {
    mount(canComment);
    const select = screen.getByTestId("composer-tool-select");
    expect(select.getAttribute("aria-label")).toBe("Select");
    await act(async () => fireEvent.keyDown(document.body, { key: " ", code: "Space" }));
    expect(select.getAttribute("aria-label")).toBe("Hand");
    expect(select.dataset.hand).toBe("");
    await act(async () => fireEvent.keyUp(document.body, { key: " ", code: "Space" }));
    expect(select.getAttribute("aria-label")).toBe("Select");
  });
});
