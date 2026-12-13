// The first-edit hint (ON-5, #1393), mounted in a real Editor under jsdom: it shows on a project's first open over
// frames, leaves after the first landed edit (a new step) or Got it, and never returns for that project.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createDocStore, createSessionStore, createViewStore, Editor, NO_SNAPSHOTS, type Frame } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const FRAME: Frame = { id: "inv", name: "Invoices", route: "/invoices", x: 100, y: 50, w: 640, h: 400, src: "http://localhost:5173/invoices" };
const HINT = "editor-first-edit-hint";

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("CSS", undefined);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1440);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(900);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(project = "ledgerly", frames: Frame[] = [FRAME], zoom = 1) {
  const session = createSessionStore({ project });
  const doc = createDocStore({ frames, loaded: true });
  const view = createViewStore({ reducedMotion: true, placed: true, camera: { x: 0, y: 0, zoom } });
  render(<Editor session={session} doc={doc} view={view} snapshots={NO_SNAPSHOTS} />);
  return { session, view };
}

describe("first-edit hint", () => {
  it("shows on first open, leaves after the first landed edit, and never returns for that project", () => {
    const { session } = mount();
    const hint = screen.getByTestId(HINT);
    expect(hint.textContent).toContain("Click anything in your app, then change it in the inspector.");
    expect(hint.getAttribute("role")).toBe("status");
    act(() => session.getState().mirror({ steps: [{ n: 1, label: "Changed text", direct: true }], cur: 1 }));
    expect(screen.queryByTestId(HINT)).toBeNull();
    cleanup();
    mount();
    expect(screen.queryByTestId(HINT)).toBeNull();
  });

  it("Got it dismisses it for good; another project still gets its own", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss hint" }));
    expect(screen.queryByTestId(HINT)).toBeNull();
    cleanup();
    mount();
    expect(screen.queryByTestId(HINT)).toBeNull();
    cleanup();
    mount("other");
    expect(screen.getByTestId(HINT)).toBeTruthy();
  });

  it("while the frames are pictures it first says how to go into a screen, then how to edit once in one", () => {
    // 24%: the snapshot tier, where a click on the app selects the screen, not what is in it (audit #1727).
    const { view, session } = mount("ledgerly", [FRAME], 0.24);
    const hint = screen.getByTestId(HINT);
    expect(hint.getAttribute("data-step")).toBe("step-in");
    expect(hint.textContent).toContain("Double-click a screen, or click it and press F, to go in.");
    expect(hint.textContent).not.toContain("inspector");
    // Double-click or F focuses the screen: the same card now says how to edit.
    act(() => view.getState().focusFrame(FRAME.id));
    expect(screen.getByTestId(HINT)).toBe(hint);
    expect(hint.getAttribute("data-step")).toBe("edit");
    expect(hint.textContent).toContain("Click anything in your app, then change it in the inspector.");
    // Leaving focus at a far zoom asks to go in again; it is still the one hint until an edit lands.
    act(() => view.getState().focusFrame(null));
    expect(hint.getAttribute("data-step")).toBe("step-in");
    // Zooming in to where the frames are live (40%) is in a screen too.
    act(() => view.getState().setCamera({ x: 0, y: 0, zoom: 0.5 }, "user"));
    expect(hint.getAttribute("data-step")).toBe("edit");
    act(() => session.getState().mirror({ steps: [{ n: 1, label: "Changed text", direct: true }], cur: 1 }));
    expect(screen.queryByTestId(HINT)).toBeNull();
  });

  it("waits for frames: never over the empty canvas", () => {
    mount("ledgerly", []);
    expect(screen.queryByTestId(HINT)).toBeNull();
  });
});
