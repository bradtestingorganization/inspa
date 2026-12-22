import { createDocStore } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDoc } from "../canvasModel.js";
import { ignoreFrameWindow } from "../api/source-rev.js";
import { HOT_UPDATE_MESSAGE } from "../protocol.js";
import { docOf } from "./EditorHost.js";
import { BOOT_MS, createDaemonSnapshots, RELOAD_TILE_DELAY_MS } from "./hostSnapshots.js";

const WS = {
  schemaVersion: 2,
  screens: [
    { id: "a", route: "/a", label: "A", viewport: "desktop", x: 0, y: 0, w: 1000, h: 600 },
    { id: "b", route: "/b", label: "B", viewport: "desktop", x: 1200, y: 0, w: 1000, h: 600 },
  ],
} as unknown as WorkspaceDoc;

/** Two app frames' windows: what `MessageEvent.source` is for a message from each. */
function frameWindow(): Window {
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  return iframe.contentWindow as Window;
}

function post(type: string, source: Window | null) {
  globalThis.dispatchEvent(new MessageEvent("message", { data: { type }, source }));
  vi.advanceTimersByTime(RELOAD_TILE_DELAY_MS + 1);
}

const vOf = (url: string | null) => new URL(url ?? "", "http://x").searchParams.get("v");

describe("the daemon's tiles: what bumps their key (#1925, E03 SH-6)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => undefined)),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("a frame's first inspa:ready is its first load: v stays s-0, and once the frames are quiet each tile is asked once more without cache=only", () => {
    const doc = createDocStore(docOf(WS, "http://127.0.0.1:5173"));
    const snaps = createDaemonSnapshots(doc);
    const asked = vi.fn();
    snaps.subscribe(asked);
    expect(new URL(snaps.get("a") ?? "", "http://x").searchParams.get("cache")).toBe("only");
    const [a, b] = [frameWindow(), frameWindow()];
    globalThis.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:ready" }, source: a }));
    vi.advanceTimersByTime(RELOAD_TILE_DELAY_MS / 2);
    globalThis.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:ready" }, source: b }));
    vi.advanceTimersByTime(RELOAD_TILE_DELAY_MS / 2);
    expect(asked).not.toHaveBeenCalled(); // debounced: b's ready restarted the wait
    vi.advanceTimersByTime(RELOAD_TILE_DELAY_MS / 2 + 1);
    expect(asked.mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
    const u = new URL(snaps.get("a") ?? "", "http://x");
    expect(u.searchParams.get("v")).toBe("s-0");
    vi.advanceTimersByTime(BOOT_MS);
    expect(asked).toHaveBeenCalledTimes(2); // the boot window already ended: BOOT_MS asks nothing more
    snaps.dispose();
  });

  it("with no frame saying ready, the boot window still ends at BOOT_MS", () => {
    const doc = createDocStore(docOf(WS, "http://127.0.0.1:5173"));
    const snaps = createDaemonSnapshots(doc);
    const asked = vi.fn();
    snaps.subscribe(asked);
    vi.advanceTimersByTime(BOOT_MS - 1);
    expect(asked).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(asked).toHaveBeenCalledTimes(2);
    snaps.dispose();
  });

  it("a second inspa:ready from the same frame is a reload: v moves on and every tile is asked again", () => {
    const doc = createDocStore(docOf(WS, "http://127.0.0.1:5173"));
    const snaps = createDaemonSnapshots(doc);
    const asked = vi.fn();
    snaps.subscribe(asked);
    const a = frameWindow();
    post("inspa:ready", a);
    asked.mockClear(); // the boot window's end (tested above)
    post("inspa:ready", a);
    expect(vOf(snaps.get("a"))).toBe("s-1");
    expect(asked.mock.calls.map(([id]) => id)).toEqual(["a", "b"]);
    snaps.dispose();
  });

  it("a hot update always bumps, even before any frame said ready", () => {
    const doc = createDocStore(docOf(WS, "http://127.0.0.1:5173"));
    const snaps = createDaemonSnapshots(doc);
    post(HOT_UPDATE_MESSAGE, frameWindow());
    expect(vOf(snaps.get("b"))).toBe("s-1");
    snaps.dispose();
  });

  it("a message with no source window: its first ready is a load too, the next one a reload", () => {
    const doc = createDocStore(docOf(WS, "http://127.0.0.1:5173"));
    const snaps = createDaemonSnapshots(doc);
    post("inspa:ready", null);
    expect(vOf(snaps.get("a"))).toBe("s-0");
    post("inspa:ready", null);
    expect(vOf(snaps.get("a"))).toBe("s-1");
    snaps.dispose();
  });

  it("ignores messages that are not about the app loading code", () => {
    const doc = createDocStore(docOf(WS, "http://127.0.0.1:5173"));
    const snaps = createDaemonSnapshots(doc);
    const a = frameWindow();
    post("inspa:ready", a);
    post("inspa:selection", a);
    expect(vOf(snaps.get("a"))).toBe("s-0");
    snaps.dispose();
  });

  it("the hidden page-scan frame's readies and hot updates bump nothing and do not end the boot window", () => {
    const doc = createDocStore(docOf(WS, "http://127.0.0.1:5173"));
    const snaps = createDaemonSnapshots(doc);
    const asked = vi.fn();
    snaps.subscribe(asked);
    const scan = frameWindow();
    const undo = ignoreFrameWindow(scan);
    for (let i = 0; i < 4; i++) post("inspa:ready", scan); // one per page it scans
    post(HOT_UPDATE_MESSAGE, scan);
    expect(asked).not.toHaveBeenCalled();
    const u = new URL(snaps.get("a") ?? "", "http://x");
    expect(u.searchParams.get("v")).toBe("s-0");
    expect(u.searchParams.get("cache")).toBe("only");
    undo();
    snaps.dispose();
  });

  it("waits for at most two shots at a time, only of tiles on show, and an <img> gets the URL of a taken one", async () => {
    const answers: (() => void)[] = [];
    const asked = vi.fn((_url: string) => new Promise((done) => answers.push(() => done({ arrayBuffer: async () => new ArrayBuffer(0) }))));
    vi.stubGlobal("fetch", asked);
    const screens = ["a", "b", "c", "d"].map((id, i) => ({ id, route: `/${id}`, label: id, viewport: "desktop", x: i * 1200, y: 0, w: 1000, h: 600 }));
    const snaps = createDaemonSnapshots(createDocStore(docOf({ schemaVersion: 2, screens } as unknown as WorkspaceDoc, "http://127.0.0.1:5173")));
    const tiles = new Map(["a", "b", "c"].map((id) => [id, document.body.appendChild(new Image())]));
    const draw = (id: string) => tiles.get(id)?.setAttribute("src", snaps.get(id) ?? "");
    for (const id of tiles.keys()) draw(id);
    snaps.subscribe(draw);
    const cacheOnly = (id: string) => new URL(snaps.get(id) ?? "", "http://x").searchParams.get("cache") === "only";
    const routes = () => asked.mock.calls.map(([url]) => new URL(url, "http://x").searchParams.get("route"));
    vi.advanceTimersByTime(BOOT_MS);
    expect(routes()).toEqual(["/a", "/b"]);
    expect(["a", "b", "c"].map(cacheOnly)).toEqual([true, true, true]);
    answers[0]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(routes()).toEqual(["/a", "/b", "/c"]);
    expect(cacheOnly("a")).toBe(false);
    answers[1]!();
    answers[2]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(routes()).toHaveLength(3); // d's tile is not on show
    // An edit: the old picture stays until the new one is taken.
    post(HOT_UPDATE_MESSAGE, frameWindow());
    expect(vOf(snaps.get("a"))).toBe("s-0");
    answers[3]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(vOf(snaps.get("a"))).toBe("s-1");
    snaps.dispose();
  });
});
