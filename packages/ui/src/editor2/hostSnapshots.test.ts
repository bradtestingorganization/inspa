import { createDocStore, createFramesStore } from "@inspa/editor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDoc } from "../canvasModel.js";
import { ignoreFrameWindow } from "../api/source-rev.js";
import { HOT_UPDATE_MESSAGE } from "../protocol.js";
import { docOf } from "./EditorHost.js";
import { createDaemonSnapshots as create, MAX_ASKED, MAX_TRIES, RELOAD_TILE_DELAY_MS, RETRY_MS } from "./hostSnapshots.js";

const layout = (...routes: string[]) =>
  docOf(
    { schemaVersion: 2, screens: routes.map((route, i) => ({ id: `f${i}`, route, viewport: "desktop", x: i * 1400, y: 0, w: 1280, h: 800 })) } as WorkspaceDoc,
    "http://127.0.0.1:5173",
  );
/** Closed after each test: one left open hears the next test's messages, and asks for pictures there. */
const open: ReturnType<typeof create>[] = [];
const createDaemonSnapshots: typeof create = (...args) => {
  const snaps = create(...args);
  open.push(snaps);
  return snaps;
};
const flush = () => vi.advanceTimersByTimeAsync(0);

/** The daemon, answering each shot only when told to. */
let asked: { q: URLSearchParams; answer: (status?: number, note?: string, theme?: string) => void; signal?: AbortSignal }[] = [];
const routes = () => asked.map((a) => a.q.get("route"));

/** An app frame's window: what `MessageEvent.source` is for a message from it. */
function frameWindow(): Window {
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  return iframe.contentWindow as Window;
}
async function post(type: string, source: Window | null) {
  globalThis.dispatchEvent(new MessageEvent("message", { data: { type }, source }));
  await vi.advanceTimersByTimeAsync(RELOAD_TILE_DELAY_MS + 1);
}

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  let n = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (url: string, init?: RequestInit) =>
        new Promise((resolve) => {
          // The files of this suite share one window: something else in it may ask the daemon for other things.
          if (!url.includes("/api/canvas/shot")) return;
          asked.push({
            q: new URL(url, "http://x").searchParams,
            answer: (status = 200, note, theme) =>
              resolve(new Response("png", { status, headers: { ...(note ? { "x-inspa-picture": note } : {}), ...(theme ? { "x-inspa-theme": theme } : {}) } })),
            ...(init?.signal ? { signal: init.signal } : {}),
          });
        }),
    ),
  );
  URL.createObjectURL = vi.fn(() => `blob:${++n}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  for (const snaps of open.splice(0)) snaps.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("the frames' pictures", () => {
  it("a version's picture is of its own copy of the app; the page as it is now is the app's", () => {
    const doc = createDocStore(layout("/plans"));
    const [f] = doc.getState().frames;
    doc.getState().mirror({ frames: ["option-now", "option-louder-a", "option-louder-b~1"].map((id) => ({ ...f!, id })) });
    createDaemonSnapshots(doc).subscribe(() => undefined);
    expect(asked.map((a) => a.q.get("option"))).toEqual([null, "louder-a", "louder-b"]);
  });

  it("asks for a few at a time in page order, and hands each out once it is here", async () => {
    const snaps = createDaemonSnapshots(createDocStore(layout("/0", "/1", "/2", "/3", "/4", "/5", "/x/:id")));
    const told = vi.fn();
    snaps.subscribe(told);
    expect(routes()).toEqual(["/0", "/1", "/2"]);
    expect(asked).toHaveLength(MAX_ASKED);
    expect(snaps.get("f1")).toBeNull();
    asked[1]!.answer();
    await flush();
    expect(told).toHaveBeenCalledWith("f1");
    expect(snaps.get("f1")).toBe("blob:1");
    expect(routes()).toEqual(["/0", "/1", "/2", "/3"]);
    for (let i = 0; i < 6; i++) {
      asked[i]?.answer();
      await flush();
    }
    expect(routes()).toHaveLength(6); // never the route with no example
    snaps.dispose();
  });

  it("says when a page ran into an error, and stops once its picture shows it well", async () => {
    const snaps = createDaemonSnapshots(createDocStore(layout("/broken")));
    snaps.subscribe(() => undefined);
    asked[0]!.answer(200, "crashed");
    await flush();
    expect([snaps.crashed?.("f0"), snaps.get("f0") !== null]).toEqual([true, true]);
    snaps.refresh();
    await vi.advanceTimersByTimeAsync(RELOAD_TILE_DELAY_MS);
    asked[1]!.answer();
    await flush();
    expect(snaps.crashed?.("f0")).toBe(false);
    snaps.dispose();
  });

  it("asks again for a page that was empty or still loading, and says when the app has no such page", async () => {
    const snaps = createDaemonSnapshots(createDocStore(layout("/empty", "/slow", "/gone")));
    snaps.subscribe(() => undefined);
    asked[0]!.answer(200, "blank");
    asked[1]!.answer(200, "busy");
    asked[2]!.answer(200, "missing");
    await flush();
    expect(["f0", "f1", "f2"].map((id) => snaps.get(id) !== null)).toEqual([false, true, true]);
    expect(["f0", "f1", "f2"].map((id) => snaps.missing?.(id))).toEqual([false, false, true]);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(routes().slice(3)).toEqual(["/empty", "/slow"]);
    asked[3]!.answer();
    asked[4]!.answer();
    await flush();
    expect(["f0", "f1", "f2"].map((id) => snaps.sound?.(id))).toEqual([true, true, false]);
    await vi.advanceTimersByTimeAsync(RETRY_MS);
    expect(asked).toHaveLength(5);
    snaps.dispose();
  });

  it("keeps the last good picture while a page is broken in the middle of a change, and shows the broken one if it stays", async () => {
    let working = true;
    const snaps = createDaemonSnapshots(createDocStore(layout("/a")), undefined, "", () => working);
    snaps.subscribe(() => undefined);
    asked[0]!.answer();
    await flush();
    const first = snaps.get("f0");
    expect(snaps.good!("f0")).toBe(first);
    snaps.refresh();
    await vi.advanceTimersByTimeAsync(RELOAD_TILE_DELAY_MS);
    for (let i = 1; i <= MAX_TRIES + 2; i++) {
      asked[i]!.answer(200, "crashed");
      await vi.advanceTimersByTimeAsync(RETRY_MS * 3);
      expect(snaps.get("f0")).toBe(first);
    }
    working = false;
    for (let i = asked.length - 1; asked[i]; i++) {
      asked[i]!.answer(200, "crashed");
      await vi.advanceTimersByTimeAsync(RETRY_MS);
    }
    expect(snaps.get("f0")).not.toBe(first);
    expect(snaps.good!("f0")).toBe(first);
    expect(snaps.sound!("f0")).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(first);
    snaps.refresh();
    await vi.advanceTimersByTimeAsync(RELOAD_TILE_DELAY_MS);
    asked.at(-1)!.answer();
    await flush();
    expect(snaps.good!("f0")).toBe(snaps.get("f0"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(first);
    snaps.dispose();
  });

  it("stops asking for a page that left the canvas", () => {
    const doc = createDocStore(layout("/a", "/b"));
    createDaemonSnapshots(doc).subscribe(() => undefined);
    doc.getState().mirror({ frames: doc.getState().frames.slice(0, 1) });
    expect(asked.map((a) => a.signal?.aborted)).toEqual([false, true]);
  });

  it("tries a failed picture again, then says it has none", async () => {
    const snaps = createDaemonSnapshots(createDocStore(layout("/a")));
    snaps.subscribe(() => undefined);
    for (let i = 0; i < MAX_TRIES; i++) {
      expect(asked).toHaveLength(i + 1);
      expect(snaps.failed!("f0")).toBe(false);
      asked[i]!.answer(503);
      await vi.advanceTimersByTimeAsync(RETRY_MS);
    }
    expect(asked).toHaveLength(MAX_TRIES);
    expect(snaps.failed!("f0")).toBe(true);
    snaps.dispose();
  });

  it("asks for the pages not asked for yet before one that failed", async () => {
    createDaemonSnapshots(createDocStore(layout("/0", "/1", "/2", "/3", "/4", "/5"))).subscribe(() => undefined);
    asked[0]!.answer(200, "blank");
    await vi.advanceTimersByTimeAsync(RETRY_MS + 1);
    expect(routes()).toEqual(["/0", "/1", "/2", "/3"]);
    for (const i of [1, 2, 3]) {
      asked[i]!.answer();
      await flush();
    }
    expect(routes()).toEqual(["/0", "/1", "/2", "/3", "/4", "/5", "/0"]);
  });

  it("keeps the old picture until the new one is in, and lets go of a removed frame's", async () => {
    const doc = createDocStore(layout("/a", "/b"));
    const snaps = createDaemonSnapshots(doc);
    snaps.subscribe(() => undefined);
    asked.forEach((a) => a.answer());
    await flush();
    await post(HOT_UPDATE_MESSAGE, frameWindow());
    expect(asked.slice(2).map((a) => a.q.get("v"))).toEqual(["s-1", "s-1"]);
    expect(snaps.get("f0")).toBe("blob:1");
    asked[2]!.answer();
    await flush();
    expect(snaps.get("f0")).toBe("blob:3");
    doc.getState().mirror({ frames: [] });
    expect(snaps.get("f0")).toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:1");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:3");
    snaps.dispose();
  });
});

describe("what asks for the pictures again (#1925, E03 SH-6)", () => {
  /** How many times the one frame's picture was asked for after `messages`. */
  async function asks(messages: () => Promise<void>) {
    const snaps = createDaemonSnapshots(createDocStore(layout("/a")));
    snaps.subscribe(() => undefined);
    asked[0]!.answer();
    await flush();
    await messages();
    snaps.dispose();
    return asked.length;
  }
  it("a frame's first inspa:ready is its first load, the second a reload", async () => {
    const a = frameWindow();
    expect(await asks(() => post("inspa:ready", a))).toBe(1);
    asked = [];
    expect(
      await asks(async () => {
        await post("inspa:ready", a);
        await post("inspa:ready", a);
      }),
    ).toBe(2);
  });
  it("the history moving does, once for a burst, with no live frame to report it", async () => {
    const snaps = createDaemonSnapshots(createDocStore(layout("/a")));
    snaps.subscribe(() => undefined);
    asked[0]!.answer();
    await flush();
    snaps.refresh();
    snaps.refresh();
    await vi.advanceTimersByTimeAsync(RELOAD_TILE_DELAY_MS + 1);
    expect(routes()).toEqual(["/a", "/a"]);
    snaps.dispose();
  });
  it("a hot update always does, even before any frame said ready", async () => {
    expect(await asks(() => post(HOT_UPDATE_MESSAGE, frameWindow()))).toBe(2);
  });
  it("a message with no source window: its first ready is a load too, the next one a reload", async () => {
    expect(
      await asks(async () => {
        await post("inspa:ready", null);
        expect(asked).toHaveLength(1);
        await post("inspa:ready", null);
      }),
    ).toBe(2);
  });
  it("not a message that is not about the app loading code, nor the hidden page-scan frame's", async () => {
    const a = frameWindow();
    const scan = frameWindow();
    const undo = ignoreFrameWindow(scan);
    expect(
      await asks(async () => {
        await post("inspa:ready", a);
        await post("inspa:selection", a);
        for (let i = 0; i < 4; i++) await post("inspa:ready", scan); // one per page it scans
        await post(HOT_UPDATE_MESSAGE, scan);
      }),
    ).toBe(1);
    undo();
  });
});

describe("the theme of the pictures", () => {
  const start = () => {
    const doc = createDocStore(layout("/a", "/b"));
    const frames = createFramesStore();
    const snaps = createDaemonSnapshots(doc, frames);
    snaps.subscribe(() => undefined);
    return frames;
  };
  const themes = () => asked.map((a) => [a.q.get("route"), a.q.get("theme")]);

  it("is the one picked for the whole app, for every page without its own", async () => {
    const frames = start();
    for (const a of asked) a.answer(200, undefined, "light");
    await flush();
    asked = [];
    frames.getState().mirror({ appTheme: "dark" });
    expect(themes()).toEqual([
      ["/a", "dark"],
      ["/b", "dark"],
    ]);
  });
  it("is the one a live page shows here, where the app comes up in another for the picture", async () => {
    const frames = start();
    for (const a of asked) a.answer(200, undefined, "light");
    await flush();
    asked = [];
    frames.getState().mirror({ shown: { f0: "dark" } });
    expect(themes()).toEqual([
      ["/a", "dark"],
      ["/b", "dark"],
    ]);
  });
  it("asks for nothing again while the live page and its picture agree, or the app has one look", async () => {
    const frames = start();
    asked[0]!.answer(200, undefined, "dark");
    asked[1]!.answer();
    await flush();
    asked = [];
    frames.getState().mirror({ shown: { f0: "dark" } });
    expect(themes()).toEqual([]);
  });
});
