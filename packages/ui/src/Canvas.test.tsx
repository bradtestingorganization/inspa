import { ViewScope } from "./stores/viewStore.js";
import { readCss } from "./test/css.js";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppRoute } from "./api.js";
import { Canvas } from "./Canvas.js";
import { layoutFromRoutes } from "./canvasAutoLayout.js";
import type { FirstRunInfo } from "./CanvasFirstRun.js";
import { loadOutlinePrefs, OUTLINE_PREFS_KEY } from "./CanvasOutline.js";
import { defaultDoc, type Screen, type WorkspaceDoc } from "./canvasModel.js";
import type { OmnibarAsk } from "./palette/omnibar.js";

function Harness({ onOpen, onSave, mainUrl, onNeedMain, initial, onAsk }: { onOpen: (s: Screen) => void; onSave: (d: WorkspaceDoc) => void; mainUrl?: string | null; onNeedMain?: () => void; initial?: WorkspaceDoc; onAsk?: (ask: OmnibarAsk, screen: Screen | null) => void }) {
  const [doc, setDoc] = useState(initial ?? defaultDoc());
  return (
    <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.5 } }}>
      <Canvas
        appUrl="http://localhost:5173/"
        doc={doc}
        onChange={(d) => {
          setDoc(d);
          onSave(d);
        }}
        routes={[{ path: "/settings", label: "Settings", dynamic: false, source: "router", file: "a.tsx", line: 1 }]}
        onOpen={onOpen}
        mainUrl={mainUrl ?? null}
        {...(onNeedMain ? { onNeedMain } : {})}
        {...(onAsk ? { onAsk, canNewScreen: true } : {})}
      />
    </ViewScope>
  );
}

afterEach(cleanup);

// jsdom has no PointerEvent, so Testing Library would fire plain Events without clientX/shiftKey.
class TestPointerEvent extends MouseEvent {
  pointerId: number;
  pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? "";
  }
}
const hadPointerEvent = "PointerEvent" in window;
beforeAll(() => {
  if (!hadPointerEvent) (window as unknown as { PointerEvent: unknown }).PointerEvent = TestPointerEvent;
});
afterAll(() => {
  if (!hadPointerEvent) delete (window as unknown as { PointerEvent?: unknown }).PointerEvent;
});

const key = (el: Element, k: string) => {
  fireEvent.keyDown(el, { key: k });
  fireEvent.keyUp(el, { key: k });
};
const optionText = (el: Element | null) => el?.textContent?.replace("✓", "");

/** The top bar's kit Selects (#1051): open with a click, pick an option by its label. */
async function pickOption(name: string, label: string) {
  fireEvent.click(screen.getByRole("combobox", { name }));
  const list = await screen.findByRole("listbox");
  const opt = screen.getAllByRole("option").find((o) => optionText(o) === label)!;
  fireEvent.pointerDown(opt, { pointerType: "mouse" });
  fireEvent.click(opt);
  await waitFor(() => expect(list.isConnected).toBe(false));
}

describe("Canvas dock Selects (#1051)", () => {
  it("names the route and viewport comboboxes and lists the same options as before", async () => {
    render(<Harness onOpen={vi.fn()} onSave={vi.fn()} />);
    // Ink v8: the canvas tools are in the dock at the bottom of the canvas, beside the resting omnibar.
    const bar = screen.getByTestId("canvas-dock");
    const route = screen.getByRole("combobox", { name: "Page to add" });
    const device = screen.getByRole("combobox", { name: "Viewport for the new screen" });
    expect(bar.contains(route) && bar.contains(device)).toBe(true);
    expect(route.textContent).toContain("/");
    expect(device.textContent).toContain("Desktop");
    fireEvent.click(route);
    await screen.findByRole("listbox");
    expect(screen.getAllByRole("option").map(optionText)).toEqual(["/", "/settings"]);
    key(screen.getByRole("listbox"), "Escape");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    fireEvent.click(device);
    await screen.findByRole("listbox");
    // The three device classes first (their default sizes), then the resolution presets by device type.
    const sizes = screen.getAllByRole("option").map(optionText);
    expect(sizes.slice(0, 3)).toEqual(["Desktop", "Tablet", "Phone"]);
    expect(sizes).toEqual(expect.arrayContaining(["Desktop · Full HD (1920×1080)", "Laptop · Laptop 1366 (1366×768)", "Tablet · iPad Pro 12.9 (1024×1366)", "Mobile · iPhone 15 (393×852)"]));
  });

  it("works from the keyboard: Enter / Space / ArrowDown open, arrows + Enter choose, Escape closes", async () => {
    const onSave = vi.fn();
    render(<Harness onOpen={vi.fn()} onSave={onSave} />);
    // The trigger is a native <button>: a browser turns Enter / Space into a click, jsdom doesn't.
    const press = (el: Element, k: "Enter" | " ") => {
      key(el, k);
      fireEvent.click(el, { detail: 0 });
    };
    const moveTo = async (label: string) => {
      key(document.activeElement!, "ArrowDown");
      await waitFor(() => expect(optionText(document.activeElement)).toBe(label));
    };

    // Route: Enter opens, ArrowDown to /settings, Enter picks.
    const route = screen.getByRole("combobox", { name: "Page to add" });
    route.focus();
    press(route, "Enter");
    await screen.findByRole("listbox");
    await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("option"));
    await moveTo("/settings");
    key(document.activeElement!, "Enter");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(route.textContent).toContain("/settings");

    // Viewport: Space opens and Escape closes without a change; ArrowDown opens, arrows + Enter pick Phone.
    const device = screen.getByRole("combobox", { name: "Viewport for the new screen" });
    device.focus();
    press(device, " ");
    await screen.findByRole("listbox");
    key(screen.getByRole("listbox"), "Escape");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(device.textContent).toContain("Desktop");
    device.focus();
    key(device, "ArrowDown");
    await screen.findByRole("listbox");
    await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("option"));
    if (optionText(document.activeElement) === "Desktop") await moveTo("Tablet");
    await moveTo("Phone");
    key(document.activeElement!, "Enter");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(device.textContent).toContain("Phone");

    // + Screen adds the chosen page at the chosen viewport, as with the native selects.
    fireEvent.click(screen.getByRole("button", { name: "+ Screen" }));
    const added = screen.getAllByTestId("canvas-screen").find((s) => s.dataset.route === "/settings")!;
    expect(added.dataset.viewport).toBe("phone");
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ screens: expect.arrayContaining([expect.objectContaining({ route: "/settings", viewport: "phone", w: 390 })]) }));
  });
});

describe("Canvas (#327)", () => {
  it("a selected screen gets a Focus pill outside the zoomed layer (one size at any zoom); a click focuses it", async () => {
    const onOpen = vi.fn();
    render(<Harness onOpen={onOpen} onSave={vi.fn()} />);
    expect(screen.queryByTestId("canvas-focus-float")).toBeNull();
    fireEvent.pointerDown(screen.getAllByTestId("canvas-screen")[0]!);
    fireEvent.pointerUp(window);
    const pill = await screen.findByTestId("canvas-focus-float");
    expect(pill.closest("[data-testid=canvas-layer]")).toBeNull();
    fireEvent.click(pill);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("shows the app's / as one screen, adds a page, deletes with undo, opens on Enter and double-click", async () => {
    const onOpen = vi.fn();
    const onSave = vi.fn();
    render(<Harness onOpen={onOpen} onSave={onSave} />);
    expect(screen.getAllByTestId("canvas-screen").map((s) => s.dataset.route)).toEqual(["/"]);
    expect(screen.getByTitle("Screen /").getAttribute("src")).toBe("http://localhost:5173/");

    await pickOption("Page to add", "/settings");
    fireEvent.click(screen.getByRole("button", { name: "+ Screen" }));
    expect(screen.getAllByTestId("canvas-screen").map((s) => s.dataset.route)).toEqual(["/", "/settings"]);
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ screens: expect.arrayContaining([expect.objectContaining({ route: "/settings" })]) }));

    // The new screen is selected: Delete removes it, Undo brings it back.
    fireEvent.keyDown(screen.getByTestId("canvas-space"), { key: "Delete" });
    expect(screen.getAllByTestId("canvas-screen")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getAllByTestId("canvas-screen")).toHaveLength(2);

    fireEvent.pointerDown(screen.getAllByTestId("canvas-screen")[0]!);
    fireEvent.keyDown(screen.getByTestId("canvas-space"), { key: "Enter" });
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ route: "/" }));
    fireEvent.doubleClick(screen.getAllByTestId("canvas-screen")[1]!);
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ route: "/settings" }));
  });

  it("zooms with the buttons and renames a screen", () => {
    render(<Harness onOpen={vi.fn()} onSave={vi.fn()} />);
    expect(screen.getByTestId("canvas-zoom").textContent).toBe("50%");
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByTestId("canvas-zoom").textContent).toBe("63%");
    fireEvent.click(screen.getByRole("button", { name: "Rename /" }));
    const input = screen.getByLabelText("Screen name");
    fireEvent.change(input, { target: { value: "Home" } });
    fireEvent.blur(input);
    expect(screen.getByTestId("canvas-screen-title").textContent).toContain("Home");
  });

  it("screen settings (#328): phone + theme + data state, duplicate, and frames follow", () => {
    const onSave = vi.fn();
    render(<Harness onOpen={vi.fn()} onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: "Settings for /" }));
    const panel = screen.getByRole("complementary", { name: "Screen settings" });
    expect(panel).toBeTruthy();
    fireEvent.click(within(screen.getByRole("group", { name: "Screen viewport presets" })).getByRole("button", { name: /^iPhone 14/ }));
    fireEvent.change(screen.getByLabelText("Screen data state"), { target: { value: "loading" } });
    const [only] = screen.getAllByTestId("canvas-screen");
    expect(only!.dataset.viewport).toBe("phone");
    expect(screen.getByTitle("Screen /").getAttribute("src")).toBe("http://localhost:5173/?__inspa_requests=loading");
    expect((screen.getByTitle("Screen /") as HTMLIFrameElement).style.width).toBe("390px");

    fireEvent.click(screen.getByRole("button", { name: "Duplicate screen" }));
    expect(screen.getAllByTestId("canvas-screen")).toHaveLength(2);
    // The panel follows the copy: make it a custom size.
    fireEvent.change(screen.getByLabelText("Screen width"), { target: { value: "1000" } });
    fireEvent.blur(screen.getByLabelText("Screen width"));
    const last = onSave.mock.lastCall![0] as WorkspaceDoc;
    expect(last.screens.map((s) => [s.viewport, s.w, s.dataState])).toEqual([
      ["phone", 390, "loading"],
      ["custom", 1000, "loading"],
    ]);
    // Ctrl+D duplicates the selected screen too.
    fireEvent.keyDown(screen.getByTestId("canvas-space"), { key: "d", ctrlKey: true });
    expect(screen.getAllByTestId("canvas-screen")).toHaveLength(3);
  });

  it("per-screen branch (#386): a main screen asks for the base app, then loads it", () => {
    const onSave = vi.fn();
    const onNeedMain = vi.fn();
    const { rerender } = render(<Harness onOpen={vi.fn()} onSave={onSave} onNeedMain={onNeedMain} />);
    fireEvent.click(screen.getByRole("button", { name: "Settings for /" }));
    expect((screen.getByLabelText("Screen branch") as HTMLSelectElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("Screen branch"), { target: { value: "main" } });
    expect(onNeedMain).toHaveBeenCalledTimes(1);
    expect((onSave.mock.lastCall![0] as WorkspaceDoc).screens[0]!.branch).toBe("main");
    // Not running yet: no frame, a note with a Start button.
    expect(screen.queryByTitle("Screen /")).toBeNull();
    expect(screen.getByTestId("canvas-screen-main-note").textContent).toContain("not running");
    fireEvent.click(screen.getByRole("button", { name: "Start main app" }));
    expect(onNeedMain).toHaveBeenCalledTimes(2);
    rerender(<Harness onOpen={vi.fn()} onSave={onSave} onNeedMain={onNeedMain} mainUrl="http://localhost:6000/" />);
    expect(screen.getByTitle("Screen /").getAttribute("src")).toBe("http://localhost:6000/");
    expect(screen.getByTestId("canvas-screen-title").textContent).toContain("main");
  });

  it("sections and multi-select (#330): shift-click two screens, align, wrap in a named section, drag the section", async () => {
    const onSave = vi.fn();
    const initial: WorkspaceDoc = {
      schemaVersion: 2,
      screens: [
        { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
        { id: "b", route: "/settings", viewport: "phone", x: 1500, y: 300, w: 390, h: 844 },
      ],
    };
    render(<Harness onOpen={vi.fn()} onSave={onSave} initial={initial} />);
    const [a, b] = screen.getAllByTestId("canvas-screen");
    fireEvent.pointerDown(a!);
    fireEvent.pointerDown(b!, { shiftKey: true });
    expect(screen.getAllByTestId("canvas-screen").filter((s) => s.dataset.selected !== undefined)).toHaveLength(2);
    expect(screen.getByTestId("canvas-arrange").textContent).toContain("2 selected");
    fireEvent.click(screen.getByRole("button", { name: "Align top" }));
    expect((onSave.mock.lastCall![0] as WorkspaceDoc).screens.map((s) => s.y)).toEqual([0, 0]);

    fireEvent.click(screen.getByRole("button", { name: "+ Section" }));
    const name = screen.getByLabelText("Section name");
    fireEvent.change(name, { target: { value: "Onboarding" } });
    fireEvent.blur(name);
    const saved = onSave.mock.lastCall![0] as WorkspaceDoc;
    expect(saved.sections).toEqual([expect.objectContaining({ name: "Onboarding", screens: ["a", "b"] })]);
    expect(screen.getByTestId("canvas-section").dataset.name).toBe("Onboarding");
    expect(screen.getByTestId("canvas-section").textContent).toContain("2 screens");

    // Drag the section by its label (zoom 0.5: 50px on screen = 100 canvas px).
    const label = screen.getByTestId("canvas-section-label");
    fireEvent.pointerDown(label, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(screen.getByTestId("canvas-space"), { clientX: 60, clientY: 35 });
    fireEvent.pointerUp(screen.getByTestId("canvas-space"), { clientX: 60, clientY: 35 });
    const after = onSave.mock.lastCall![0] as WorkspaceDoc;
    expect(after.screens.map((s) => [s.x, s.y])).toEqual([
      [100, 50],
      [1600, 50],
    ]);
    expect(after.sections![0]!.x).toBe(saved.sections![0]!.x + 100);

    // Ungroup keeps the screens; Undo brings the section back.
    await pickMenu("Section actions: Onboarding", "Ungroup");
    expect(screen.queryByTestId("canvas-section")).toBeNull();
    expect(screen.getAllByTestId("canvas-screen")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByTestId("canvas-section")).toBeTruthy();
  });
});

describe("Flows and Present (#331)", () => {
  const three = (): WorkspaceDoc => ({
    schemaVersion: 2,
    screens: [
      { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "b", route: "/settings", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
      { id: "c", route: "/invoices", viewport: "phone", x: 2800, y: 0, w: 390, h: 844, label: "Invoices", theme: "dark" },
    ],
  });

  it("links screens with arrows, orders them in the Flows panel, presents with ⌘K, steps and exits", () => {
    const onSave = vi.fn();
    render(<Harness onOpen={vi.fn()} onSave={onSave} initial={three()} />);
    const shots = () => screen.getAllByTestId("canvas-screen");
    fireEvent.click(screen.getByRole("button", { name: "Link / to the next screen" }));
    expect(screen.getByTestId("canvas-linking").textContent).toContain("/");
    fireEvent.pointerDown(shots()[1]!);
    fireEvent.click(screen.getByRole("button", { name: "Link /settings to the next screen" }));
    fireEvent.pointerDown(shots()[2]!);
    expect(screen.getAllByTestId("flow-arrow").map((a) => `${a.dataset.from}>${a.dataset.to}`)).toEqual(["a>b", "b>c"]);
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ flows: [{ id: "flow1", name: "Flow 1", screens: ["a", "b", "c"] }] }));

    // The Flows panel: rename, reorder.
    fireEvent.click(screen.getByRole("tab", { name: "Flows" }));
    // Each flow starts folded: unfold it to see its screens.
    fireEvent.click(screen.getByRole("button", { name: "Unfold Flow 1" }));
    const name = screen.getByLabelText("Flow name");
    fireEvent.change(name, { target: { value: "Checkout" } });
    fireEvent.blur(name);
    fireEvent.click(screen.getByRole("button", { name: "Move Invoices up" }));
    expect(screen.getAllByTestId("flow-screen").map((li) => li.dataset.screen)).toEqual(["a", "c", "b"]);
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ flows: [{ id: "flow1", name: "Checkout", screens: ["a", "c", "b"] }] }));

    // ⌘K → Present flow… Checkout.
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.click(screen.getByText("Present flow… Checkout"));
    const present = screen.getByTestId("present");
    expect(screen.getByTestId("present-indicator").textContent).toBe("1 / 3 · /");
    expect(screen.getByTestId("present-frame").getAttribute("src")).toBe("http://localhost:5173/?__inspa_present=1");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByTestId("present-indicator").textContent).toBe("2 / 3 · Invoices");
    expect(screen.getByTestId("present-frame").getAttribute("src")).toBe("http://localhost:5173/invoices?__inspa_present=1");
    fireEvent.keyDown(window, { key: " " });
    expect(screen.getByTestId("present-indicator").textContent).toBe("3 / 3 · /settings");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByTestId("present-indicator").textContent).toBe("3 / 3 · /settings");
    fireEvent.click(screen.getByRole("button", { name: "Go to 1: /" }));
    expect(screen.getByTestId("present-indicator").textContent).toBe("1 / 3 · /");
    // Lock puts a shield over the app.
    expect(screen.queryByTestId("present-shield")).toBeNull();
    fireEvent.keyDown(window, { key: "l" });
    expect(screen.getByTestId("present-shield")).toBeTruthy();
    expect(present.querySelector("[data-testid=canvas-screen]")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("present")).toBeNull();
    expect(shots()).toHaveLength(3);
  });

  it("deleting a screen takes it out of its flow; + Flow uses the selected screens", () => {
    const onSave = vi.fn();
    render(<Harness onOpen={vi.fn()} onSave={onSave} initial={three()} />);
    const shots = () => screen.getAllByTestId("canvas-screen");
    fireEvent.pointerDown(shots()[2]!);
    fireEvent.pointerDown(shots()[0]!, { shiftKey: true });
    fireEvent.click(screen.getByRole("tab", { name: "Flows" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Flow" }));
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ flows: [{ id: "flow1", name: "Flow 1", screens: ["c", "a"] }] }));
    fireEvent.click(screen.getByRole("button", { name: "Delete Invoices" }));
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ flows: [{ id: "flow1", name: "Flow 1", screens: ["a"] }] }));
    // Picking a screen adds it at the end, with no extra button.
    fireEvent.click(screen.getByRole("button", { name: "Unfold Flow 1" }));
    fireEvent.change(screen.getByLabelText("Screen to add to Flow 1"), { target: { value: "b" } });
    expect(screen.getAllByTestId("flow-screen").map((li) => li.dataset.screen)).toEqual(["a", "b"]);
  });

  // #1358 (ui-revamp §11.4): the omnibar's session-level "Describe a new screen" replaces the form + New screen opened.
  it("+ New screen (#436 → #1358): opens the omnibar on the session, where the new screen is described", async () => {
    const onAsk = vi.fn();
    render(<Harness onOpen={() => {}} onSave={() => {}} onAsk={onAsk} />);
    // A selected screen would make the omnibar act on that screen: + New screen is about the session.
    const s = screen.getAllByTestId("canvas-screen")[0]!;
    fireEvent(s, new TestPointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    fireEvent.click(screen.getByRole("button", { name: "+ New screen" }));
    const omnibar = within(screen.getByRole("dialog", { name: "Command palette" }));
    expect(omnibar.getByTestId("omnibar-chips").querySelectorAll("button")).toHaveLength(1);
    const input = omnibar.getByRole("combobox");
    expect(input.getAttribute("placeholder")).toBe("Describe a new screen, or a change to every screen…");
    expect(screen.queryByRole("group", { name: "New screen" })).toBeNull();
    fireEvent.change(input, { target: { value: "Empty state" } });
    fireEvent.keyDown(input, { key: "Tab" });
    expect(onAsk).toHaveBeenCalledWith({ text: "Empty state", level: "session", options: 1 }, null);
    expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull();
  });

  it("+ New screen: Esc closes the omnibar and focus goes back to the button (#953)", async () => {
    render(<Harness onOpen={() => {}} onSave={() => {}} onAsk={vi.fn()} />);
    const btn = screen.getByRole("button", { name: "+ New screen" });
    btn.focus();
    fireEvent.click(btn);
    const input = within(screen.getByRole("dialog", { name: "Command palette" })).getByRole("combobox");
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(btn));
  });

  it("hides + New screen without a CLI to make it", () => {
    render(<Harness onOpen={() => {}} onSave={() => {}} />);
    expect(screen.queryByRole("button", { name: "+ New screen" })).toBeNull();
  });
});

describe("the omnibar on the canvas home (#1357)", () => {
  const two = (): WorkspaceDoc => ({
    schemaVersion: 2,
    screens: [
      { id: "a", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
      { id: "b", route: "/invoices", viewport: "phone", x: 1400, y: 0, w: 390, h: 844, label: "Invoices" },
    ],
  });
  const omnibar = () => within(screen.getByTestId("command-palette"));
  const chips = () => within(omnibar().getByTestId("omnibar-chips")).getAllByRole("button").map((b) => b.textContent);
  const field = () => omnibar().getByRole("combobox", { name: "Ask, find or run a command" }) as HTMLInputElement;

  it("opens with ⌘K and with / on the session; a selected screen is the second chip", () => {
    render(<Harness onOpen={vi.fn()} onSave={vi.fn()} initial={two()} />);
    fireEvent.keyDown(window, { key: "/" });
    expect(chips()).toEqual(["Canvas"]);
    expect(field().placeholder).toBe("Describe a new screen, or a change to every screen…");
    expect(omnibar().getAllByRole("option")[0]!.textContent).toMatch(/^Ask the agent/);
    expect(omnibar().getAllByRole("option")[1]!.textContent).toContain("Create a ticket from this selection…");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(screen.queryByTestId("command-palette")).toBeNull();

    fireEvent.pointerDown(screen.getAllByTestId("canvas-screen")[1]!);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(chips()).toEqual(["Canvas", "Invoices"]);
    expect(field().placeholder).toBe("Describe a change to Invoices…");
    fireEvent.keyDown(field(), { key: "Backspace" });
    expect(chips()).toEqual(["Canvas"]);
  });

  it("/ in a field types a slash", () => {
    render(<Harness onOpen={vi.fn()} onSave={vi.fn()} initial={two()} />);
    fireEvent.click(screen.getByRole("button", { name: "Rename /" }));
    fireEvent.keyDown(screen.getByLabelText("Screen name"), { key: "/" });
    expect(screen.queryByTestId("command-palette")).toBeNull();
    // From anything that is not a field, it opens.
    fireEvent.keyDown(screen.getByRole("button", { name: "Zoom in" }), { key: "/" });
    expect(screen.getByTestId("command-palette")).toBeTruthy();
  });

  it("finds a screen and goes to it; canvas commands still run", () => {
    render(<Harness onOpen={vi.fn()} onSave={vi.fn()} initial={two()} />);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.change(field(), { target: { value: "invoices" } });
    const hit = omnibar().getByRole("option", { selected: true });
    expect(hit.textContent).toContain("Invoices");
    expect(hit.textContent).toContain("Screens");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(screen.queryByTestId("command-palette")).toBeNull();
    // The found screen is the selection now: it is the omnibar's second chip.
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(chips()).toEqual(["Canvas", "Invoices"]);
    fireEvent.change(field(), { target: { value: ">show flows" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(screen.getByRole("tabpanel", { name: "Flows" })).toBeTruthy();
  });

  it("Ask says why it can't run until the canvas is given a way to ask, then hands over the prompt and the screen", () => {
    const base = { appUrl: "http://localhost:5173/", doc: two(), onChange: vi.fn(), routes: [], onOpen: vi.fn() };
    const camera = { x: 0, y: 0, zoom: 0.5 };
    const { unmount } = render(
      <ViewScope init={{ camera }}>
        <Canvas {...base} sessionName="Billing polish" />
      </ViewScope>,
    );
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(chips()).toEqual(["Billing polish"]);
    fireEvent.change(field(), { target: { value: "zzqq a pricing page" } });
    const ask = omnibar().getByRole("option", { selected: true });
    expect(ask.textContent).toContain('Ask the agent: "zzqq a pricing page"');
    expect(ask.getAttribute("aria-disabled")).toBe("true");
    expect(ask.textContent).toContain("Open a screen to ask for a change");
    fireEvent.keyDown(field(), { key: "Tab" });
    expect(omnibar().getByTestId("omnibar-note").textContent).toBe("Open a screen to ask for a change");
    unmount();

    const onAsk = vi.fn();
    const onCreateTicket = vi.fn();
    render(
      <ViewScope init={{ camera }}>
        <Canvas {...base} onAsk={onAsk} onCreateTicket={onCreateTicket} />
      </ViewScope>,
    );
    fireEvent.pointerDown(screen.getAllByTestId("canvas-screen")[1]!);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.change(field(), { target: { value: "zzqq tighter rows" } });
    fireEvent.keyDown(field(), { key: "Tab" });
    expect(screen.queryByTestId("command-palette")).toBeNull();
    expect(onAsk).toHaveBeenCalledWith({ text: "zzqq tighter rows", level: "screen", options: 1 }, expect.objectContaining({ id: "b" }));
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.change(field(), { target: { value: "zzqq rows too tall" } });
    const ticket = omnibar().getAllByRole("option")[1]!;
    expect(ticket.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(ticket);
    expect(onCreateTicket).toHaveBeenCalledWith({ text: "zzqq rows too tall", level: "screen" }, expect.objectContaining({ id: "b" }));
  });
});

// ---- #1366 zoom rendering, #1365 the Screens sidebar, #1374 the first run and Tidy ----

const ROUTES: AppRoute[] = ["/dashboard", "/invoices", "/invoices/:id", "/settings", "/settings/billing"].map((path) => ({ path, label: path, dynamic: path.includes(":"), source: "router", file: "a.tsx", line: 1 }));

/** A canvas with its own state, like Home: the document, the camera and the first run. */
function Board({ initial, zoom = 0.5, onOpen = () => undefined, onSave = () => undefined, options, changedRoutes, firstRun: firstRun0 = null, newScreen, working }: { initial: WorkspaceDoc; zoom?: number; onOpen?: (s: Screen) => void; onSave?: (d: WorkspaceDoc) => void; options?: Record<string, number>; changedRoutes?: string[]; firstRun?: FirstRunInfo | null; newScreen?: boolean; working?: Record<string, string> }) {
  const [doc, setDoc] = useState(initial);
  const [firstRun, setFirstRun] = useState<FirstRunInfo | null>(firstRun0);
  return (
    <ViewScope init={{ camera: { x: 0, y: 0, zoom } }}>
      <Canvas
        appUrl="http://localhost:5173/"
        doc={doc}
        onChange={(d) => {
          setDoc(d);
          onSave(d);
        }}
        routes={ROUTES}
        onOpen={onOpen}
        firstRun={firstRun}
        onFirstRun={setFirstRun}
        {...(options ? { options } : {})}
        {...(changedRoutes ? { changedRoutes } : {})}
        {...(newScreen ? { canNewScreen: true, onAsk: () => undefined } : {})}
        {...(working ? { working } : {})}
      />
    </ViewScope>
  );
}

const sectioned = (): WorkspaceDoc => ({
  schemaVersion: 2,
  screens: [
    { id: "a", route: "/dashboard", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "b", route: "/invoices", viewport: "desktop", x: 2000, y: 0, w: 1280, h: 800 },
    { id: "c", route: "/invoices/1042", viewport: "phone", x: 3600, y: 0, w: 390, h: 844, label: "Invoice" },
  ],
  sections: [{ id: "sec1", name: "Invoices", x: 1920, y: -184, w: 2150, h: 1108, screens: ["b", "c"] }],
  flows: [{ id: "flow1", name: "Billing", screens: ["b", "c"] }],
});

const rows = () => [...screen.getByTestId("canvas-outline").querySelectorAll<HTMLElement>("[data-outline-row]")].map((r) => r.dataset.outlineRow);
const row = (key: string) => screen.getByTestId("canvas-outline").querySelector<HTMLElement>(`[data-outline-row="${key}"]`)!;
async function pickMenu(trigger: string, item: string) {
  fireEvent.click(screen.getByRole("button", { name: trigger }));
  await screen.findByRole("menu");
  fireEvent.click(screen.getAllByRole("menuitem").find((m) => m.textContent?.startsWith(item))!);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

describe("Canvas titles keep one size on screen (#1366)", () => {
  it("a screen's title and a section's name are scaled back by the zoom, with a bar of one height", () => {
    for (const zoom of [0.35, 1, 2]) {
      const { unmount } = render(<Board initial={sectioned()} zoom={zoom} />);
      for (const el of [...screen.getAllByTestId("canvas-screen-title"), screen.getByTestId("canvas-section-label")]) {
        expect(el.style.height).toBe("28px");
        // On screen: the element's size × its own scale × the canvas zoom = 28px, at every zoom.
        expect(Number(/scale\(([\d.]+)\)/.exec(el.style.transform)![1]) * zoom).toBeCloseTo(1);
        expect(el.style.fontSize).toBe("");
      }
      const [title] = screen.getAllByTestId("canvas-screen-title");
      expect(parseFloat(title!.style.width) * Number(/scale\(([\d.]+)\)/.exec(title!.style.transform)![1])).toBeCloseTo(1280);
      unmount();
    }
  });

  it("the layer is marked moving while the camera changes and settles after", async () => {
    render(<Board initial={sectioned()} />);
    const layer = screen.getByTestId("canvas-layer");
    await waitFor(() => expect(layer.hasAttribute("data-moving")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(layer.hasAttribute("data-moving")).toBe(true);
    await waitFor(() => expect(layer.hasAttribute("data-moving")).toBe(false));
    // Whole-pixel offsets, so text sits on the pixel grid.
    expect(layer.style.transform).toMatch(/^translate\(-?\d+px, -?\d+px\) scale\(0\.625\)$/);
    // Ink v8: at rest it is redrawn sharp at every zoom, also far out.
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(screen.getByTestId("canvas-zoom").textContent).toBe("40%");
    await waitFor(() => expect(layer.hasAttribute("data-moving")).toBe(false));
    expect(layer.hasAttribute("data-far")).toBe(false);
  });

  it("flow arrows rest while the camera moves, while a screen is focused and when zoomed out past reading", async () => {
    render(<Board initial={sectioned()} />);
    const layer = screen.getByTestId("canvas-layer");
    const arrows = screen.getByTestId("flow-arrows");
    // A direct child of the layer, so the layer's data-moving / data-focusing marks reach it with one CSS rule.
    expect(arrows.parentElement).toBe(layer);
    expect(screen.getAllByTestId("flow-arrow")).toHaveLength(1);
    await waitFor(() => expect(layer.hasAttribute("data-moving")).toBe(false));
    expect(arrows.hasAttribute("data-far")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(layer.hasAttribute("data-moving")).toBe(true);
    await waitFor(() => expect(layer.hasAttribute("data-moving")).toBe(false));
    // jsdom does not apply stylesheets: the rule that hides them is checked in the stylesheet itself.
    const css = readCss("canvas-home.css");
    const rule = /([^{}]*)\{([^}]*)\}/g;
    const hiding = [...css.matchAll(rule)].filter(([, , body]) => /opacity:\s*0/.test(body!) && /visibility:\s*hidden/.test(body!)).map(([, sel]) => sel!);
    expect(hiding.join("\n")).toContain(".ip-canvas-layer:is([data-moving], [data-focusing]) > .ip-flow-arrows");
    expect(hiding.join("\n")).toContain(".ip-flow-arrows[data-far]");
    cleanup();
    // Zoomed out past MIN_LIVE_ZOOM (screens are pictures there): the arrows are marked far and rest.
    render(<Board initial={sectioned()} zoom={0.1} />);
    expect(screen.getByTestId("flow-arrows").hasAttribute("data-far")).toBe(true);
    // Back in: they come back.
    for (let i = 0; i < 6 && screen.getByTestId("flow-arrows").hasAttribute("data-far"); i++) fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByTestId("flow-arrows").hasAttribute("data-far")).toBe(false);
  });
});

describe("Screens sidebar (#1365)", () => {
  beforeEach(() => window.localStorage.removeItem(OUTLINE_PREFS_KEY));

  it("lists screens under their section with viewport, options count and a changed dot; sections collapse", () => {
    render(<Board initial={sectioned()} options={{ b: 3 }} changedRoutes={["/invoices"]} />);
    // /invoices/1042 is an example of /invoices/:id, so no route is left needing one.
    expect(rows()).toEqual(["screen:a", "section:sec1", "screen:b", "screen:c"]);
    const b = screen.getByTestId("canvas-outline").querySelector<HTMLElement>('[data-testid="outline-screen"][data-screen="b"]')!;
    expect(within(b).getByTestId("outline-viewport").textContent).toBe("Desktop");
    expect(within(b).getByTestId("outline-options").textContent).toBe("3 options");
    expect(within(b).getByTestId("outline-changed")).toBeTruthy();
    const c = screen.getByTestId("canvas-outline").querySelector<HTMLElement>('[data-testid="outline-screen"][data-screen="c"]')!;
    expect(within(c).getByTestId("outline-viewport").textContent).toBe("Phone");
    expect(within(c).queryByTestId("outline-options")).toBeNull();
    expect(within(c).queryByTestId("outline-changed")).toBeNull();
    // The section row holds its screens and collapses.
    expect(screen.getByTestId("outline-section").contains(b)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Collapse Invoices" }));
    expect(rows()).toEqual(["screen:a", "section:sec1"]);
    expect(screen.getByRole("button", { name: "Expand Invoices" }).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Expand Invoices" }));
    expect(rows()).toContain("screen:b");
  });

  it("a screen row has Open and a More menu: Rename, Settings, Link, Duplicate, Delete (danger, Undo restores)", async () => {
    const onOpen = vi.fn();
    const onSave = vi.fn();
    render(<Board initial={sectioned()} onOpen={onOpen} onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: "Open /dashboard" }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ id: "a" }));

    fireEvent.click(screen.getByRole("button", { name: "More actions for /dashboard" }));
    await screen.findByRole("menu", { name: "Actions for /dashboard" });
    const items = screen.getAllByRole("menuitem");
    expect(items.map((m) => m.textContent)).toEqual(["RenameF2", "Settings", "Link to the next screen", "Duplicate", "Delete"]);
    expect(items[4]!.hasAttribute("data-danger")).toBe(true);
    fireEvent.click(items[0]!);
    const name = await screen.findByLabelText("Screen name");
    fireEvent.change(name, { target: { value: "Home" } });
    fireEvent.keyDown(name, { key: "Enter" });
    expect((onSave.mock.lastCall![0] as WorkspaceDoc).screens[0]!.label).toBe("Home");
    await waitFor(() => expect(row("screen:a").textContent).toContain("Home"));
    expect(screen.getAllByTestId("canvas-screen-title")[0]!.textContent).toContain("Home");

    await pickMenu("More actions for Home", "Settings");
    expect(screen.getByRole("complementary", { name: "Screen settings" })).toBeTruthy();
    await pickMenu("More actions for Home", "Link to the next screen");
    expect(screen.getByTestId("canvas-linking").textContent).toContain("Home");
    fireEvent.pointerDown(screen.getAllByTestId("canvas-screen")[1]!);
    expect(screen.getAllByTestId("flow-arrow").map((a) => `${a.dataset.from}>${a.dataset.to}`)).toContain("a>b");

    await pickMenu("More actions for Home", "Duplicate");
    expect(screen.getAllByTestId("canvas-screen")).toHaveLength(4);
    await pickMenu("More actions for Invoice", "Delete");
    expect(screen.getAllByTestId("canvas-screen").map((s) => s.dataset.screen)).not.toContain("c");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getAllByTestId("canvas-screen").map((s) => s.dataset.screen)).toContain("c");
  });

  it("a section row has Rename, Ungroup and Delete", async () => {
    const onSave = vi.fn();
    render(<Board initial={sectioned()} onSave={onSave} />);
    await pickMenu("More actions for section Invoices", "Rename");
    const name = await screen.findByLabelText("Section name in the sidebar");
    fireEvent.change(name, { target: { value: "Billing" } });
    fireEvent.keyDown(name, { key: "Enter" });
    expect(screen.getByTestId("canvas-section").dataset.name).toBe("Billing");
    await pickMenu("More actions for section Billing", "Ungroup");
    expect(screen.queryByTestId("canvas-section")).toBeNull();
    expect(screen.getAllByTestId("canvas-screen")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await pickMenu("More actions for section Billing", "Delete with what is in it");
    expect(screen.getAllByTestId("canvas-screen").map((s) => s.dataset.screen)).toEqual(["a"]);
    expect((onSave.mock.lastCall![0] as WorkspaceDoc).sections).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getAllByTestId("canvas-screen")).toHaveLength(3);
  });

  it("keyboard: arrows move between rows, Enter opens, F2 renames, Delete deletes, ←/→ collapse a section", async () => {
    const onOpen = vi.fn();
    render(<Board initial={sectioned()} onOpen={onOpen} />);
    // One tab stop for the rows (roving tabindex).
    expect(rows().filter((k) => row(k!).tabIndex === 0)).toEqual(["screen:a"]);
    row("screen:a").focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect((document.activeElement as HTMLElement).dataset.outlineRow).toBe("section:sec1");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(rows()).not.toContain("screen:b");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect((document.activeElement as HTMLElement).dataset.outlineRow).toBe("screen:b");
    expect(row("screen:b").tabIndex).toBe(0);
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ id: "b" }));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect((document.activeElement as HTMLElement).dataset.outlineRow).toBe("screen:c");

    fireEvent.keyDown(document.activeElement!, { key: "F2" });
    const name = await screen.findByLabelText("Screen name");
    await waitFor(() => expect(document.activeElement).toBe(name));
    fireEvent.change(name, { target: { value: "Receipt" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.outlineRow).toBe("screen:c"));
    expect(row("screen:c").textContent).toContain("Receipt");
    // Esc leaves the name as it was.
    fireEvent.keyDown(document.activeElement!, { key: "F2" });
    const again = await screen.findByLabelText("Screen name");
    fireEvent.change(again, { target: { value: "Nope" } });
    fireEvent.keyDown(again, { key: "Escape" });
    await waitFor(() => expect(row("screen:c").textContent).toContain("Receipt"));

    row("screen:c").focus();
    fireEvent.keyDown(document.activeElement!, { key: "Delete" });
    expect(screen.getAllByTestId("canvas-screen").map((s) => s.dataset.screen)).toEqual(["a", "b"]);
    // Focus stays in the list, on the row that took its place: with its only example gone, /invoices/:id needs one again.
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.outlineRow).toBe("example:/invoices/:id"));
    expect(rows()).toEqual(["screen:a", "section:sec1", "screen:b", "example:/invoices/:id"]);
  });

  it("Add opens the canvas tools' choices: a screen from a page and viewport, all pages, a new screen, a section", async () => {
    const onSave = vi.fn();
    render(<Board initial={sectioned()} onSave={onSave} newScreen />);
    fireEvent.click(screen.getByRole("button", { name: "Add to the canvas" }));
    await screen.findByRole("menu", { name: "Add to the canvas" });
    expect(screen.getAllByRole("menuitem").map((m) => m.textContent)).toEqual(["Screen from a page…", "All pages", "New screen…", "Section"]);
    fireEvent.click(screen.getAllByRole("menuitem")[0]!);
    const form = await screen.findByRole("form", { name: "Add a screen from a page" });
    await pickOption("Page for the screen", "/settings");
    // Resolution presets: one dropdown grouped by device type, Rotate for a phone.
    const presets = () => within(form).getByRole("group", { name: "Viewport for the screen presets" });
    const size = () => (form.querySelector(".ip-res") as HTMLElement).dataset.value;
    fireEvent.click(within(presets()).getByRole("button", { name: /^iPhone 15 393/ }));
    expect(size()).toBe("iphone-15");
    fireEvent.click(within(form).getByRole("button", { name: "Rotate to landscape" }));
    expect(size()).toBe("iphone-15:landscape");
    fireEvent.click(within(form).getByRole("button", { name: "Rotate to portrait" }));
    fireEvent.click(within(presets()).getByRole("button", { name: /^iPhone 14/ }));
    fireEvent.click(within(form).getByRole("button", { name: "Add screen" }));
    expect((onSave.mock.lastCall![0] as WorkspaceDoc).screens.at(-1)).toMatchObject({ route: "/settings", viewport: "phone", w: 390, h: 844 });
    fireEvent.click(within(presets()).getByRole("button", { name: /^iPad Pro 12\.9/ }));
    fireEvent.click(within(form).getByRole("button", { name: "Rotate to landscape" }));
    fireEvent.click(within(form).getByRole("button", { name: "Add screen" }));
    expect((onSave.mock.lastCall![0] as WorkspaceDoc).screens.at(-1)).toMatchObject({ route: "/settings", viewport: "tablet", w: 1366, h: 1024 });
    // The same choice as the canvas tools': they share the page and viewport.
    expect(screen.getByRole("combobox", { name: "Page to add" }).textContent).toContain("/settings");
    fireEvent.click(screen.getByRole("button", { name: "Close this form" }));
    expect(screen.queryByRole("form", { name: "Add a screen from a page" })).toBeNull();

    await pickMenu("Add to the canvas", "All pages");
    expect((onSave.mock.lastCall![0] as WorkspaceDoc).screens.map((s) => s.route)).toEqual(expect.arrayContaining(["/", "/settings/billing"]));
    // New screen… opens the omnibar on the session (#1358), where the screen is described.
    await pickMenu("Add to the canvas", "New screen");
    const omnibar = within(await screen.findByRole("dialog", { name: "Command palette" })).getByRole("combobox");
    expect(omnibar.getAttribute("placeholder")).toMatch(/^Describe a new screen/);
    fireEvent.keyDown(omnibar, { key: "Escape" });
    await pickMenu("Add to the canvas", "Section");
    expect(await screen.findByLabelText("Section name")).toBeTruthy();
  });

  it("Flows is its own tab: the flows with Present, Report and + Flow", () => {
    const onSave = vi.fn();
    render(<Board initial={sectioned()} onSave={onSave} />);
    const outline = screen.getByTestId("canvas-outline");
    // The Screens tab lists screens only.
    expect(within(outline).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Screens", "Flows"]);
    expect(within(outline).queryByTestId("flow")).toBeNull();
    fireEvent.click(within(outline).getByRole("tab", { name: "Flows" }));
    expect(within(outline).getByRole("tab", { name: "Flows" }).getAttribute("aria-selected")).toBe("true");
    const panel = within(outline).getByTestId("flows-panel");
    expect(within(outline).queryByTestId("outline-screen")).toBeNull();
    const flow = within(panel).getByTestId("flow");
    expect(flow.dataset.name).toBe("Billing");
    expect(flow.textContent).toContain("2 screens");
    expect(within(panel).getByTestId("flow-report-open")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Present Billing" }));
    expect(screen.getByTestId("present-indicator").textContent).toBe("1 / 2 · /invoices");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("present")).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "+ Flow" }));
    expect((onSave.mock.lastCall![0] as WorkspaceDoc).flows!.map((f) => f.name)).toEqual(["Billing", "Flow 2"]);
    expect(within(panel).getAllByTestId("flow")).toHaveLength(2);
    // Not duplicated: there is one flows list on the page.
    expect(screen.getAllByTestId("flows-panel")).toHaveLength(1);
    // Back to Screens. (The dock has no Flows button: the tab is the one way in, with ⌘K → Show flows.)
    fireEvent.click(within(outline).getByRole("tab", { name: "Screens" }));
    expect(screen.queryByTestId("flows-panel")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Flows/ })).toBeNull();
    expect(rows()).toContain("screen:a");
  });

  it("a flow is one folded row: fold, Present, then its name, count, Report and a ⋯ menu; unfolded, its screens are numbered rows", async () => {
    const onSave = vi.fn();
    render(<Board initial={sectioned()} onSave={onSave} />);
    fireEvent.click(screen.getByRole("tab", { name: "Flows" }));
    const panel = screen.getByTestId("flows-panel");
    const flow = within(panel).getByTestId("flow");
    const row = flow.querySelector<HTMLElement>(".ip-flow-row")!;
    // The fold chevron leads, then Present: an icon button with a name and a tooltip.
    const fold = within(row).getByRole("button", { name: "Unfold Billing" });
    expect(row.firstElementChild).toBe(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    const play = within(row).getByRole("button", { name: "Present Billing" });
    expect(fold.nextElementSibling).toBe(play);
    expect(play.getAttribute("title")).toBe("Present this flow full screen");
    expect(play.querySelector("[data-icon=play]")).not.toBeNull();
    expect(play.textContent).toBe("");
    expect(within(row).getByTestId("flow-count").textContent).toBe("2 screens");
    expect(within(row).getByTestId("flow-report-open").querySelector("[data-icon=report]")).not.toBeNull();
    // Folded, its screens are hidden; unfolded: numbered, with icon buttons to move and remove.
    expect(within(flow).queryAllByTestId("flow-screen")).toHaveLength(0);
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    const steps = within(flow).getAllByTestId("flow-screen");
    expect(steps.map((s) => s.querySelector(".ip-flow-step-n")!.textContent)).toEqual(["1", "2"]);
    expect(within(steps[0]!).getByRole("button", { name: "Move /invoices up" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(within(steps[0]!).getByRole("button", { name: "Move /invoices down" }));
    expect((onSave.mock.lastCall![0] as WorkspaceDoc).flows![0]!.screens).toEqual(["c", "b"]);
    // ⋯ → Rename focuses the name; ⋯ → Delete removes the flow and shows the empty state.
    fireEvent.click(within(row).getByRole("button", { name: "More actions for flow Billing" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    await waitFor(() => expect(document.activeElement).toBe(within(row).getByLabelText("Flow name")));
    fireEvent.click(within(row).getByRole("button", { name: "More actions for flow Billing" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(within(panel).queryByTestId("flow")).toBeNull();
    expect(within(panel).getByTestId("flows-empty").textContent).toContain("No flows yet");
  });

  it("opening Flows brings a hidden sidebar back", () => {
    render(<Board initial={sectioned()} />);
    fireEvent.click(screen.getByRole("button", { name: "Hide screens sidebar" }));
    expect(screen.queryByTestId("canvas-outline")).toBeNull();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.click(screen.getByText("Show flows"));
    expect(screen.getByTestId("flows-panel")).toBeTruthy();
  });

  it("collapses like the editor's left panel ([ too) and remembers its width and state", () => {
    const first = render(<Board initial={sectioned()} />);
    const edge = screen.getByRole("separator", { name: "Resize screens sidebar" });
    expect(screen.getByTestId("canvas-outline").style.width).toBe("248px");
    fireEvent.keyDown(edge, { key: "ArrowRight" });
    fireEvent.keyDown(edge, { key: "ArrowRight" });
    expect(screen.getByTestId("canvas-outline").style.width).toBe("280px");
    fireEvent.click(screen.getByRole("button", { name: "Hide screens sidebar" }));
    expect(screen.queryByTestId("canvas-outline")).toBeNull();
    first.unmount();
    // A new canvas (after a trip to the editor, or a reload) comes back the same.
    render(<Board initial={sectioned()} />);
    expect(screen.queryByTestId("canvas-outline")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show screens sidebar" }));
    expect(screen.getByTestId("canvas-outline").style.width).toBe("280px");
    fireEvent.keyDown(window, { key: "[" });
    expect(screen.queryByTestId("canvas-outline")).toBeNull();
    fireEvent.keyDown(window, { key: "[" });
    expect(screen.getByTestId("canvas-outline")).toBeTruthy();
    expect(loadOutlinePrefs()).toMatchObject({ width: 280, collapsed: false });
  });
});

describe("First run and Tidy (#1374)", () => {
  beforeEach(() => window.localStorage.removeItem(OUTLINE_PREFS_KEY));
  const laid = () => layoutFromRoutes(ROUTES)!;
  const info = (): FirstRunInfo => ({ before: defaultDoc(), screens: laid().screens, sections: laid().sections, scan: "pending" });
  /** The link scan's frame says it is ready, then answers `inspa:get-links` (twice the same: settled). */
  async function answerScan(links: Record<string, { links: string[]; nav?: string[] }>) {
    for (;;) {
      const frame = screen.queryByTestId("canvas-link-scan") as HTMLIFrameElement | null;
      if (!frame) return;
      const path = frame.dataset.path!;
      const say = (data: object) => act(() => void window.dispatchEvent(new MessageEvent("message", { data: { version: 1, ...data }, source: frame.contentWindow })));
      say({ type: "inspa:ready" });
      const answer = { type: "inspa:links", links: links[path]?.links ?? [], nav: links[path]?.nav ?? [] };
      say(answer);
      say(answer);
      await waitFor(() => expect((screen.queryByTestId("canvas-link-scan") as HTMLIFrameElement | null)?.dataset.path).not.toBe(path));
    }
  }

  it("says what it laid out, lists routes that need an example and offers nothing silently; Undo goes back", async () => {
    const onSave = vi.fn();
    render(<Board initial={laid().doc} firstRun={{ ...info(), scan: "done" }} onSave={onSave} />);
    expect(screen.getByTestId("canvas-first-run").textContent).toContain("Laid out 4 screens in 3 sections from your routes.");
    expect(screen.getAllByTestId("canvas-section").map((s) => s.dataset.name)).toEqual(["Dashboard", "Invoices", "Settings"]);
    expect(screen.getAllByTestId("outline-needs-example").map((r) => r.textContent)).toEqual(["/invoices/:idneeds an example"]);
    expect(screen.queryByTestId("outline-add-more")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo the layout" }));
    expect(screen.getAllByTestId("canvas-screen").map((s) => s.dataset.route)).toEqual(["/"]);
    expect(onSave).toHaveBeenLastCalledWith(defaultDoc());
    expect(screen.queryByTestId("canvas-first-run")).toBeNull();
    // With one screen, the pages are offered again, never added on their own.
    expect(screen.getByTestId("outline-add-more").textContent).toBe("Add 4 more");
    fireEvent.click(screen.getByTestId("outline-add-more"));
    expect(screen.getAllByTestId("canvas-screen")).toHaveLength(5);
    expect(screen.getAllByTestId("canvas-section").map((s) => s.dataset.name)).toEqual(["Dashboard", "Invoices", "Settings"]);
  });

  it("asks each page for its links: a real URL for a route with parameters becomes a screen, links become arrows", async () => {
    const onSave = vi.fn();
    render(<Board initial={laid().doc} firstRun={info()} onSave={onSave} />);
    expect(screen.getByTestId("canvas-first-run").textContent).toContain("Looking for links between them…");
    const nav = ["/dashboard", "/invoices", "/settings"];
    await answerScan({
      "/dashboard": { links: [], nav },
      "/invoices": { links: ["/invoices/1042"], nav },
      "/settings": { links: ["/settings/billing"], nav },
      "/settings/billing": { links: [], nav },
      "/invoices/1042": { links: ["/invoices"], nav },
    });
    await waitFor(() => expect(screen.getByTestId("canvas-first-run").dataset.scan).toBe("done"));
    const saved = onSave.mock.lastCall![0] as WorkspaceDoc;
    const id = (route: string) => saved.screens.find((s) => s.route === route)!.id;
    // The example went into the Invoices section, and it was asked for its links too.
    expect(saved.sections!.find((s) => s.name === "Invoices")!.screens).toEqual([id("/invoices"), id("/invoices/1042")]);
    expect(saved.flows!.map((f) => [f.name, f.screens])).toEqual([
      ["Invoices", [id("/invoices"), id("/invoices/1042")]],
      ["Settings", [id("/settings"), id("/settings/billing")]],
    ]);
    expect(screen.getAllByTestId("flow-arrow")).toHaveLength(2);
    expect(screen.getByTestId("canvas-first-run").textContent).toContain("Then added 1 screen from links and drew 2 arrows from links.");
    expect(screen.queryByTestId("outline-needs-example")).toBeNull();
    // One Undo takes the scan's additions back; the bar's Undo goes back to the start.
    expect(onSave).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Undo the layout" }));
    expect(screen.getAllByTestId("canvas-screen").map((s) => s.dataset.route)).toEqual(["/"]);
  });

  it("closing the bar stops the scan: nothing is added after", async () => {
    const onSave = vi.fn();
    render(<Board initial={laid().doc} firstRun={info()} onSave={onSave} />);
    expect(screen.getByTestId("canvas-link-scan")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close the layout note" }));
    expect(screen.queryByTestId("canvas-link-scan")).toBeNull();
    expect(screen.queryByTestId("canvas-first-run")).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("a route that needs an example takes a real URL typed in the sidebar", async () => {
    const onSave = vi.fn();
    render(<Board initial={laid().doc} onSave={onSave} />);
    fireEvent.click(row("example:/invoices/:id"));
    const field = await screen.findByLabelText("A real URL for /invoices/:id");
    fireEvent.change(field, { target: { value: "/customers/7" } });
    fireEvent.keyDown(field, { key: "Enter" });
    // Not a URL of that route: it stays in the field, marked.
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "/invoices/1042" } });
    fireEvent.keyDown(field, { key: "Enter" });
    const saved = onSave.mock.lastCall![0] as WorkspaceDoc;
    expect(saved.sections!.find((s) => s.name === "Invoices")!.screens).toHaveLength(2);
    expect(screen.queryByTestId("outline-needs-example")).toBeNull();
  });

  it("Tidy puts sections in route order and removes empty ones; Shift also lines up the screens inside", () => {
    const onSave = vi.fn();
    const messy: WorkspaceDoc = { ...sectioned(), sections: [...sectioned().sections!, { id: "sec2", name: "Empty", x: 9000, y: 0, w: 1600, h: 1000, screens: [] }] };
    render(<Board initial={messy} onSave={onSave} />);
    expect(screen.getAllByTestId("canvas-section")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Tidy" }));
    let saved = onSave.mock.lastCall![0] as WorkspaceDoc;
    expect(saved.sections!.map((s) => s.name)).toEqual(["Invoices"]);
    const gap = (d: WorkspaceDoc) => d.screens.find((s) => s.id === "c")!.x - d.screens.find((s) => s.id === "b")!.x;
    expect(gap(saved)).toBe(1600);
    fireEvent.click(screen.getByRole("button", { name: "Tidy" }), { shiftKey: true });
    saved = onSave.mock.lastCall![0] as WorkspaceDoc;
    expect(gap(saved)).toBe(1280 + 120);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getAllByTestId("canvas-section")).toHaveLength(2);
  });
});
