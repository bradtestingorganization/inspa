// The composer's Go to rows with thumbnails (#609, master doc › E10 Composer CM-11: "places with thumbnails"), mounted
// in a real Editor under jsdom. A screen's thumbnail is its snapshot tile (SH-3), the same one the canvas draws, and it
// follows a refresh after a hot reload; a draft, or a screen with no tile yet, shows the kit's loading fill.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import {
  createDocStore,
  createFakeSnapshotSource,
  createSessionStore,
  createViewStore,
  Editor,
  NO_SNAPSHOTS,
  type Frame,
  type SnapshotSource,
} from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const INVOICES: Frame = { id: "inv", name: "Invoices", route: "/invoices", x: 100, y: 50, w: 640, h: 400, src: "http://localhost:5173/invoices" };
const DRAFT: Frame = { id: "inv-new", name: "Invoice wizard", route: "", x: 900, y: 50, w: 640, h: 400, src: null, draft: true };

beforeEach(() => {
  vi.stubGlobal("CSS", undefined);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1440);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(900);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } })),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount(snapshots: SnapshotSource) {
  const view = createViewStore({ reducedMotion: true, placed: true, camera: { x: 0, y: 0, zoom: 1 } });
  const doc = createDocStore({ frames: [INVOICES, DRAFT], loaded: true });
  render(<Editor session={createSessionStore({})} doc={doc} view={view} snapshots={snapshots} />);
}

/** Types in go-to mode (⌘P). */
async function type(text: string) {
  await act(async () => fireEvent.keyDown(document, { key: "p", code: "KeyP", metaKey: true }));
  const input = screen.getByTestId("composer-input") as HTMLTextAreaElement;
  await act(async () => fireEvent.focus(input));
  await act(async () => fireEvent.change(input, { target: { value: text } }));
}

const thumbOf = (frameId: string) => within(screen.getByTestId(`composer-row-place-${frameId}`)).getByTestId("composer-place-thumb");

describe("the composer's places with thumbnails (E10 CM-11)", () => {
  it("shows a screen's snapshot tile on its Go to row, and the loading fill for a draft", async () => {
    const tiles = createFakeSnapshotSource();
    mount(tiles);
    await type("invoice");
    const shot = thumbOf("inv");
    expect(shot.tagName).toBe("IMG");
    expect(shot.className).toBe("v-tn");
    expect(shot.getAttribute("src")).toBe(tiles.get("inv"));
    const draft = thumbOf("inv-new");
    expect(draft.tagName).toBe("SPAN");
    expect(draft.className).toBe("v-tn v-tn--loading");
  });

  it("re-shoots the thumbnail when the screen's tile refreshes after a hot reload", async () => {
    const tiles = createFakeSnapshotSource();
    mount(tiles);
    await type("invoice");
    const first = thumbOf("inv").getAttribute("src");
    await act(async () => tiles.refresh("inv"));
    const next = thumbOf("inv").getAttribute("src");
    expect(next).not.toBe(first);
    expect(next).toBe(tiles.get("inv"));
  });

  it("shows the loading fill until a screen has a tile, then the tile", async () => {
    const tiles = createFakeSnapshotSource({ paint: false });
    mount(tiles);
    await type("invoice");
    expect(thumbOf("inv").className).toBe("v-tn v-tn--loading");
    await act(async () => tiles.set("inv", "data:image/png;base64,AAAA"));
    expect(thumbOf("inv").getAttribute("src")).toBe("data:image/png;base64,AAAA");
  });

  it("keeps the row's words and route beside the thumbnail, with no snapshots at all", async () => {
    mount(NO_SNAPSHOTS);
    await type("invoices");
    const row = screen.getByTestId("composer-row-place-inv");
    expect(row.textContent).toContain("Go to Invoices");
    expect(row.textContent).toContain("/invoices");
    expect(thumbOf("inv").className).toBe("v-tn v-tn--loading");
  });
});
