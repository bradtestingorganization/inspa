/**
 * The canvas home's states beside a screen (#1375), component nodes (#1377) and flow report
 * (#1379), rendered in jsdom: what the controls add, save and open. The pixels (the "missing"
 * rule on real screenshots, the live harness cells, the instance outlines) are covered by the
 * e2e specs canvas-states, canvas-components and flow-report.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Canvas } from "./Canvas.js";
import type { CanvasLibrary } from "./CanvasComponentNode.js";
import { componentsOf, type Screen, type WorkspaceDoc } from "./canvasModel.js";
import type { CatalogComponent, CatalogDetail } from "./components.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { ViewScope } from "./stores/viewStore.js";

const button: CatalogComponent = {
  name: "Button",
  file: "src/components/Button.tsx",
  line: 8,
  folder: "src/components",
  shared: true,
  props: [{ name: "variant", type: '"primary" | "secondary"', optional: true, values: ["primary", "secondary"], default: "primary" }],
  extends: ["ButtonHTMLAttributes<HTMLButtonElement>"],
  uses: 4,
};
const detail: CatalogDetail = { ...button, callSites: [] };

const DOC: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/settings", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
  ],
  flows: [{ id: "flow1", name: "Pay an invoice", screens: ["s1", "s2"] }],
};

function library(over: Partial<CanvasLibrary> = {}): CanvasLibrary {
  return { list: [button], harness: true, loadDetail: async () => detail, onOpen: vi.fn(), ...over };
}

function Harness({ initial = DOC, onOpen = () => undefined, onSave = () => undefined, lib }: { initial?: WorkspaceDoc; onOpen?: (s: Screen, at?: { route?: string; select?: string }) => void; onSave?: (d: WorkspaceDoc) => void; lib?: CanvasLibrary }) {
  const [doc, setDoc] = useState(initial);
  return (
    <ViewScope init={{ camera: { x: 0, y: 0, zoom: 0.5 } }}>
      <Canvas
        appUrl="http://localhost:5173/"
        doc={doc}
        onChange={(d) => {
          setDoc(d);
          onSave(d);
        }}
        routes={[]}
        onOpen={onOpen}
        changedRoutes={["/settings"]}
        {...(lib ? { library: lib } : {})}
      />
    </ViewScope>
  );
}

afterEach(cleanup);

// jsdom has no PointerEvent, so Testing Library would fire plain Events without clientX.
class TestPointerEvent extends MouseEvent {
  pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
  }
}
const hadPointerEvent = "PointerEvent" in window;
beforeAll(() => {
  if (!hadPointerEvent) (window as unknown as { PointerEvent: unknown }).PointerEvent = TestPointerEvent;
});
afterAll(() => {
  if (!hadPointerEvent) delete (window as unknown as { PointerEvent?: unknown }).PointerEvent;
});

const screenEl = (id: string) => document.querySelector(`[data-testid="canvas-screen"][data-screen="${id}"]`) as HTMLElement;
const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)![0] as WorkspaceDoc;

describe("states beside a screen (#1375)", () => {
  it("States adds a frame per state beside the screen, saves the list, and makes room", () => {
    const onSave = vi.fn();
    render(<Harness onSave={onSave} />);
    const toggle = within(screenEl("s1")).getByTestId("canvas-states-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    // No frame has reported the app's declared states here: Loading and Request error always apply.
    const frames = screen.getAllByTestId("canvas-state");
    expect(frames.map((f) => f.getAttribute("data-state"))).toEqual(["loading", "request-error"]);
    expect(frames.map((f) => within(f).getByTestId("canvas-state-label").textContent)).toEqual(["Loading", "Request error"]);
    expect(frames.every((f) => f.getAttribute("data-of") === "s1")).toBe(true);
    expect(within(screenEl("s1")).getByTestId("canvas-states-toggle").getAttribute("aria-pressed")).toBe("true");
    const doc = last(onSave);
    expect(doc.screens[0]!.states).toEqual(["loading", "request-error"]);
    // Smaller, in a row to the right; the next screen moved past the row.
    expect(frames.map((f) => [f.style.left, f.style.width])).toEqual([
      ["1340px", "640px"],
      ["2040px", "640px"],
    ]);
    expect(doc.screens[1]!.x).toBe(2680 + 120);
    // The canvas is still booting and the screen's own frame has not loaded: the states wait their turn.
    expect(frames.every((f) => !f.querySelector("iframe"))).toBe(true);
  });

  it("a focused frame runs live; double-click opens the editor with the state forced; off removes the frames", () => {
    const onOpen = vi.fn();
    const onSave = vi.fn();
    render(<Harness onOpen={onOpen} onSave={onSave} />);
    fireEvent.click(within(screenEl("s1")).getByTestId("canvas-states-toggle"));
    const loading = screen.getAllByTestId("canvas-state")[0]!;
    fireEvent.pointerDown(loading);
    const live = within(loading).getByTestId("canvas-state-live") as HTMLIFrameElement;
    expect(live.src).toBe("http://localhost:5173/invoices?__inspa_requests=loading");
    expect(loading.getAttribute("data-selected")).toBe("true");
    fireEvent.doubleClick(loading);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0]![0]).toMatchObject({ id: "s1", route: "/invoices" });
    expect(onOpen.mock.calls[0]![1]).toEqual({ route: "/invoices?__inspa_requests=loading" });
    // Enter on a frame opens it too (and not the selected screen).
    fireEvent.keyDown(screen.getAllByTestId("canvas-state")[1]!, { key: "Enter" });
    expect(onOpen.mock.calls[1]![1]).toEqual({ route: "/invoices?__inspa_requests=error" });
    fireEvent.click(within(screenEl("s1")).getByTestId("canvas-states-toggle"));
    expect(screen.queryAllByTestId("canvas-state")).toHaveLength(0);
    expect(last(onSave).screens[0]!.states).toBeUndefined();
  });
});

describe("state frames show the real app, and can be removed (founder: fix alternate state viewing)", () => {
  const WITH_STATES: WorkspaceDoc = { ...DOC, screens: [{ ...DOC.screens[0]!, states: ["loading", "request-error"] }, { ...DOC.screens[1]!, x: 3000 }] };
  const stateEl = (name: string) => document.querySelector(`[data-testid="canvas-state"][data-of="s1"][data-state="${name}"]`) as HTMLElement;
  const loadScreen = (id: string) => {
    const f = screenEl(id).querySelector("iframe");
    expect(f, `screen ${id} runs a live frame`).not.toBeNull();
    fireEvent.load(f!);
  };

  it("never uses the empty-state classes (states.css), whose centred layout squeezed the frames into a grey label", () => {
    render(<Harness initial={WITH_STATES} />);
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "states.css"), "utf8");
    const emptyStateClasses = new Set([...css.matchAll(/\.(ip-[\w-]+)/g)].map((m) => m[1]!));
    const frame = stateEl("loading");
    const used = [frame, ...frame.querySelectorAll("*")].flatMap((el) => [...el.classList]);
    expect(used.filter((c) => emptyStateClasses.has(c))).toEqual([]);
  });

  it("runs live once its screen's frame has loaded, in its state, and stays mounted through pans and zooms", () => {
    render(<Harness initial={WITH_STATES} />);
    expect(stateEl("loading").querySelector("iframe")).toBeNull();
    loadScreen("s1");
    const loading = within(stateEl("loading")).getByTestId("canvas-state-live") as HTMLIFrameElement;
    const error = within(stateEl("request-error")).getByTestId("canvas-state-live") as HTMLIFrameElement;
    expect(loading.src).toBe("http://localhost:5173/invoices?__inspa_requests=loading");
    expect(error.src).toBe("http://localhost:5173/invoices?__inspa_requests=error");
    // Its screen's size, drawn at half.
    expect([loading.style.width, loading.style.height, loading.style.transform]).toEqual(["1280px", "800px", "scale(0.5)"]);
    // A zoom and a pan: the very same frames (an unmounted or re-pointed frame reloads the app).
    fireEvent.wheel(screen.getByTestId("canvas-space"), { deltaY: -200, ctrlKey: true, clientX: 100, clientY: 100 });
    fireEvent.wheel(screen.getByTestId("canvas-space"), { deltaX: 300, deltaY: 300 });
    expect(within(stateEl("loading")).getByTestId("canvas-state-live")).toBe(loading);
    expect(loading.src).toBe("http://localhost:5173/invoices?__inspa_requests=loading");
    // Focusing another state frame leaves this one running.
    fireEvent.pointerDown(stateEl("request-error"));
    fireEvent.pointerDown(stateEl("loading"));
    expect(within(stateEl("request-error")).getByTestId("canvas-state-live")).toBe(error);
  });

  it("is labelled with its state and route", () => {
    render(<Harness initial={WITH_STATES} />);
    expect(within(stateEl("loading")).getByTestId("canvas-state-title").textContent).toContain("Loading · /invoices");
    expect(within(stateEl("request-error")).getByTestId("canvas-state-title").textContent).toContain("Request error · /invoices");
  });

  it("× removes that state view, saved and undoable; Hide all states removes the rest", () => {
    const onSave = vi.fn();
    render(<Harness initial={WITH_STATES} onSave={onSave} />);
    const remove = within(stateEl("loading")).getByTestId("canvas-state-remove");
    expect(remove.getAttribute("aria-label")).toBe("Remove the Loading view of /invoices");
    fireEvent.click(remove);
    expect(screen.getAllByTestId("canvas-state").map((f) => f.getAttribute("data-state"))).toEqual(["request-error"]);
    expect(last(onSave).screens[0]!.states).toEqual(["request-error"]);
    // Undo, like any other canvas change.
    fireEvent.keyDown(screen.getByTestId("canvas-space"), { key: "z", ctrlKey: true });
    expect(screen.getAllByTestId("canvas-state").map((f) => f.getAttribute("data-state"))).toEqual(["loading", "request-error"]);
    expect(last(onSave).screens[0]!.states).toEqual(["loading", "request-error"]);
    fireEvent.click(within(stateEl("request-error")).getByTestId("canvas-state-hide-all"));
    expect(screen.queryAllByTestId("canvas-state")).toHaveLength(0);
    expect(last(onSave).screens[0]!.states).toBeUndefined();
  });

  it("a frame's menu opens it in focus; Add state view puts a removed state back (also from the screen's menu)", () => {
    const onOpen = vi.fn();
    const onSave = vi.fn();
    render(<Harness initial={WITH_STATES} onOpen={onOpen} onSave={onSave} />);
    fireEvent.click(within(stateEl("request-error")).getByTestId("canvas-state-open"));
    expect(onOpen.mock.calls[0]![1]).toEqual({ route: "/invoices?__inspa_requests=error" });
    // Delete on a focused frame removes it too.
    fireEvent.keyDown(stateEl("loading"), { key: "Delete" });
    expect(last(onSave).screens[0]!.states).toEqual(["request-error"]);
    // Nothing to add while every state is shown; now Loading can be added back, from the frame's menu or the screen's.
    expect(within(screenEl("s1")).getByTestId("canvas-states-toggle").textContent).toBe("Hide all states");
    expect(within(screenEl("s1")).queryByTestId("canvas-state-add-request-error")).toBeNull();
    fireEvent.click(within(screenEl("s1")).getByTestId("canvas-state-add-loading"));
    expect(last(onSave).screens[0]!.states).toEqual(["request-error", "loading"]);
    expect(screen.getAllByTestId("canvas-state").map((f) => f.getAttribute("data-state"))).toEqual(["request-error", "loading"]);
  });

  it("forces its screen's theme on the state frame's app when it says inspa:ready", () => {
    const themed: WorkspaceDoc = { ...WITH_STATES, screens: [{ ...WITH_STATES.screens[0]!, theme: "dark" }, WITH_STATES.screens[1]!] };
    render(<Harness initial={themed} />);
    loadScreen("s1");
    const f = within(stateEl("loading")).getByTestId("canvas-state-live") as HTMLIFrameElement;
    const post = vi.spyOn(f.contentWindow!, "postMessage");
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:ready", version: PROTOCOL_VERSION }, source: f.contentWindow }));
    expect(post).toHaveBeenCalledWith({ type: "inspa:force-theme", version: PROTOCOL_VERSION, theme: "dark" }, "*");
  });
});

describe("component nodes (#1377)", () => {
  it("+ Component adds a node with the detected rows; Confirm saves them", async () => {
    const onSave = vi.fn();
    const lib = library();
    render(<Harness onSave={onSave} lib={lib} />);
    fireEvent.click(screen.getByTestId("canvas-add-component"));
    const item = await screen.findByTestId("component-item");
    expect(item.textContent).toContain("Button");
    expect(item.textContent).toContain("4 uses");
    fireEvent.click(within(item).getByTestId("component-add"));
    const node = await screen.findByTestId("canvas-component");
    expect(node.getAttribute("data-name")).toBe("Button");
    expect(componentsOf(last(onSave))).toHaveLength(1);
    // The grid: a row per variant value, a column per state that applies.
    await waitFor(() => expect(within(node).getAllByTestId("component-row").map((r) => r.textContent)).toEqual(["variant: primary", "variant: secondary"]));
    expect(within(node).getAllByTestId("component-col").map((c) => c.textContent)).toEqual(["Default", "Hover", "Disabled"]);
    const cells = within(node).getAllByTestId("component-cell");
    expect(cells).toHaveLength(6);
    const src = new URL((cells[4]!.querySelector("iframe") as HTMLIFrameElement).src);
    expect(src.pathname).toBe("/__inspa/component");
    expect([src.searchParams.get("name"), src.searchParams.get("props"), src.searchParams.get("state")]).toEqual(["Button", '{"variant":"secondary"}', "hover"]);
    // Detected, not assumed: nothing is saved as the designer's rows until Confirm.
    const rows = within(node).getByTestId("component-rows");
    expect(rows.textContent).toContain("Detected rows: variant (primary, secondary)");
    expect(componentsOf(last(onSave))[0]!.rows).toBeUndefined();
    fireEvent.click(within(rows).getByTestId("component-rows-confirm"));
    expect(componentsOf(last(onSave))[0]!.rows).toEqual([{ prop: "variant", values: ["primary", "secondary"] }]);
    expect(within(node).getByTestId("component-rows").getAttribute("data-confirmed")).toBe("true");
    expect(within(node).getByTestId("component-meta").textContent).toContain("src/components/Button.tsx · 4 uses");
  });

  it("Edit rows changes the grid; double-click opens the component view; Remove takes the node away", async () => {
    const onSave = vi.fn();
    const lib = library();
    const initial: WorkspaceDoc = { ...DOC, components: [{ id: "c1", ...{ name: "Button", file: "src/components/Button.tsx" }, x: 3000, y: 0, w: 1008, h: 412, rows: [{ prop: "variant", values: ["primary", "secondary"] }] }] };
    render(<Harness initial={initial} onSave={onSave} lib={lib} />);
    const node = await screen.findByTestId("canvas-component");
    await waitFor(() => expect(within(node).getAllByTestId("component-row")).toHaveLength(2));
    fireEvent.click(within(node).getByTestId("component-rows-edit"));
    const form = within(node).getByTestId("component-rows-form");
    fireEvent.click(within(form).getByLabelText("primary"));
    fireEvent.submit(form);
    expect(componentsOf(last(onSave))[0]!.rows).toEqual([{ prop: "variant", values: ["secondary"] }]);
    expect(within(node).getAllByTestId("component-row").map((r) => r.textContent)).toEqual(["variant: secondary"]);
    fireEvent.doubleClick(within(node).getByTestId("component-grid"));
    expect(lib.onOpen).toHaveBeenCalledWith({ name: "Button", file: "src/components/Button.tsx" });
    fireEvent.click(within(node).getByRole("button", { name: "Remove Button from the canvas" }));
    expect(screen.queryAllByTestId("canvas-component")).toHaveLength(0);
    expect(last(onSave).components).toBeUndefined();
  });

  it('in a Next app the list and the node say "not in Next yet"', async () => {
    const lib = library({ harness: false });
    const initial: WorkspaceDoc = { ...DOC, components: [{ id: "c1", name: "Button", file: "src/components/Button.tsx", x: 3000, y: 0, w: 1008, h: 412 }] };
    render(<Harness initial={initial} lib={lib} />);
    const node = await screen.findByTestId("canvas-component");
    expect(within(node).getByTestId("component-not-in-next").textContent).toContain("not in Next yet");
    expect(node.querySelector("iframe")).toBeNull();
    fireEvent.click(screen.getByTestId("canvas-add-component"));
    await waitFor(() => expect(screen.getAllByTestId("component-not-in-next")).toHaveLength(2));
    expect(screen.queryAllByTestId("component-item")).toHaveLength(0);
  });
});

describe("flow report (#1379)", () => {
  it("Report on a flow opens a table with a row per step; a cell opens the screen in that state", () => {
    const onOpen = vi.fn();
    render(<Harness onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("tab", { name: "Flows" }));
    fireEvent.click(within(screen.getByTestId("flows-panel")).getByTestId("flow-report-open"));
    const report = screen.getByTestId("flow-report");
    expect(within(report).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Step", "Live", "Loading", "Empty", "Error", "Off-system", "Changed"]);
    const rows = within(report).getAllByTestId("flow-report-row");
    expect(rows.map((r) => r.querySelector(".ip-flowreport-step")!.textContent)).toEqual(["1. /invoices", "2. /settings"]);
    expect(within(report).getByTestId("flow-report-summary").textContent).toContain("2 steps");
    // The session changed /settings.
    expect(within(report).getAllByTestId("flow-report-changed").map((c) => c.textContent)).toEqual(["—", "in this session"]);
    // The app here declares no data states: Empty is n/a (not a button), Error is a failed request.
    const cell = (row: number, col: string) => rows[row]!.querySelector(`[data-testid="flow-report-cell"][data-col="${col}"]`) as HTMLElement;
    expect(cell(0, "empty").textContent).toBe("n/a");
    expect(cell(0, "empty").tagName).toBe("SPAN");
    fireEvent.click(cell(0, "error"));
    expect(onOpen.mock.calls[0]![0]).toMatchObject({ id: "s1" });
    expect(onOpen.mock.calls[0]![1]).toEqual({ route: "/invoices?__inspa_requests=error" });
    fireEvent.click(cell(1, "live"));
    expect(onOpen.mock.calls[1]![0]).toMatchObject({ id: "s2" });
    expect(onOpen.mock.calls[1]![1]).toBeUndefined();
    // It reports only: nothing was saved. Esc closes it.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("flow-report")).toBeNull();
  });
});
