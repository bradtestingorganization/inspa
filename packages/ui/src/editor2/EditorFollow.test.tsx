// The session store is read-only to the editor's components (#16, docs/architecture.md › "The editor's three stores"):
// following a person (E13 PP-4) ends through the `unfollow` command, never by a component writing the mirror. Mounted
// in a real Editor under jsdom: Esc, a press or a wheel on the canvas send `unfollow` while you follow someone, and the
// host's command is what clears `following` in the store.
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createDocStore, createSessionStore, createViewStore, Editor, NO_SNAPSHOTS, type Person } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const MAYA: Person = { id: "maya", name: "Maya Chen", cursor: { x: 200, y: 120 } };

beforeEach(() => {
  vi.stubGlobal("CSS", undefined);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1440);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(900);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(following: string | null) {
  const session = createSessionStore({ people: [MAYA], following });
  // The host's command, as EditorHost wires it: the only writer of `following`.
  const unfollow = vi.fn(() => session.getState().mirror({ following: null }));
  const view = createViewStore({ placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  const doc = createDocStore({ frames: [], loaded: true });
  render(<Editor session={session} doc={doc} view={view} snapshots={NO_SNAPSHOTS} commands={{ unfollow }} />);
  const canvas = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]')!;
  return { session, unfollow, canvas };
}

describe("following ends through the unfollow command (#16, PP-4)", () => {
  it("Esc sends unfollow, and the host's answer clears following", () => {
    const { session, unfollow } = mount("maya");
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(unfollow).toHaveBeenCalledTimes(1);
    expect(session.getState().following).toBeNull();
  });

  it("a press on the canvas sends unfollow", () => {
    const { unfollow, canvas } = mount("maya");
    act(() => {
      fireEvent.pointerDown(canvas);
    });
    expect(unfollow).toHaveBeenCalled();
  });

  it("a wheel on the canvas sends unfollow", () => {
    const { unfollow, canvas } = mount("maya");
    act(() => {
      fireEvent.wheel(canvas);
    });
    expect(unfollow).toHaveBeenCalled();
  });

  it("sends nothing while you follow no one", () => {
    const { unfollow, canvas } = mount(null);
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
      fireEvent.pointerDown(canvas);
    });
    expect(unfollow).not.toHaveBeenCalled();
  });
});
