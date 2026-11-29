// The rail and its panels mounted in the new editor (#546, master doc › E08 Panels, PN-1 to PN-3; E14 SY-1): six
// buttons, ⌘1 to ⌘6 and `\`, "Coming in the new editor" for the panels with no body yet, Simple's three, ⌘\ hiding
// the rail, and the Screens panel's rows: a click selects the frame and moves the camera to it, the search marks its
// hits, and the empty, loading and resize states.
import { Editor, createDocStore, createSessionStore, createViewStore, type DocData, type EditorCommands, type Frame } from "@inspa/editor";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const frame = (id: string, name: string, route: string, x: number, extra: Partial<Frame> = {}): Frame => ({
  id,
  name,
  route,
  x,
  y: 0,
  w: 1280,
  h: 800,
  src: null,
  ...extra,
});

const FRAMES: Frame[] = [
  frame("s2", "Invoices", "/invoices", 1440),
  frame("s1", "Dashboard", "/", 0),
  frame("s3", "Settings", "/settings", 2880, { crashed: true }),
  frame("d1", "Empty state idea", "", 0, { draft: true, y: 1000 }),
];

function mount(doc: Partial<DocData> = { frames: FRAMES, arrows: [{ from: "s1", to: "s2" }], loaded: true }, commands: EditorCommands = {}) {
  const session = createSessionStore({ project: "Ledgerly", app: { state: "running", url: "http://localhost:5173" } });
  const view = createViewStore({ reducedMotion: true, depth: "pro" });
  const docStore = createDocStore(doc);
  render(<Editor session={session} view={view} doc={docStore} commands={commands} />);
  return { view, doc: docStore };
}

const key = (code: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
  act(() => {
    fireEvent.keyDown(target, { code, key: code, bubbles: true, ...init });
  });

const rail = () => screen.getByRole("navigation", { name: "Panels" });
const panel = () => screen.queryByTestId("editor-panel");
const railButtons = () => within(rail().querySelector<HTMLElement>(".v-railcol")!).getAllByRole("button");

describe("the rail (PN-1)", () => {
  it("six buttons; the open one is expanded; ⌘1 toggles Screens and \\ closes it", async () => {
    mount();
    const buttons = railButtons();
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Screens", "Layers", "Library", "Checks", "Comments", "Decisions"]);
    expect(buttons.every((b) => b.getAttribute("aria-expanded") === "false")).toBe(true);

    key("Digit1", { metaKey: true });
    expect(screen.getByRole("button", { name: "Screens" }).getAttribute("aria-expanded")).toBe("true");
    expect(panel()?.getAttribute("data-panel")).toBe("screens");
    expect(rail().hasAttribute("data-open")).toBe(true);

    key("Digit1", { ctrlKey: true });
    expect(screen.getByRole("button", { name: "Screens" }).getAttribute("aria-expanded")).toBe("false");
    // The exit plays, then the panel goes.
    expect(panel()?.hasAttribute("data-ending-style")).toBe(true);
    await act(() => new Promise((r) => setTimeout(r, 200)));
    expect(panel()).toBeNull();

    key("Digit1", { metaKey: true });
    key("Backslash");
    expect(screen.getByRole("button", { name: "Screens" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("\\ is typing while the search has focus", () => {
    mount();
    key("Digit1", { metaKey: true });
    const search = screen.getByRole("textbox", { name: "Find a screen" });
    key("Backslash", {}, search);
    expect(panel()?.hasAttribute("data-ending-style")).toBe(false);
  });

  it("panels with no body yet say Coming in the new editor; a button click toggles them", () => {
    mount();
    key("Digit3", { metaKey: true });
    expect(within(panel()!).getByText("Coming in the new editor")).toBeTruthy();
    expect(within(panel()!).getByRole("banner").textContent).toContain("Library");
    fireEvent.click(screen.getByRole("button", { name: "Checks" }));
    expect(panel()?.getAttribute("data-panel")).toBe("checks");
    fireEvent.click(screen.getByRole("button", { name: "Close Checks" }));
    expect(screen.getByRole("button", { name: "Checks" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("Simple shows Pages, Library and Comments; ⌘\\ hides the rail, ⌘1 brings it back with Screens open", () => {
    const { view } = mount();
    key("Digit2", { metaKey: true });
    act(() => view.getState().setDepth("simple"));
    expect(railButtons().map((b) => b.getAttribute("aria-label"))).toEqual(["Pages", "Library", "Comments"]);
    expect(screen.queryByRole("button", { name: "Layers", expanded: true })).toBeNull();
    key("Digit4", { metaKey: true });
    expect(panel()?.getAttribute("data-panel") ?? null).not.toBe("checks");

    act(() => view.getState().setDepth("pro"));
    key("Backslash", { metaKey: true });
    expect(view.getState().chromeHidden).toBe(true);
    expect(rail().hasAttribute("data-hidden")).toBe(true);
    key("Digit1", { metaKey: true });
    expect(view.getState().chromeHidden).toBe(false);
    expect(screen.getByRole("button", { name: "Screens" }).getAttribute("aria-expanded")).toBe("true");
  });
});

describe("the Screens panel (PN-3)", () => {
  it("lists every screen in flow order, then drafts; a problem in danger", () => {
    mount();
    key("Digit1", { metaKey: true });
    const list = screen.getByRole("listbox", { name: "Screens" });
    const rows = within(list).getAllByRole("option");
    expect(rows.map((r) => r.getAttribute("data-frame-id"))).toEqual(["s1", "s2", "s3", "d1"]);
    expect(within(list).getByRole("group", { name: "Drafts" })).toBeTruthy();
    expect(rows[2]!.querySelector(".r--err")?.textContent).toBe("won't load");
    expect(screen.getByTestId("editor-panel-count").textContent).toBe("4");
    expect(screen.getByRole("button", { name: "Drafts 1" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Problems 1" }));
    expect(
      within(screen.getByRole("listbox"))
        .getAllByRole("option")
        .map((r) => r.getAttribute("data-frame-id")),
    ).toEqual(["s3"]);
  });

  it("a click selects the frame and moves the camera to it (instant with reduced motion)", () => {
    const { view } = mount();
    key("Digit1", { metaKey: true });
    const before = view.getState().camera;
    fireEvent.click(screen.getByRole("option", { name: /Invoices/ }));
    expect(view.getState().selected).toBe("s2");
    expect(view.getState().camera).not.toEqual(before);
    expect(screen.getByRole("option", { name: /Invoices/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.doubleClick(screen.getByRole("option", { name: /Dashboard/ }));
    expect(view.getState().selected).toBe("s1");
  });

  it("arrow keys walk the rows, and Enter flies to one", () => {
    const { view } = mount();
    key("Digit1", { metaKey: true });
    const rows = screen.getAllByRole("option");
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
    act(() => rows[0]!.focus());
    fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(rows[1]!, { key: "End" });
    expect(document.activeElement).toBe(rows[3]);
    fireEvent.keyDown(rows[3]!, { key: "Enter" });
    expect(view.getState().selected).toBe("d1");
  });

  it("Find a screen filters the rows and marks the hit", () => {
    mount();
    key("Digit1", { metaKey: true });
    fireEvent.change(screen.getByRole("textbox", { name: "Find a screen" }), { target: { value: "voi" } });
    const rows = screen.getAllByRole("option");
    expect(rows).toHaveLength(1);
    expect([...rows[0]!.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["voi", "voi"]);
    fireEvent.change(screen.getByRole("textbox", { name: "Find a screen" }), { target: { value: "zz" } });
    expect(screen.getByTestId("screens-none").textContent).toContain("No screens match “zz”");
  });

  it("empty: No screens yet with Add a preview URL; loading: skeleton rows", () => {
    const addPreviewUrl = vi.fn();
    mount({ frames: [], arrows: [], loaded: true }, { addPreviewUrl });
    key("Digit1", { metaKey: true });
    expect(screen.getByTestId("screens-empty").textContent).toContain("No screens yet");
    fireEvent.click(within(panel()!).getByRole("button", { name: "Add a preview URL" }));
    expect(addPreviewUrl).toHaveBeenCalledOnce();
    cleanup();
    mount({ frames: [], arrows: [], loaded: false });
    key("Digit1", { metaKey: true });
    expect(screen.getByTestId("screens-loading").getAttribute("aria-busy")).toBe("true");
  });

  it("the edge resizes it with the arrow keys, 220 to 400, remembered", () => {
    mount();
    key("Digit1", { metaKey: true });
    const edge = screen.getByRole("separator", { name: "Panel width" });
    expect(edge.getAttribute("aria-valuenow")).toBe("264");
    fireEvent.keyDown(edge, { key: "ArrowRight" });
    expect(edge.getAttribute("aria-valuenow")).toBe("272");
    fireEvent.keyDown(edge, { key: "End" });
    expect(edge.getAttribute("aria-valuenow")).toBe("400");
    fireEvent.keyDown(edge, { key: "ArrowRight", shiftKey: true });
    expect(edge.getAttribute("aria-valuenow")).toBe("400");
    expect(localStorage.getItem("inspa.editor.panelWidth")).toBe("400");
    fireEvent.keyDown(edge, { key: "Home" });
    expect(edge.getAttribute("aria-valuenow")).toBe("220");
  });

  it("error: a panel body that throws says so, with Try again, and the rail keeps working", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // A frame whose name is not text (a bad document) breaks the search.
    const bad = { ...FRAMES[0]!, name: 42 as unknown as string };
    mount({ frames: [bad], arrows: [], loaded: true });
    key("Digit1", { metaKey: true });
    fireEvent.change(screen.getByRole("textbox", { name: "Find a screen" }), { target: { value: "x" } });
    const error = screen.getByTestId("editor-panel-error");
    expect(error.getAttribute("role")).toBe("alert");
    expect(error.textContent).toContain("Screens didn't load");
    fireEvent.click(within(error).getByRole("button", { name: "Try again" }));
    expect(screen.queryByTestId("editor-panel-error")).toBeNull();
    expect(screen.getAllByRole("option")).toHaveLength(1);
    key("Digit3", { metaKey: true });
    expect(panel()?.getAttribute("data-panel")).toBe("library");
    quiet.mockRestore();
  });
});
