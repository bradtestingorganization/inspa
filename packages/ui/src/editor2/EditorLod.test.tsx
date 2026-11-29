// The new editor's level of detail (#407, master doc › E03 Canvas, SH-3) rendered in React: blocks with the screen's
// name below 15%, snapshot tiles from 15 to 40%, live frames from 40%, the snapshot held under a live frame until the
// app has loaded, a skeleton only after 300 ms when there is no snapshot, and a pan that changes no tier renders
// nothing. jsdom has no layout, so the canvas is given a 1440 × 900 size here.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  CROSSFADE_MS,
  createDocStore,
  createFakeSnapshotSource,
  createSessionStore,
  createViewStore,
  Editor,
  NO_SNAPSHOTS,
  SKELETON_MS,
  type Frame,
  type SnapshotSource,
} from "@inspa/editor";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { snapshotsFor } from "./EditorHost.js";

const VW = 1440;
const VH = 900;

beforeEach(() => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(VW);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(VH);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Twelve 640 × 400 screens in rows of four, 160 px apart, and a draft. */
const FRAMES: Frame[] = [
  ...Array.from({ length: 12 }, (_, i) => ({
    id: `s${i}`,
    name: `Screen ${i}`,
    route: `/s${i}`,
    x: (i % 4) * 800,
    y: Math.floor(i / 4) * 560,
    w: 640,
    h: 400,
    src: `http://localhost:5173/s${i}`,
  })),
  { id: "d1", name: "Empty idea", route: "", x: 0, y: 1800, w: 640, h: 400, src: null, draft: true },
];

const at = (zoom: number, cx: number, cy: number) => ({ zoom, x: VW / 2 - cx * zoom, y: VH / 2 - cy * zoom });

function mount(camera: { x: number; y: number; zoom: number }, snapshots: SnapshotSource = createFakeSnapshotSource()) {
  const view = createViewStore({ reducedMotion: false, placed: true, camera });
  const doc = createDocStore({ frames: FRAMES, loaded: true });
  const onRender = vi.fn();
  render(
    <Profiler id="editor" onRender={onRender}>
      <Editor session={createSessionStore()} doc={doc} view={view} snapshots={snapshots} />
    </Profiler>,
  );
  return { view, doc, onRender };
}

const body = (id: string) => document.querySelector(`[data-frame="${id}"] [data-testid=editor-frame-body]`) as HTMLElement;
const nextFrame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => r())));

describe("level of detail (SH-3)", () => {
  it("below 15%: every frame is a white block with its screen's name; nothing is live", () => {
    mount(at(0.1, 1500, 700));
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
    expect(screen.getAllByTestId("editor-frame-block").map((b) => b.textContent)).toEqual([...FRAMES.map((f) => f.name)]);
    expect(screen.queryAllByTestId("editor-snapshot")).toHaveLength(0);
    // The zoom's tier is on the canvas, for the CSS that hides the headers below 15%.
    expect(screen.getByTestId("editor-canvas").dataset.lod).toBe("block");
  });

  it("15 to 40%: every screen shows its snapshot tile, the draft its own sheet; nothing is live", () => {
    mount(at(0.25, 1500, 700));
    expect(document.querySelectorAll("iframe")).toHaveLength(0);
    expect(screen.getAllByTestId("editor-snapshot")).toHaveLength(12);
    expect(body("d1").dataset.detail).toBe("snapshot");
    expect(body("d1").classList.contains("ed-draft")).toBe(true);
    expect(screen.getByTestId("editor-canvas").dataset.lod).toBe("snapshot");
  });

  it("with no snapshot source, a screen off the live budget is a block (the draft keeps its sheet)", () => {
    mount(at(0.25, 1500, 700), NO_SNAPSHOTS);
    expect(screen.getAllByTestId("editor-frame-block")).toHaveLength(12);
    expect(body("d1").dataset.detail).toBe("snapshot");
  });

  it("from 40%: the frames in reach are live iframes, never more than 8", () => {
    mount(at(0.5, 1500, 700));
    const frames = document.querySelectorAll("iframe");
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.length).toBeLessThanOrEqual(8);
    expect(body("s5").dataset.detail).toBe("live");
    expect(body("s5").querySelector("iframe")?.getAttribute("src")).toBe("http://localhost:5173/s5");
    expect(body("d1").querySelector("iframe")).toBeNull();
  });

  it("the snapshot stays under a live frame, which is hidden until its app has loaded", () => {
    mount(at(1, 320, 200));
    const b = body("s0");
    const iframe = b.querySelector("iframe")!;
    expect(b.querySelector("[data-testid=editor-snapshot]")).not.toBeNull();
    expect(iframe.hasAttribute("data-loaded")).toBe(false);
    fireEvent.load(iframe);
    expect(iframe.hasAttribute("data-loaded")).toBe(true);
    expect(b.querySelector("[data-testid=editor-snapshot]")).not.toBeNull();
    // With a snapshot to hold the frame there is never a skeleton.
    expect(b.querySelector("[data-testid=editor-frame-skeleton]")).toBeNull();
  });

  it("with no snapshot, a loading frame shows a skeleton only after 300 ms, gone once the app has faded in", () => {
    // The frame's own clock, not the machine's (#322): on real timers a loaded runner can let 300 ms pass before the
    // "not yet at 200 ms" look. Only setTimeout is faked, so the canvas's requestAnimationFrame stays real.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mount(at(1, 320, 200), NO_SNAPSHOTS);
    const skeleton = () => body("s0").querySelector("[data-testid=editor-frame-skeleton]");
    const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
    expect(skeleton()).toBeNull();
    advance(SKELETON_MS - 1);
    expect(skeleton()).toBeNull(); // a load under 300 ms shows none
    advance(1);
    expect(skeleton()).not.toBeNull();
    fireEvent.load(body("s0").querySelector("iframe")!);
    // Still under the app while it fades in, then gone.
    expect(skeleton()).not.toBeNull();
    advance(CROSSFADE_MS - 1);
    expect(skeleton()).not.toBeNull();
    advance(1);
    expect(skeleton()).toBeNull();
  });

  it("tiers follow the camera subscription: a pan that changes no tier renders nothing in React", async () => {
    const { view, onRender } = mount(at(0.25, 1500, 700));
    onRender.mockClear();
    for (let i = 1; i <= 10; i++) act(() => view.getState().setCamera(at(0.25, 1500 + i * 10, 700)));
    await nextFrame();
    expect(onRender).not.toHaveBeenCalled();
    // Crossing 40% renders, and the frames go live.
    act(() => view.getState().setCamera(at(0.5, 1500, 700)));
    await nextFrame();
    expect(onRender).toHaveBeenCalled();
    expect(screen.getByTestId("editor-canvas").dataset.lod).toBe("live");
    expect(document.querySelectorAll("iframe").length).toBeGreaterThan(0);
  });

  it("a hot reload's new tile replaces the old one in the frame", () => {
    const snaps = createFakeSnapshotSource();
    mount(at(0.25, 1500, 700), snaps);
    const img = body("s3").querySelector("img")!;
    const before = img.getAttribute("src");
    act(() => snaps.refresh("s3"));
    expect(body("s3").querySelector("img")!.getAttribute("src")).not.toBe(before);
  });
});

describe("snapshotsFor (the host's source)", () => {
  it("none by default; ?snapshots=fake paints fake tiles", () => {
    expect(snapshotsFor("?editor=2")).toBe(NO_SNAPSHOTS);
    expect(snapshotsFor("?editor=2&snapshots=fake").get("s1")).toMatch(/^data:image\/svg\+xml/);
  });
});
