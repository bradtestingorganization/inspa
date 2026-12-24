// IN-3 (#547): the Design tab's writes go where the scope chip says, in a real Editor under jsdom. The frame is 900 px
// wide (md between 768 and 1024): All sizes (the default) writes
// the plain class, "md and up" writes under `md`, "md only" under `md:max-lg`, and "Light and dark" the plain class and its `dark:` twin.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

/** The previews the frame was sent. */
let previews: unknown[][] = [];
let padding = "4px 12px";
let page: ReturnType<typeof createDocStore>;

async function mount(styling: string | null, breakpoints: readonly number[] | undefined = [768, 1024], open?: string | null, box: object = {}) {
  previews = [];
  padding = "4px 12px";
  const writes: DesignWrite[] = [];
  const commands: EditorCommands = {
    writeStyle: async (req) => {
      writes.push(req);
      return true;
    },
  };
  const view = createViewStore({ tool: "edit", reducedMotion: true, placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  const doc = createDocStore({ frames: [INV], loaded: true });
  page = doc;
  const session = createSessionStore({ app: { state: "running", url: ORIGIN } });
  session
    .getState()
    .mirror({ facts: { ...session.getState().facts, styling }, ...(open === undefined ? {} : { designs: { designs: [], original: {}, open } as never }) });
  render(<Editor session={session} doc={doc} view={view} commands={commands} snapshots={NO_SNAPSHOTS} breakpoints={breakpoints} />);
  const win = document.querySelector<HTMLIFrameElement>(`[data-frame="inv"] iframe`)!.contentWindow!;
  // The frame answers the editor's asks: its boxes, and the selected element's computed styles.
  vi.spyOn(win, "postMessage").mockImplementation((msg: unknown) => {
    const m = msg as { type: string; requestId: string; changes: unknown[] };
    if (m.type === "inspa:style-preview") previews.push(m.changes);
    if (m.type === "inspa:get-boxes")
      queueMicrotask(() =>
        send(win, {
          type: "inspa:boxes",
          version: 1,
          requestId: m.requestId,
          scrollX: 0,
          scrollY: 0,
          width: 900,
          height: 400,
          boxes: BOXES.map((b) => ({ ...b, ...box })),
        }),
      );
    if (m.type === "inspa:inspect")
      queueMicrotask(() => send(win, { type: "inspa:styles", version: 1, requestId: m.requestId, found: true, styles: { padding } }));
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
  const input = await screen.findByRole("textbox", { name: "Padding X" });
  act(() => input.focus());
  fireEvent.keyDown(input, { key: "ArrowUp" });
  await act(async () => {
    fireEvent.keyDown(input, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 0));
  });
}

const scope = async () => {
  if (!screen.queryByTestId("editor-inspector-scope")) fireEvent.click(await screen.findByText("More"));
  return screen.findByTestId("editor-inspector-scope");
};

async function pick(row: string) {
  fireEvent.click(await scope());
  fireEvent.click(screen.getByTestId(row));
}

describe("Design writes follow the scope chip (IN-3)", () => {
  it("md and up writes under md", async () => {
    const writes = await mount("Tailwind v4");
    await pick("editor-scope-size-up");
    expect((await scope()).textContent).toBe("md · light");
    await stepPaddingX();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ src: "src/components/StatusPill.tsx:3:10", route: "/invoices", states: ["md"] });
    expect(writes[0]!.changes[0]).toMatchObject({ prop: "padding-inline", from: "12px" });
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
    await pick("editor-scope-size-only");
    expect((await scope()).textContent).toBe("md only · light");
    await stepPaddingX();
    expect(writes.map((w) => w.states)).toEqual([["md:max-lg"]]);
  });

  it("a tablet frame offers its own size at the top of the panel, without More", async () => {
    const writes = await mount("Tailwind v4");
    const sizes = await screen.findByTestId("editor-sizes");
    const tablet = within(sizes).getByRole("radio", { name: "Tablet only" });
    expect(within(sizes).getByRole("radio", { name: "All sizes" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(tablet);
    expect(tablet.getAttribute("aria-checked")).toBe("true");
    await stepPaddingX();
    expect(writes.map((w) => w.states)).toEqual([["md:max-lg"]]);
  });

  it("text's own colour is in sight, and plain text doesn't call its background Fill", async () => {
    await mount("Tailwind v4");
    const colour = await screen.findByRole("textbox", { name: "Text color" });
    expect(colour).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Fill" })).toBeTruthy();
    cleanup();
    await mount("Tailwind v4", undefined, undefined, { tag: "h1", component: undefined });
    expect(await screen.findByRole("textbox", { name: "Text color" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Background" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Fill" })).toBeNull();
  });

  it("the default, all sizes, writes the plain class: no states", async () => {
    const writes = await mount("Tailwind v4");
    await stepPaddingX();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.states).toBeUndefined();
  });

  it("the first change stays on the original app's page, which never gets the code; on a design the preview steps aside", async () => {
    for (const [open, last] of [
      [null, 1],
      ["original", 1],
      ["new", 0],
    ] as const) {
      await mount("Tailwind v4", undefined, open);
      await stepPaddingX();
      await act(async () => new Promise((r) => setTimeout(r, 700)));
      expect(previews.at(-1)).toHaveLength(last);
      cleanup();
    }
  });

  it("reads the element again once a page that took over is up", async () => {
    await mount("Tailwind v4");
    const field = await screen.findByRole<HTMLInputElement>("textbox", { name: "Padding X" });
    expect(field.value).toBe("12");
    padding = "4px 20px";
    const win = document.querySelector<HTMLIFrameElement>(`[data-frame="inv"] iframe`)!.contentWindow!;
    await act(async () => send(win, { type: "inspa:ready", version: 1, url: "x" }));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Padding X" }).value).toBe("20");
  });

  it("reads the element again when its page changes size", async () => {
    await mount("Tailwind v4");
    const field = await screen.findByRole<HTMLInputElement>("textbox", { name: "Padding X" });
    padding = "4px 20px";
    act(() => page.setState({ frames: [{ ...INV, w: 390 }] }));
    await waitFor(() => expect(field.value).toBe("20"));
  });

  /** The page is measured again with the preview on it, which reads as its padding now. */
  const redraw = async (shown: string) => {
    padding = shown;
    const win = document.querySelector<HTMLIFrameElement>(`[data-frame="inv"] iframe`)!.contentWindow!;
    await act(async () => send(win, { type: "inspa:hot-update", version: 1 }));
    await act(async () => new Promise((r) => setTimeout(r, 30)));
  };

  it("a value typed key by key starts from what the code has, not from its own preview", async () => {
    const writes = await mount("Tailwind v4");
    const field = await screen.findByRole<HTMLInputElement>("textbox", { name: "Padding X" });
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "2" } });
    await redraw("4px 2px");
    fireEvent.change(field, { target: { value: "24" } });
    await redraw("4px 24px");
    await act(async () => void fireEvent.keyDown(field, { key: "Enter" }));
    expect(writes).toHaveLength(1);
    expect(writes[0]!.changes[0]).toMatchObject({ value: "24px", from: "12px" });
    // Written: the page is read again, and the next change starts from there.
    await waitFor(() => expect(field.value).toBe("24"));
    await stepPaddingX();
    expect(writes[1]!.changes[0]).toMatchObject({ from: "24px" });
  });

  it("a drag that redraws the page is written, and one given up is read again", async () => {
    const writes = await mount("Tailwind v4");
    const label = (await screen.findByTestId("editor-field-pad-x")).querySelector(".ed-f-k")!;
    const drag = (type: string, clientX: number) => fireEvent(label, new MouseEvent(type, { bubbles: true, button: 0, clientX }));
    drag("pointerdown", 0);
    drag("pointermove", 40);
    const shown = (previews.at(-1)![0] as { value: string }).value;
    expect(shown).not.toBe("12px");
    await redraw(`4px ${shown}`);
    drag("pointermove", 41);
    await act(async () => void drag("pointerup", 41));
    expect(writes).toHaveLength(1);
    expect(writes[0]!.changes[0]).toMatchObject({ from: "12px" });

    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Padding X" });
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "99" } });
    await redraw("4px 30px");
    fireEvent.keyDown(field, { key: "Escape" });
    await waitFor(() => expect(field.value).toBe("30"));
    expect(writes).toHaveLength(1);
  });

  it("Light and dark writes the class and its dark: twin", async () => {
    const writes = await mount("Tailwind v4");
    await pick("editor-scope-size-all");
    await pick("editor-scope-theme-both");
    expect((await scope()).textContent).toBe("all sizes · light + dark");
    await stepPaddingX();
    expect(writes.map((w) => w.states)).toEqual([["", "dark"]]);
  });
});

// A CSS project (the Styling fact names no Tailwind): the same chip writes a media query and the dark rule through
// `/api/style-edit` (#703).
describe("CSS writes follow the scope chip (IN-3)", () => {
  const CSS = "CSS tokens";

  it("md and up writes into (min-width: 768px)", async () => {
    const writes = await mount(CSS);
    await pick("editor-scope-size-up");
    expect((await scope()).textContent).toBe("md · light");
    await stepPaddingX();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ src: "src/components/StatusPill.tsx:3:10", route: "/invoices", media: "(min-width: 768px)" });
    expect(writes[0]!.themes).toBeUndefined();
  });

  it("md only writes into md's range", async () => {
    const writes = await mount(CSS);
    await pick("editor-scope-size-only");
    await stepPaddingX();
    expect(writes.map((w) => w.media)).toEqual(["(min-width: 768px) and (max-width: 1023px)"]);
  });

  it("the default, all sizes, writes the element's own rule: no media, no themes", async () => {
    const writes = await mount(CSS);
    await stepPaddingX();
    expect(writes).toHaveLength(1);
    expect(writes[0]!.media).toBeUndefined();
    expect(writes[0]!.themes).toBeUndefined();
  });

  it("Light and dark sends both themes", async () => {
    const writes = await mount(CSS);
    await pick("editor-scope-size-all");
    await pick("editor-scope-theme-both");
    await stepPaddingX();
    expect(writes.map((w) => w.themes)).toEqual([["light", "dark"]]);
    expect(writes[0]!.media).toBeUndefined();
  });

  it("a CSS project that declares no breakpoints: picking a size still writes its media query", async () => {
    const writes = await mount(CSS, []);
    expect((await scope()).textContent).toBe("all sizes · light");
    await stepPaddingX();
    expect(writes[0]!.media).toBeUndefined();
    // Tailwind's default screens name the sizes: 900 px is md.
    await pick("editor-scope-size-up");
    expect((await scope()).textContent).toBe("md · light");
    await stepPaddingX();
    expect(writes[1]!.media).toBe("(min-width: 768px)");
  });
});
