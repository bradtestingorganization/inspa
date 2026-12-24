// The Design tab's controls beyond size and spacing: gradient, letter spacing, position, corners, picture and shadow, in
// a real Editor under jsdom. Each is one write, starting from what the page says.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  createDocStore,
  createFramesStore,
  createSessionStore,
  createViewStore,
  Editor,
  NO_SNAPSHOTS,
  type DesignWrite,
  type FrameFacts,
  type Frame,
} from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "http://localhost:5173";
const HOME: Frame = { id: "home", name: "Home", route: "/", x: 100, y: 50, w: 900, h: 400, src: `${ORIGIN}/` };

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
const later = (ms = 0) => act(async () => new Promise((r) => setTimeout(r, ms)));

/** An element with these styles, picked. */
async function mount(
  styles: Record<string, string>,
  { tag = "section", styling = "CSS", answer = true, dark = false }: { tag?: string; styling?: string; answer?: boolean; dark?: boolean } = {},
) {
  const writes: DesignWrite[] = [];
  const session = createSessionStore({ app: { state: "running", url: ORIGIN } });
  session.getState().mirror({ facts: { ...session.getState().facts, styling } });
  const shown: FrameFacts = { states: [], current: null, viewport: 900, theme: "dark", status: { kind: "live" }, kind: "route" };
  render(
    <Editor
      session={session}
      {...(dark ? { frames: { store: createFramesStore({ frames: { home: shown } }), commands: {} } } : {})}
      doc={createDocStore({ frames: [HOME], loaded: true })}
      view={createViewStore({ tool: "edit", reducedMotion: true, placed: true, camera: { x: 0, y: 0, zoom: 1 } })}
      commands={{ writeStyle: async (req) => (writes.push(req), answer), getTokens: async () => [{ name: "--color-ink", value: "#010203" }] }}
      snapshots={NO_SNAPSHOTS}
    />,
  );
  const win = document.querySelector<HTMLIFrameElement>(`[data-frame="home"] iframe`)!.contentWindow!;
  vi.spyOn(win, "postMessage").mockImplementation((msg: unknown) => {
    const m = msg as { type: string; requestId: string };
    const reply = (data: object) => queueMicrotask(() => send(win, { version: 1, requestId: m.requestId, ...data }));
    if (m.type === "inspa:get-boxes")
      reply({
        type: "inspa:boxes",
        scrollX: 0,
        scrollY: 0,
        width: 900,
        height: 400,
        boxes: [{ src: "src/App.tsx:3:10", tag, x: 300, y: 40, width: 60, height: 20 }],
      });
    if (m.type === "inspa:inspect") reply({ type: "inspa:styles", found: true, styles });
  });
  await act(async () => send(win, { type: "inspa:ready", version: 1, url: "x" }));
  await later();
  const body = document.querySelector(`[data-frame="home"] .ed-frame`)!;
  for (const type of ["pointerdown", "pointerup"])
    act(() => void body.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: HOME.x + 310, clientY: HOME.y + 48 })));
  await screen.findByTestId("editor-design-position");
  return writes;
}

async function type(name: string, value: string) {
  const input = screen.getByRole<HTMLInputElement>("textbox", { name });
  act(() => input.focus());
  for (let i = 1; i <= value.length; i++) fireEvent.change(input, { target: { value: value.slice(0, i) } });
  await act(async () => void fireEvent.keyDown(input, { key: "Enter" }));
  await later();
  return input;
}
const press = async (testId: string) => {
  fireEvent.click(screen.getByTestId(testId));
  await later();
};
const last = (writes: DesignWrite[]) => writes.at(-1)!.changes;

describe("the Design tab's controls", () => {
  it("a gradient: solid to gradient, a color added, its direction; a project's color keeps its name", async () => {
    const writes = await mount({ "background-image": "linear-gradient(90deg, rgb(1, 2, 3) 0%, rgb(255, 0, 0) 100%)" });
    await type("Angle", "45");
    expect(last(writes)).toMatchObject([{ prop: "background-image", value: "linear-gradient(45deg, var(--color-ink), #ff0000)" }]);
    await press("editor-gradient-add");
    expect(last(writes)[0]!.value).toMatch(/ 50%, #ff0000\)$/);
    await press("editor-design-fill-kind-solid");
    expect(last(writes)).toContainEqual(expect.objectContaining({ prop: "background-image", value: "none" }));
    cleanup();
    const solid = await mount({ "background-image": "none", "background-color": "rgb(255, 0, 0)" });
    await press("editor-design-fill-kind-gradient");
    expect(last(solid)).toMatchObject([{ prop: "background-image", value: "linear-gradient(180deg, #ff0000, var(--color-ink))", from: "none" }]);
  });

  it("leaves a picture behind the color alone", async () => {
    await mount({ "background-image": `url("a.png")` });
    expect(screen.queryByTestId("editor-gradient")).toBeNull();
    expect(screen.getByText(/There is a picture or a pattern/)).toBeTruthy();
  });

  it("letter spacing, case and marks", async () => {
    const writes = await mount({ "letter-spacing": "normal", "font-style": "normal", "text-transform": "none" }, { tag: "h1" });
    await type("Letter spacing", "1.5");
    expect(last(writes)).toMatchObject([{ prop: "letter-spacing", value: "1.5px", from: "normal" }]);
    fireEvent.change(screen.getByTestId("editor-pick-case"), { target: { value: "uppercase" } });
    await later();
    expect(last(writes)).toMatchObject([{ prop: "text-transform", value: "uppercase" }]);
    await press("editor-mark-italic");
    expect(last(writes)).toMatchObject([{ prop: "font-style", value: "italic" }]);
  });

  it("position: its offsets show once it has one, as the CSS says them", async () => {
    await mount({ position: "static" });
    expect(screen.queryByRole("textbox", { name: "From the top" })).toBeNull();
    cleanup();
    const writes = await mount({ position: "absolute", top: "20px", "authored-top": "5%" });
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "From the top" }).value).toBe("5%");
    await type("From the top", "24");
    expect(last(writes)).toMatchObject([{ prop: "top", value: "24px", from: "20px", authored: "5%" }]);
  });

  it("one corner: the whole radius in CSS, its own class in Tailwind", async () => {
    const four = Object.fromEntries(["top-left", "top-right", "bottom-right", "bottom-left"].map((k) => [`border-${k}-radius`, "8px"]));
    const css = await mount(four);
    await press("editor-design-each-corner");
    await type("Top left corner", "30");
    expect(last(css)).toMatchObject([{ prop: "border-radius", value: "30px 8px 8px 8px" }]);
    cleanup();
    const tailwind = await mount(four, { styling: "Tailwind v4" });
    await press("editor-design-each-corner");
    await type("Top left corner", "30");
    expect(last(tailwind)).toMatchObject([{ prop: "border-top-left-radius", value: "30px" }]);
  });

  it("a picture's fit and place, only on a picture", async () => {
    await mount({});
    expect(screen.queryByTestId("editor-design-fit")).toBeNull();
    cleanup();
    const writes = await mount({ "object-fit": "fill", "object-position": "50% 50%" }, { tag: "img" });
    await press("editor-design-picture-fit-cover");
    expect(last(writes)).toMatchObject([{ prop: "object-fit", value: "cover" }]);
    fireEvent.click(screen.getByRole("radio", { name: "Top left" }));
    await later();
    expect(last(writes)).toMatchObject([{ prop: "object-position", value: "0% 0%" }]);
  });

  it("a shadow's numbers", async () => {
    const writes = await mount({ "box-shadow": "rgba(0, 0, 0, 0.2) 0px 2px 6px 0px" });
    await type("Shadow down", "10");
    expect(last(writes)).toMatchObject([{ prop: "box-shadow", value: "0 10px 6px rgba(0, 0, 0, 0.2)" }]);
  });

  it("a value written stays until the page is read again; one it can't have, and one refused, go back", async () => {
    const writes = await mount({ "letter-spacing": "0px" });
    expect((await type("Letter spacing", "2")).value).toBe("2");
    vi.stubGlobal("CSS", { supports: (_: string, v: string) => v !== "blah", escape: (v: string) => v });
    expect((await type("Letter spacing", "blah")).value).toBe("2");
    expect(writes).toHaveLength(1);
    expect(screen.getByText(/That isn't a value it can have/)).toBeTruthy();
    cleanup();
    await mount({ "letter-spacing": "0px" }, { answer: false });
    expect((await type("Letter spacing", "2")).value).toBe("0");
  });

  it("in a frame shown dark, a color is the dark theme's and a size is every theme's", async () => {
    const styles = { color: "rgb(255, 0, 0)", "letter-spacing": "normal" };
    const css = await mount(styles, { tag: "h1", dark: true });
    await type("Letter spacing", "2");
    expect(css.at(-1)).not.toHaveProperty("themes");
    await type("Text color", "#00ff00");
    expect(css.at(-1)).toMatchObject({ changes: [{ prop: "color" }], themes: ["dark"] });
    cleanup();
    const tailwind = await mount(styles, { tag: "h1", dark: true, styling: "Tailwind v4" });
    await type("Text color", "#00ff00");
    expect(tailwind.at(-1)).toMatchObject({ states: ["dark"] });
  });
});
