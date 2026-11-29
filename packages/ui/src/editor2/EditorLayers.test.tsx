// The Layers panel mounted in the new editor (#548, master doc › E08 Panels, PN-4): its states. "Select something in
// a frame" with no live frame selected (none, or a draft); skeleton rows while the tree is asked; an error with Try
// again when the frame doesn't answer `inspa:get-tree`. The tree itself, its selection and search run in a real
// frame in e2e/editor-layers.spec.ts.
import { Editor, createDocStore, createSessionStore, createViewStore, type Frame } from "@inspa/editor";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

const FRAMES: Frame[] = [
  { id: "s2", name: "Invoices", route: "/invoices", x: 0, y: 0, w: 1280, h: 800, src: "http://127.0.0.1:5173/invoices" },
  { id: "d1", name: "Empty state idea", route: "", x: 0, y: 1000, w: 640, h: 400, src: null, draft: true },
];

function mount() {
  const session = createSessionStore({ project: "Ledgerly", app: { state: "running", url: "http://127.0.0.1:5173" } });
  const view = createViewStore({ reducedMotion: true, depth: "pro" });
  const doc = createDocStore({ frames: FRAMES, arrows: [], loaded: true });
  render(<Editor session={session} view={view} doc={doc} />);
  act(() => {
    fireEvent.keyDown(document.body, { code: "Digit2", key: "2", metaKey: true, bubbles: true });
  });
  return { view };
}

const panel = () => screen.getByTestId("editor-panel");

describe("Layers panel states", () => {
  it("says Select something in a frame with nothing selected, or a draft", () => {
    const { view } = mount();
    expect(panel().getAttribute("data-panel")).toBe("layers");
    expect(within(panel()).getByTestId("layers-empty").textContent).toContain("Select something in a frame");
    act(() => view.getState().select("d1"));
    expect(within(panel()).getByTestId("layers-empty")).toBeTruthy();
  });

  it("shows skeleton rows while it asks, then an error with Try again when the frame doesn't answer", () => {
    vi.useFakeTimers();
    const { view } = mount();
    act(() => view.getState().select("s2"));
    expect(within(panel()).getByTestId("editor-panel-scope").textContent).toBe("Invoices");
    expect(within(panel()).getByTestId("layers-loading").getAttribute("aria-busy")).toBe("true");
    act(() => vi.advanceTimersByTime(5000));
    const err = within(panel()).getByTestId("layers-error");
    expect(err.getAttribute("role")).toBe("alert");
    expect(err.textContent).toContain("No answer from the page");
    act(() => fireEvent.click(within(err).getByRole("button", { name: "Try again" })));
    expect(within(panel()).getByTestId("layers-loading")).toBeTruthy();
  });
});
