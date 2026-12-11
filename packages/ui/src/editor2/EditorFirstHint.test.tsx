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

function mount(project = "ledgerly", frames: Frame[] = [FRAME]) {
  const session = createSessionStore({ project });
  const doc = createDocStore({ frames, loaded: true });
  const view = createViewStore({ reducedMotion: true, placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  render(<Editor session={session} doc={doc} view={view} snapshots={NO_SNAPSHOTS} />);
  return { session };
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

  it("waits for frames: never over the empty canvas", () => {
    mount("ledgerly", []);
    expect(screen.queryByTestId(HINT)).toBeNull();
  });
});
