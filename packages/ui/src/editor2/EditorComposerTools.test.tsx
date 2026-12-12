// The composer's Comment toggle and the Space hand (#609, master doc › E10 Composer CM-2), mounted in a real Editor under
// jsdom. Comment C is a toggle that calls the rail's C handler (comments shown or hidden on the canvas), shown
// only while the host can add a comment; Space held over the canvas shows the hand in the active tool's slot.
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

describe("the composer's Comment toggle and hand (E10 CM-2)", () => {
  it("is left out while the host can't add a comment", () => {
    mount({} as EditorCommands);
    expect(screen.queryByTestId("composer-tool-select")).toBeTruthy();
    expect(screen.queryByTestId("composer-tool-comment")).toBeNull();
  });

  it("comes last, reads 'Show comments (C)', and is a switch (never pressed beside the tool) that toggles the comments like C (on by default)", async () => {
    mount(canComment);
    const comment = screen.getByTestId("composer-tool-comment");
    expect(comment.getAttribute("data-tip")).toBe("Show comments");
    expect(comment.getAttribute("role")).toBe("switch");
    expect(comment.hasAttribute("aria-pressed")).toBe(false);
    expect(screen.getByTestId("composer-tools").querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
    expect(comment.getAttribute("data-tip-key")).toBe("C");
    const ids = [...screen.getByTestId("composer-tools").querySelectorAll("button")].map((b) => b.dataset.testid);
    expect(ids.at(-1)).toBe("composer-tool-comment");
    expect(comment.getAttribute("aria-checked")).toBe("true");
    await act(async () => fireEvent.click(comment));
    expect(screen.getByTestId("composer-tool-comment").getAttribute("aria-checked")).toBe("false");
    await act(async () => fireEvent.keyDown(document.body, { key: "c", code: "KeyC" }));
    expect(screen.getByTestId("composer-tool-comment").getAttribute("aria-checked")).toBe("true");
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
