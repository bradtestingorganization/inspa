// IN-3 (#547): the Design tab's writes go where the scope chip says, in a real Editor under jsdom. The frame is 900 px
// wide (md between 768 and 1024): the default "md and up" writes under `md`, "md only" under `md:max-lg`, All sizes
// the plain class, and "Light and dark" the plain class and its `dark:` twin.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createDocStore, createSessionStore, createViewStore, Editor, NO_SNAPSHOTS, type DesignWrite, type EditorCommands, type Frame } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "http://localhost:5173";
const INV: Frame = { id: "inv", name: "Invoices", route: "/invoices", x: 100, y: 50, w: 900, h: 400, src: `${ORIGIN}/invoices` };
const BOXES = [{ src: "src/components/StatusPill.tsx:3:10", tag: "span", component: "StatusPill", x: 300, y: 40, width: 60, height: 20 }];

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

async function mount(styling: string | null, breakpoints: readonly number[] | undefined = [768, 1024]) {
  const writes: DesignWrite[] = [];
  const commands: EditorCommands = {
    writeStyle: async (req) => {
      writes.push(req);
      return true;
    },
  };
  const view = createViewStore({ tool: "edit", reducedMotion: true, placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  const doc = createDocStore({ frames: [INV], loaded: true });
  const session = createSessionStore({ app: { state: "running", url: ORIGIN } });
  session.getState().mirror({ facts: { ...session.getState().facts, styling } });
  render(<Editor session={session} doc={doc} view={view} commands={commands} snapshots={NO_SNAPSHOTS} breakpoints={breakpoints} />);
  const win = document.querySelector<HTMLIFrameElement>(`[data-frame="inv"] iframe`)!.contentWindow!;
  // The frame answers the editor's asks: its boxes, and the selected element's computed styles.
  vi.spyOn(win, "postMessage").mockImplementation((msg: unknown) => {
    const m = msg as { type: string; requestId: string };
    if (m.type === "inspa:get-boxes")
      queueMicrotask(() =>
        send(win, { type: "inspa:boxes", version: 1, requestId: m.requestId, scrollX: 0, scrollY: 0, width: 900, height: 400, boxes: BOXES }),
      );
    if (m.type === "inspa:inspect")
      queueMicrotask(() => send(win, { type: "inspa:styles", version: 1, requestId: m.requestId, found: true, styles: { padding: "4px 12px" } }));
  });
  await act(async () => send(win, { type: "inspa:ready", version: 1, url: "x" }));
  await act(async () => new Promise((r) => setTimeout(r, 0)));
  const body = document.querySelector(`[data-frame="inv"] .ed-frame`)!;
  act(() => void body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: INV.x + 310, clientY: INV.y + 48 })));
  act(() => void body.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: INV.x + 310, clientY: INV.y + 48 })));
  return writes;
}

/** ↑ then ↵ on Padding X: one write. */
async function stepPaddingX() {
  // V3-07 Sections: only Applies to, Props and the last edited section start open; Spacing may be folded.
  const head = await screen.findByTestId("editor-design-spacing-head");
  if (head.getAttribute("aria-expanded") !== "true") act(() => head.click());
  const input = await screen.findByRole("textbox", { name: "Padding X" });
  act(() => input.focus());
  fireEvent.keyDown(input, { key: "ArrowUp" });
  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 0));
  });
}

function pick(row: string) {
  fireEvent.click(screen.getByTestId("editor-inspector-scope"));
  fireEvent.click(screen.getByTestId(row));
}

describe("Design writes follow the scope chip (IN-3)", () => {
  it("the default, md and up, writes under md", async () => {
    const writes = await mount("Tailwind v4");
    expect(screen.getByTestId("editor-inspector-scope").textContent).toBe("md · light");
    await stepPaddingX();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ src: "src/components/StatusPill.tsx:3:10", route: "/invoices", states: ["md"] });
    expect(writes[0]!.changes[0]).toMatchObject({ prop: "padding", from: "4px 12px" });
    // A Tailwind write carries no CSS scope.
    expect(writes[0]!.media).toBeUndefined();
    expect(writes[0]!.themes).toBeUndefined();
  });

  it("an unknown Styling fact sends no media query or themes", async () => {
    const writes = await mount(null);
    await stepPaddingX();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.media).toBeUndefined();
    expect(writes[0]!.themes).toBeUndefined();
  });

  it("md only writes under md:max-lg", async () => {
    const writes = await mount("Tailwind v4");
    pick("editor-scope-size-only");
    expect(screen.getByTestId("editor-inspector-scope").textContent).toBe("md only · light");
    await stepPaddingX();
    expect(writes.map((w) => w.states)).toEqual([["md:max-lg"]]);
  });

  it("All sizes writes the plain class: no states", async () => {
    const writes = await mount("Tailwind v4");
    pick("editor-scope-size-all");
    await stepPaddingX();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.states).toBeUndefined();
  });

  it("Light and dark writes the class and its dark: twin", async () => {
    const writes = await mount("Tailwind v4");
    pick("editor-scope-size-all");
    pick("editor-scope-theme-both");
    expect(screen.getByTestId("editor-inspector-scope").textContent).toBe("all sizes · light + dark");
    await stepPaddingX();
    expect(writes.map((w) => w.states)).toEqual([["", "dark"]]);
  });
});

// A CSS project (the Styling fact names no Tailwind): the same chip writes a media query and the dark rule through
// `/api/style-edit` (#703).
describe("CSS writes follow the scope chip (IN-3)", () => {
  const CSS = "CSS tokens";

  it("the default, md and up, writes into (min-width: 768px)", async () => {
    const writes = await mount(CSS);
    expect(screen.getByTestId("editor-inspector-scope").textContent).toBe("md · light");
    await stepPaddingX();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ src: "src/components/StatusPill.tsx:3:10", route: "/invoices", media: "(min-width: 768px)" });
    expect(writes[0]!.themes).toBeUndefined();
  });

  it("md only writes into md's range", async () => {
    const writes = await mount(CSS);
    pick("editor-scope-size-only");
    await stepPaddingX();
    expect(writes.map((w) => w.media)).toEqual(["(min-width: 768px) and (max-width: 1023px)"]);
  });

  it("All sizes writes the element's own rule: no media, no themes", async () => {
    const writes = await mount(CSS);
    pick("editor-scope-size-all");
    await stepPaddingX();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.media).toBeUndefined();
    expect(writes[0]!.themes).toBeUndefined();
  });

  it("Light and dark sends both themes", async () => {
    const writes = await mount(CSS);
    pick("editor-scope-size-all");
    pick("editor-scope-theme-both");
    await stepPaddingX();
    expect(writes.map((w) => w.themes)).toEqual([["light", "dark"]]);
    expect(writes[0]!.media).toBeUndefined();
  });

  it("a CSS project that declares no breakpoints defaults to All sizes; picking a size still writes its media query", async () => {
    const writes = await mount(CSS, []);
    expect(screen.getByTestId("editor-inspector-scope").textContent).toBe("all sizes · light");
    await stepPaddingX();
    expect(writes[0]!.media).toBeUndefined();
    // Tailwind's default screens name the sizes: 900 px is md.
    pick("editor-scope-size-up");
    expect(screen.getByTestId("editor-inspector-scope").textContent).toBe("md · light");
    await stepPaddingX();
    expect(writes[1]!.media).toBe("(min-width: 768px)");
  });

  it("a Tailwind project with no breakpoints keeps the board's default, its size and up", async () => {
    await mount("Tailwind v4", []);
    expect(screen.getByTestId("editor-inspector-scope").textContent).toBe("md · light");
  });
});
