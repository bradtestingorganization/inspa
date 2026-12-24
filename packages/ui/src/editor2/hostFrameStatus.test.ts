// The new editor's frame status, host side (FR-8, master doc › E04 Frames): the daemon's `GET /api/frames/status`
// answer as frame facts (a snapshot's `takenAt` is the fact's `at`, unreadable entries stay live), and the feed that
// keeps the facts store's statuses and build in step, also after the layout feed rewrites every frame as live.
import { renderHook, waitFor } from "@testing-library/react";
import { createFramesStore, createSessionStore, type FrameFacts } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import {
  appWithBuild,
  frameIdOfWindow,
  frameUpdatesMessage,
  readStatus,
  statusFact,
  useHostBuildState,
  useHostFrameStatus,
  useHostFrameUpdates,
  withStatuses,
} from "./hostFrameStatus.js";

const FACTS: FrameFacts = { states: [], current: null, viewport: 1280, theme: "system", status: { kind: "live" }, kind: "route" };

const ANSWER = {
  frames: [
    { frameId: "s1", status: { kind: "crashed", message: "TypeError: items is undefined", source: { file: "src/InvoiceTable.tsx", line: 42 }, stack: "at x" } },
    { frameId: "s2", status: { kind: "snapshot", reason: "app-stopped", takenAt: "2026-11-29T18:00:00.000Z" } },
    { frameId: "s3", status: { kind: "sign-in", from: "/settings", to: "/login" } },
    { frameId: "s4", status: { kind: "nonsense" } },
    { status: { kind: "crashed", message: "no id" } },
  ],
  build: { ok: false, message: "Unexpected token", source: { file: "src/App.tsx", line: 3 } },
};

describe("readStatus", () => {
  it("reads each listed frame's status and the build", () => {
    const r = readStatus(ANSWER);
    expect(r.statuses).toEqual({
      s1: { kind: "crashed", message: "TypeError: items is undefined", source: { file: "src/InvoiceTable.tsx", line: 42 }, stack: "at x" },
      s2: { kind: "snapshot", reason: "app-stopped", at: "2026-11-29T18:00:00.000Z" },
      s3: { kind: "sign-in", from: "/settings", to: "/login" },
    });
    expect(r.build).toEqual({ ok: false, message: "Unexpected token", source: { file: "src/App.tsx", line: 3 } });
  });

  it("a build that is fine, or an answer it can't read, is live and ok", () => {
    expect(readStatus({ frames: [], build: { ok: true } })).toEqual({ statuses: {}, build: { ok: true } });
    expect(readStatus(null)).toEqual({ statuses: {}, build: { ok: true } });
    expect(readStatus({ frames: "x", build: { ok: false } })).toEqual({ statuses: {}, build: { ok: true } });
  });

  it("a crash with no message is not a crash", () => {
    expect(statusFact({ kind: "crashed", message: "" })).toBeNull();
    expect(statusFact({ kind: "loading" })).toEqual({ kind: "loading" });
  });
});

describe("withStatuses", () => {
  it("sets listed frames' statuses, the rest live, and keeps the object when nothing changes", () => {
    const frames = { s1: FACTS, s2: FACTS };
    const next = withStatuses(frames, { s1: { kind: "sign-in" } });
    expect(next.s1!.status).toEqual({ kind: "sign-in" });
    expect(next.s2).toBe(FACTS);
    expect(withStatuses(next, { s1: { kind: "sign-in" } })).toBe(next);
    expect(withStatuses(next, {}).s1!.status).toEqual({ kind: "live" });
  });
});

describe("useHostFrameStatus", () => {
  it("feeds the store on connect and puts the statuses back after the layout feed rewrites the frames", async () => {
    const store = createFramesStore({ frames: { s1: FACTS, s2: FACTS } });
    const read = () => Promise.resolve(ANSWER);
    const { unmount } = renderHook(() => useHostFrameStatus(store, read, 60_000));
    await waitFor(() => expect(store.getState().frames.s1!.status.kind).toBe("crashed"));
    expect(store.getState().frames.s2!.status).toMatchObject({ kind: "snapshot", at: "2026-11-29T18:00:00.000Z" });
    expect(store.getState().build.ok).toBe(false);
    // hostFrames.ts's layout feed: every frame live again.
    store.getState().mirror({ frames: { s1: FACTS, s2: { ...FACTS, viewport: 768 } } });
    expect(store.getState().frames.s1!.status.kind).toBe("crashed");
    expect(store.getState().frames.s2!.viewport).toBe(768);
    expect(store.getState().frames.s2!.status.kind).toBe("snapshot");
    unmount();
  });

  it("tells of a broken build only when it is still broken after the agent is done", async () => {
    const store = createFramesStore({ frames: { s1: FACTS } });
    let working = true;
    let reads = 0;
    const read = () => (reads++, Promise.resolve(ANSWER));
    const isWorking = () => working;
    const { unmount } = renderHook(() => useHostFrameStatus(store, read, 10, undefined, isWorking, 100));
    await waitFor(() => expect(reads).toBeGreaterThan(2));
    expect(store.getState().build.ok).toBe(true);
    working = false;
    await waitFor(() => expect(store.getState().build.ok).toBe(false));
    unmount();
  });

  it("says hello to a frame and keeps its crash when the page loads before the layout feed fills the store (#560)", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetchSpy);
    const holder = document.createElement("div");
    holder.dataset.frame = "s2";
    const iframe = document.createElement("iframe");
    holder.append(iframe);
    document.body.append(holder);
    const win = iframe.contentWindow!;
    const hello = vi.spyOn(win, "postMessage");
    // The store has no frames yet: hostFrames.ts hasn't mirrored the layout.
    const store = createFramesStore({ frames: {} });
    const { unmount } = renderHook(() => useHostFrameStatus(store, () => Promise.resolve({ frames: [], build: { ok: true } }), 60_000));
    try {
      window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:ready" }, source: win }));
      expect(hello).toHaveBeenCalledWith({ type: "inspa:hello", version: 1 }, "*");
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "inspa:frame-error", message: "TypeError: items is undefined", source: { file: "src/billing/InvoiceTable.tsx", line: 42 } },
          source: win,
        }),
      );
      await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith("/api/frames/status", expect.objectContaining({ method: "POST" })));
      // The layout feed arrives: the crash is on the frame.
      store.getState().mirror({ frames: { s1: FACTS, s2: FACTS } });
      await waitFor(() =>
        expect(store.getState().frames.s2!.status).toMatchObject({ kind: "crashed", message: "TypeError: items is undefined", source: { line: 42 } }),
      );
      expect(store.getState().frames.s1!.status.kind).toBe("live");
    } finally {
      unmount();
      holder.remove();
      vi.unstubAllGlobals();
    }
  });

  it("takes the crash off a page that loaded again, one the daemon remembers and one that is only a picture included", async () => {
    let crashed = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => ((crashed = false), Promise.resolve(new Response("{}")))),
    );
    const holder = document.createElement("div");
    holder.dataset.frame = "s1";
    const iframe = document.createElement("iframe");
    holder.append(iframe);
    document.body.append(holder);
    const store = createFramesStore({ frames: { s1: FACTS } });
    const read = () => Promise.resolve(crashed ? ANSWER : { frames: [], build: { ok: true } });
    let tell: (id: string) => void = () => undefined;
    const snapshots = { get: () => "blob:1", sound: () => true, subscribe: (l: (id: string) => void) => ((tell = l), () => undefined) };
    const kind = () => store.getState().frames.s1!.status.kind;
    const { unmount } = renderHook(() => useHostFrameStatus(store, read, 20, snapshots));
    try {
      // It loaded before the first answer came: the answer is from before the load.
      window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:ready" }, source: iframe.contentWindow }));
      await waitFor(() => expect(crashed).toBe(false));
      await new Promise((r) => setTimeout(r, 60));
      expect(kind()).toBe("live");
      for (const back of ["inspa:frame-shown", "picture"]) {
        window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:frame-error", message: "TypeError: x" }, source: iframe.contentWindow }));
        expect(kind()).toBe("crashed");
        crashed = false;
        if (back === "picture") {
          tell("s1");
          expect(kind()).toBe("crashed"); // it runs: it says so itself
          iframe.remove();
          tell("s1");
        } else window.dispatchEvent(new MessageEvent("message", { data: { type: back }, source: iframe.contentWindow }));
        expect(kind()).toBe("live");
      }
    } finally {
      unmount();
      holder.remove();
      vi.unstubAllGlobals();
    }
  });

  it("keeps the last good picture over a page that broke in the middle of a change, and tells the crash if it stays", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}"))),
    );
    const holder = document.createElement("div");
    holder.dataset.frame = "s1";
    const iframe = document.createElement("iframe");
    holder.append(iframe);
    document.body.append(holder);
    const store = createFramesStore({ frames: { s1: FACTS } });
    const snapshots = { get: () => "blob:1", good: () => "blob:1", subscribe: () => () => undefined };
    const read = () => new Promise<unknown>(() => undefined);
    const say = (data: object) => window.dispatchEvent(new MessageEvent("message", { data, source: iframe.contentWindow }));
    const s1 = () => store.getState().frames.s1!;
    const { unmount } = renderHook(() => useHostFrameStatus(store, read, 60_000, snapshots, undefined, 400));
    try {
      say({ type: "inspa:frame-gone", afterUpdate: true });
      expect(s1()).toMatchObject({ cover: "updating", status: { kind: "live" } });
      say({ type: "inspa:frame-error", message: "TypeError: x" });
      expect(s1()).toMatchObject({ cover: "updating", status: { kind: "live" } });
      // The layout feed rewrites the facts: the cover stays.
      store.getState().mirror({ frames: { s1: FACTS } });
      expect(s1().cover).toBe("updating");
      await waitFor(() => expect(s1().status.kind).toBe("crashed"));
      expect(s1().cover).toBeUndefined();
      // A page that crashes with no change behind it says so at once.
      say({ type: "inspa:frame-shown" });
      expect(s1().status.kind).toBe("live");
      say({ type: "inspa:frame-error", message: "TypeError: y" });
      expect(s1().status.kind).toBe("crashed");
    } finally {
      unmount();
      holder.remove();
      vi.unstubAllGlobals();
    }
  });

  it("finds a frame by its iframe's window, and no frame for a window that isn't in one", () => {
    const holder = document.createElement("div");
    holder.dataset.frame = "s1";
    const mine = document.createElement("iframe");
    holder.append(mine);
    const other = document.createElement("iframe");
    document.body.append(holder, other);
    expect(frameIdOfWindow(document, mine.contentWindow!)).toBe("s1");
    expect(frameIdOfWindow(document, other.contentWindow!)).toBeNull();
    holder.remove();
    other.remove();
  });

  it("reads again on its interval, so a fixed build clears", async () => {
    const store = createFramesStore({ frames: { s1: FACTS } });
    let fixed = false;
    let reads = 0;
    const read = () => (reads++, Promise.resolve(fixed ? { frames: [], build: { ok: true } } : ANSWER));
    const { unmount } = renderHook(() => useHostFrameStatus(store, read, 20));
    await waitFor(() => expect(store.getState().build.ok).toBe(false));
    fixed = true;
    await waitFor(() => expect(store.getState().build.ok).toBe(true));
    expect(reads).toBeGreaterThan(1);
    expect(store.getState().frames.s1!.status.kind).toBe("live");
    unmount();
  });
});

describe("frameUpdates from /api/config (FR-8, #560)", () => {
  const cfg = {
    root: "/p",
    frameUpdates: { via: "redeploy", preview: "https://preview.example", message: "Your edits show after the preview is deployed again." },
  };

  it("reads only the message, and nothing for a normal dev server or a malformed field", () => {
    expect(frameUpdatesMessage(cfg)).toBe("Your edits show after the preview is deployed again.");
    expect(frameUpdatesMessage({ root: "/p" })).toBeNull();
    expect(frameUpdatesMessage({ frameUpdates: { message: 3 } })).toBeNull();
    expect(frameUpdatesMessage({ frameUpdates: { message: "  " } })).toBeNull();
    expect(frameUpdatesMessage(null)).toBeNull();
  });

  it("puts the message on the facts store once the config is read", async () => {
    const store = createFramesStore();
    renderHook(() => useHostFrameUpdates(store, () => Promise.resolve(cfg)));
    await waitFor(() => expect(store.getState().updates).toBe("Your edits show after the preview is deployed again."));
  });
});

// #1728: the island's pill says Build broken, not Running, while the build is broken, and Running again once it builds.
describe("the app state follows the build (SH-10, #1728)", () => {
  const broken = { ok: false as const, message: "TypeError: x" };
  it("a broken build turns running or reloading into broken, and a fixed one turns broken back into running", () => {
    expect(appWithBuild({ state: "running", url: "http://a/" }, broken).state).toBe("broken");
    expect(appWithBuild({ state: "reloading", url: "http://a/" }, broken).state).toBe("broken");
    expect(appWithBuild({ state: "broken", url: "http://a/" }, { ok: true }).state).toBe("running");
    expect(appWithBuild({ state: "broken", url: "http://a/" }, { ok: true }).url).toBe("http://a/");
  });
  it("a state that says more than the build stays, and nothing changes returns the same object", () => {
    for (const state of ["starting", "stopped", "preview", "none", "relay-lost"] as const) {
      const app = { state, url: null };
      expect(appWithBuild(app, broken)).toBe(app);
    }
    const running = { state: "running" as const, url: null };
    expect(appWithBuild(running, { ok: true })).toBe(running);
  });
  it("keeps the session in step, also when something rewrites the app back to running", () => {
    const frames = createFramesStore();
    const session = createSessionStore();
    session.getState().mirror({ app: { state: "running", url: "http://a/" } });
    const { unmount } = renderHook(() => useHostBuildState(frames, session));
    expect(session.getState().app.state).toBe("running");
    frames.getState().mirror({ build: broken });
    expect(session.getState().app.state).toBe("broken");
    // The config read (or a restart) writes running again: the build still wins.
    session.getState().mirror({ app: { state: "running", url: "http://a/" } });
    expect(session.getState().app.state).toBe("broken");
    frames.getState().mirror({ build: { ok: true } });
    expect(session.getState().app.state).toBe("running");
    unmount();
  });
});
