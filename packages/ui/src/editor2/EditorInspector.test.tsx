// The new editor's inspector (#545, master doc › E09 Inspector IN-1, IN-2, IN-3, IN-11, IN-12, IN-15) mounted in a real
// Editor under jsdom: it opens from the overlay's selection and closes with it, shows the right context, the scope
// chip and its menu, Used on from the frames' page srcs, the pin, and Simple. jsdom has no layout; every unhandled
// error or rejection fails the test.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createDocStore, createSessionStore, createViewStore, Editor, NO_SNAPSHOTS, type EditorCommands, type Frame } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const VW = 1440;
const VH = 900;
const ORIGIN = "http://localhost:5173";

const INV: Frame = { id: "inv", name: "Invoices", route: "/invoices", x: 100, y: 50, w: 900, h: 400, src: `${ORIGIN}/invoices` };
const INV2: Frame = { id: "inv2", name: "Invoices, wide", route: "/invoices", x: 100, y: 520, w: 1280, h: 300, src: `${ORIGIN}/invoices?w` };
const CUS: Frame = { id: "cus", name: "Customers", route: "/customers", x: 1100, y: 50, w: 300, h: 200, src: `${ORIGIN}/customers` };

// A row with two StatusPill instances and a plain cell.
const BOXES = [
  { src: "src/billing/InvoiceTable.tsx:5:3", tag: "tr", component: "InvoiceTable", x: 0, y: 0, width: 600, height: 100 },
  { src: "src/billing/InvoiceTable.tsx:9:5", tag: "td", component: "InvoiceTable", x: 0, y: 0, width: 200, height: 100 },
  { src: "src/components/StatusPill.tsx:3:10", tag: "span", component: "StatusPill", x: 300, y: 40, width: 60, height: 20 },
  { src: "src/components/StatusPill.tsx:3:10", tag: "span", component: "StatusPill", x: 400, y: 40, width: 60, height: 20 },
];

let errors: unknown[] = [];
const onRejection = (reason: unknown) => errors.push(reason);
const onError = (e: ErrorEvent) => errors.push(e.error ?? e.message);

beforeEach(() => {
  errors = [];
  process.on("unhandledRejection", onRejection);
  window.addEventListener("error", onError);
  vi.stubGlobal("CSS", undefined);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(VW);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(VH);
});

afterEach(async () => {
  await new Promise((r) => setTimeout(r, 0));
  process.off("unhandledRejection", onRejection);
  window.removeEventListener("error", onError);
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(errors).toEqual([]);
});

const nextFrame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));

function mount({ commands, frames = [INV], breakpoints }: { commands?: EditorCommands; frames?: Frame[]; breakpoints?: number[] } = {}) {
  const view = createViewStore({ reducedMotion: true, placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  const doc = createDocStore({ frames, loaded: true });
  const session = createSessionStore({ app: { state: "running", url: ORIGIN } });
  render(<Editor session={session} doc={doc} view={view} commands={commands} snapshots={NO_SNAPSHOTS} breakpoints={breakpoints} />);
  const win = (id: string) => document.querySelector<HTMLIFrameElement>(`[data-frame="${id}"] iframe`)!.contentWindow!;
  return { view, session, win };
}

const send = (win: Window, data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, origin: ORIGIN, source: win }));

/** The frame says it is ready; the editor asks for its boxes (and its page srcs), and the frame answers both. */
async function answer(win: Window, srcs: string[] = BOXES.map((b) => b.src)) {
  const posted = vi.spyOn(win, "postMessage").mockImplementation(() => undefined);
  await act(async () => send(win, { type: "inspa:ready", version: 1, url: "x" }));
  const calls = posted.mock.calls.map((c) => c[0] as { type: string; requestId: string });
  const ask = calls.find((m) => m.type === "inspa:get-boxes");
  expect(ask).toBeTruthy();
  expect(calls.some((m) => m.type === "inspa:note-markers")).toBe(true);
  await act(async () => {
    send(win, { type: "inspa:boxes", version: 1, requestId: ask!.requestId, scrollX: 0, scrollY: 0, width: 900, height: 400, boxes: BOXES });
    send(win, { type: "inspa:page-srcs", version: 1, url: "x", srcs });
  });
}

/** A press at a point of frame `f`'s page (camera at 0,0 and 100%). */
function press(f: Frame, fx: number, fy: number, init: MouseEventInit = {}) {
  const body = document.querySelector(`[data-frame="${f.id}"] .ed-frame`)!;
  act(() => void body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: f.x + fx, clientY: f.y + fy, ...init })));
}

const inspector = () => screen.getByTestId("editor-inspector");
const isShown = () => inspector().dataset.hidden === undefined;

describe("inspector frame and contexts (IN-1, IN-15)", () => {
  it("is closed with nothing selected, a labelled region, and opens on a component instance without taking focus", async () => {
    const { win } = mount({ breakpoints: [768, 1024] });
    await answer(win("inv"));
    expect(isShown()).toBe(false);
    expect(inspector().hasAttribute("inert")).toBe(true);
    const before = document.activeElement;
    press(INV, 310, 48);
    await nextFrame();
    expect(isShown()).toBe(true);
    expect(screen.getByRole("region", { name: "Inspector" })).toBe(inspector());
    expect(inspector().hasAttribute("inert")).toBe(false);
    expect(inspector().dataset.context).toBe("component");
    expect(screen.getByTestId("editor-inspector-name").textContent).toBe("StatusPill");
    expect(screen.getByTestId("editor-inspector-kind").dataset.kind).toBe("component");
    // IN-3: 900 px wide is md (768 to 1023) and the frame is light.
    expect(screen.getByTestId("editor-inspector-scope").textContent).toBe("md · light");
    expect(screen.getByTestId("editor-inspector-src").textContent).toBe("src/components/StatusPill.tsx:3 · on Invoices");
    // SY-2: the selection changed, focus stayed where it was.
    expect(document.activeElement).toBe(before);
  });

  it("an element that isn't a component: □ and its tag, header and tabs only", async () => {
    const { win } = mount();
    await answer(win("inv"));
    press(INV, 20, 50, { metaKey: true });
    await nextFrame();
    expect(inspector().dataset.context).toBe("element");
    expect(screen.getByTestId("editor-inspector-name").textContent).toBe("td");
    expect(screen.getByTestId("editor-inspector-kind").dataset.kind).toBe("element");
    expect(screen.getByRole("tab", { name: "Design" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByTestId("editor-inspector-usedon")).toBeNull();
  });

  it("Esc and a press on the empty canvas close it (the selection clears)", async () => {
    const { win } = mount();
    await answer(win("inv"));
    press(INV, 310, 48);
    await nextFrame();
    expect(isShown()).toBe(true);
    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(isShown()).toBe(false);
    press(INV, 310, 48);
    expect(isShown()).toBe(true);
    const canvas = screen.getByTestId("editor-canvas");
    act(() => {
      canvas.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 20, clientY: 880 }));
      canvas.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: 20, clientY: 880 }));
    });
    expect(isShown()).toBe(false);
  });

  it("several things: '2 elements' and what they are; a press on the frame's header shows the Frame", async () => {
    const { win } = mount();
    await answer(win("inv"));
    press(INV, 310, 48);
    press(INV, 410, 48, { shiftKey: true });
    expect(inspector().dataset.context).toBe("multi");
    expect(screen.getByTestId("editor-inspector-name").textContent).toBe("2 elements");
    expect(screen.getByTestId("editor-inspector-src").textContent).toBe("StatusPill ×2");
    const header = document.querySelector(`[data-frame="inv"] [data-testid=editor-frame-header]`)!;
    act(() => void header.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 120, clientY: 30 })));
    expect(inspector().dataset.context).toBe("frame");
    expect(screen.getByTestId("editor-inspector-name").textContent).toBe("Invoices");
    expect(screen.getByTestId("editor-inspector-src").textContent).toBe("/invoices");
    expect(screen.getByTestId("editor-inspector-compare").getAttribute("aria-disabled")).toBe("true");
  });

  it("Frame: Check in Chrome opens the frame's page at its size, in the click", async () => {
    const opened = vi.fn(() => ({ opener: window }) as unknown as Window);
    vi.spyOn(window, "open").mockImplementation(opened);
    const { view } = mount();
    act(() => view.getState().select("inv"));
    fireEvent.click(screen.getByTestId("editor-inspector-chrome"));
    expect(opened).toHaveBeenCalledWith(`${ORIGIN}/invoices`, "_blank", "popup,width=900,height=400");
  });

  it("a pin keeps it open with nothing selected: 'Select anything in your app' and nothing else", async () => {
    const { win } = mount();
    await answer(win("inv"));
    press(INV, 310, 48);
    fireEvent.click(screen.getByTestId("editor-inspector-pin"));
    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(isShown()).toBe(true);
    expect(inspector().dataset.context).toBe("empty");
    expect(screen.getByTestId("editor-inspector-empty").textContent).toBe("Select anything in your app");
    expect(screen.queryByRole("tab")).toBeNull();
    fireEvent.click(screen.getByTestId("editor-inspector-pin"));
    expect(isShown()).toBe(false);
  });

  it("⌘\\ hides it with the rest of the chrome", async () => {
    const { win, view } = mount();
    await answer(win("inv"));
    press(INV, 310, 48);
    act(() => view.getState().toggleChrome());
    expect(isShown()).toBe(false);
  });

  it("the left edge drags its width between 280 and 420 px", async () => {
    const { win } = mount();
    await answer(win("inv"));
    press(INV, 310, 48);
    const grip = screen.getByRole("separator", { name: "Inspector width" });
    expect(inspector().style.width).toBe("296px");
    fireEvent.keyDown(grip, { key: "ArrowLeft" });
    expect(inspector().style.width).toBe("304px");
    const at = (type: string, clientX: number) => act(() => void grip.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX })));
    at("pointerdown", 1100);
    at("pointermove", 1080);
    expect(inspector().style.width).toBe("324px");
    at("pointermove", 900);
    expect(inspector().style.width).toBe("420px");
    at("pointerup", 900);
    at("pointermove", 1300);
    expect(inspector().style.width).toBe("420px");
  });
});

describe("header, scope chip and tabs (IN-2, IN-3, IN-12)", () => {
  it("the source opens through openSource; without it the line is disabled", async () => {
    const openSource = vi.fn();
    const { win } = mount({ commands: { openSource } });
    await answer(win("inv"));
    press(INV, 310, 48);
    fireEvent.click(screen.getByTestId("editor-inspector-src"));
    expect(openSource).toHaveBeenCalledWith("src/components/StatusPill.tsx:3:10");
  });

  it("disabled without the command", async () => {
    const { win } = mount();
    await answer(win("inv"));
    press(INV, 310, 48);
    const src = screen.getByTestId("editor-inspector-src");
    expect(src.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(src);
  });

  it("the scope menu lists the sizes and themes with their prefixes; a pick is recorded; Esc closes only the menu", async () => {
    const { win } = mount({ breakpoints: [768, 1024] });
    await answer(win("inv"));
    press(INV, 310, 48);
    fireEvent.click(screen.getByTestId("editor-inspector-scope"));
    const menu = screen.getByRole("menu", { name: "Write this edit to" });
    const rows = within(menu)
      .getAllByRole("menuitemradio")
      .map((r) => [r.textContent, r.getAttribute("aria-checked")]);
    expect(rows).toEqual([
      ["All sizes", "false"],
      ["md and upmd:", "true"],
      ["md onlymd:max-lg:", "false"],
      ["Light only", "true"],
      ["Light and darkdark:", "false"],
    ]);
    expect(document.activeElement).toBe(within(menu).getByTestId("editor-scope-size-up"));
    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(screen.queryByRole("menu", { name: "Write this edit to" })).toBeNull();
    // The selection (and the inspector) stayed.
    expect(isShown()).toBe(true);
    fireEvent.click(screen.getByTestId("editor-inspector-scope"));
    fireEvent.click(screen.getByTestId("editor-scope-size-only"));
    expect(screen.getByTestId("editor-inspector-scope").textContent).toBe("md only · light");
    fireEvent.click(screen.getByTestId("editor-inspector-scope"));
    fireEvent.click(screen.getByTestId("editor-scope-theme-both"));
    expect(screen.getByTestId("editor-inspector-scope").textContent).toBe("md only · light + dark");
  });

  it("Code: a placeholder in Pro", async () => {
    const { win } = mount();
    await answer(win("inv"));
    press(INV, 310, 48);
    fireEvent.click(screen.getByRole("tab", { name: "Code" }));
    expect(screen.getByTestId("editor-inspector-code").textContent).toBe("Coming in the new editor");
  });

  it("Simple: a plain name, no path, no scope chip, no Code tab", async () => {
    const { win, view } = mount();
    await answer(win("inv"));
    press(INV, 310, 48);
    act(() => view.getState().setDepth("simple"));
    expect(screen.getByTestId("editor-inspector-name").textContent).toBe("Status pill");
    expect(screen.queryByTestId("editor-inspector-src")).toBeNull();
    expect(screen.queryByTestId("editor-inspector-scope")).toBeNull();
    expect(screen.queryByRole("tab", { name: "Code" })).toBeNull();
  });
});

describe("Used on (IN-11)", () => {
  it("counts the screens the component is on, outlines the ones a Component edit changes, and flies to one", async () => {
    const { win, view } = mount({ frames: [INV, INV2, CUS] });
    await answer(win("inv"));
    await answer(win("inv2"));
    await answer(win("cus"), ["src/routes/Customers.tsx:4:2"]);
    press(INV, 310, 48);
    const used = screen.getByTestId("editor-inspector-usedon");
    expect(used.textContent).toContain("2 screens");
    const thumbs = within(used).getAllByTestId("editor-usedon-screen");
    expect(thumbs.map((t) => [t.dataset.frameId, t.className])).toEqual([
      ["inv", "hit"],
      ["inv2", "hit"],
    ]);
    fireEvent.click(thumbs[1]!);
    expect(view.getState().selected).toBe("inv2");
    expect(inspector().dataset.context).toBe("frame");
    expect(screen.getByTestId("editor-inspector-name").textContent).toBe("Invoices, wide");
    // Reduced motion: the camera jumped to fit the frame clear of the inspector.
    expect(view.getState().camera).not.toEqual({ x: 0, y: 0, zoom: 1 });
  });

  it("Simple: 'Changes 2 pages'", async () => {
    const { win, view } = mount({ frames: [INV, INV2] });
    await answer(win("inv"));
    await answer(win("inv2"));
    act(() => view.getState().setDepth("simple"));
    press(INV, 310, 48);
    expect(screen.getByTestId("editor-inspector-usedon").textContent).toBe("Used onChanges 2 pages");
  });

  it("on one screen only: no Used on", async () => {
    const { win } = mount({ frames: [INV, CUS] });
    await answer(win("inv"));
    await answer(win("cus"), ["src/routes/Customers.tsx:4:2"]);
    press(INV, 310, 48);
    expect(screen.queryByTestId("editor-inspector-usedon")).toBeNull();
  });
});
