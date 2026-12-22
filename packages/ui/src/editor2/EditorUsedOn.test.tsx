// IN-11 Used on, the blast radius (#233, P0-8), in a real Editor under jsdom: three live screens each report the srcs
// on their page (`inspa:page-srcs`); StatusPill renders on two of them. Selecting it shows those two screens, each with
// its snapshot tile (re-shot when the source refreshes it, as after a hot reload), outlined at the Component default,
// and "Changes 2 screens"; a click selects that screen. A component on one screen shows that screen and the sentence.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createDocStore, createFakeSnapshotSource, createSessionStore, createViewStore, Editor, type Frame } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "http://localhost:5173";
const frame = (id: string, name: string, route: string, x: number): Frame => ({ id, name, route, x, y: 50, w: 400, h: 300, src: `${ORIGIN}${route}` });
const FRAMES = [frame("inv", "Invoices", "/invoices", 20), frame("over", "Overdue", "/invoices/overdue", 460), frame("cust", "Customers", "/customers", 900)];
const PILL = "src/components/StatusPill.tsx:3:10";
const HEADER = "src/layout/PageHeader.tsx:5:3";
const TABLE = "src/billing/InvoiceTable.tsx:12:7";
const SRCS: Record<string, string[]> = { inv: [PILL, HEADER, TABLE], over: [PILL, HEADER], cust: [HEADER] };
const BOXES = [
  { src: PILL, tag: "span", component: "StatusPill", x: 100, y: 40, width: 60, height: 20 },
  { src: TABLE, tag: "table", component: "InvoiceTable", x: 20, y: 120, width: 300, height: 100 },
];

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

const send = (win: Window, data: unknown) => window.dispatchEvent(new MessageEvent("message", { data, origin: ORIGIN, source: win }));

async function mount() {
  const snapshots = createFakeSnapshotSource();
  const view = createViewStore({ tool: "edit", reducedMotion: true, placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  const doc = createDocStore({ frames: FRAMES, loaded: true });
  const session = createSessionStore({ app: { state: "running", url: ORIGIN } });
  render(<Editor session={session} doc={doc} view={view} snapshots={snapshots} />);
  for (const f of FRAMES) {
    const win = document.querySelector<HTMLIFrameElement>(`[data-frame="${f.id}"] iframe`)!.contentWindow!;
    vi.spyOn(win, "postMessage").mockImplementation((msg: unknown) => {
      const m = msg as { type: string; requestId: string };
      if (m.type === "inspa:get-boxes")
        queueMicrotask(() =>
          send(win, {
            type: "inspa:boxes",
            version: 1,
            requestId: m.requestId,
            scrollX: 0,
            scrollY: 0,
            width: 400,
            height: 300,
            boxes: f.id === "inv" ? BOXES : [],
          }),
        );
      if (m.type === "inspa:note-markers") queueMicrotask(() => send(win, { type: "inspa:page-srcs", version: 1, url: f.src!, srcs: SRCS[f.id] }));
    });
    await act(async () => send(win, { type: "inspa:ready", version: 1, url: "x" }));
  }
  await act(async () => new Promise((r) => setTimeout(r, 0)));
  return { snapshots, view };
}

function clickIn(id: string, x: number, y: number) {
  const f = FRAMES.find((g) => g.id === id)!;
  const body = document.querySelector(`[data-frame="${id}"] .ed-frame`)!;
  act(() => void body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: f.x + x, clientY: f.y + y })));
  act(() => void body.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: f.x + x, clientY: f.y + y })));
}

describe("Used on, the blast radius (IN-11, P0-8)", () => {
  it("a shared component: its screens with their snapshots, outlined, Changes 2 screens; a click selects the screen", async () => {
    const { snapshots, view } = await mount();
    clickIn("inv", 120, 48);
    const section = await screen.findByTestId("editor-inspector-usedon");
    expect(section.textContent).toContain("2 screens");
    const tiles = screen.getAllByTestId("editor-usedon-screen");
    expect(tiles.map((t) => t.getAttribute("data-frame-id"))).toEqual(["inv", "over"]);
    expect(tiles.every((t) => t.classList.contains("hit"))).toBe(true);
    expect(tiles.map((t) => t.getAttribute("data-tip"))).toEqual(["Invoices", "Overdue"]);
    expect(screen.getByTestId("editor-usedon-changes").textContent).toBe("Changes 2 screens");
    // Each tile is the screen's snapshot; a hot reload's new picture re-shoots it.
    const img = () => tiles[1]!.querySelector("img")!.getAttribute("src");
    const before = img();
    expect(before).toBeTruthy();
    act(() => snapshots.refresh("over"));
    expect(img()).not.toBe(before);
    // No file paths in Used on: plain screen names only.
    expect(section.textContent).not.toMatch(/\.tsx/);
    fireEvent.click(tiles[1]!);
    expect(view.getState().selected).toBe("over");
  });

  it("a component on one screen only: Used on is that screen and the sentence (V3-07, AU-6), no screens count", async () => {
    await mount();
    clickIn("inv", 100, 150);
    await screen.findByTestId("editor-inspector-header");
    expect(screen.getByTestId("editor-inspector-name").textContent).toBe("InvoiceTable");
    const section = await screen.findByTestId("editor-inspector-usedon");
    expect(section.querySelectorAll('[data-testid="editor-usedon-screen"]').length).toBe(1);
    expect(screen.getByTestId("editor-usedon-sentence").textContent).toMatch(/on Invoices/);
    expect(screen.queryByTestId("editor-usedon-changes")).toBeNull();
  });
});
