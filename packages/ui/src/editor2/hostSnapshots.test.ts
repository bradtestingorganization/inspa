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
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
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
    expect(u.searchParams.get("cache")).toBeNull();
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
    expect(new URL(snaps.get("b") ?? "", "http://x").searchParams.get("cache")).toBeNull();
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
});
