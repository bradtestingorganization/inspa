/** Ink v8 §12.14: the tab's presence room: people come and go, where you are is sent once per change, `off` retries. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROTOCOL_VERSION, type UiToOverlayMessage } from "../protocol.js";
import type { MessageFrom } from "./dispatch.js";
import { byRoute, createPresenceRoom, peerSelections, usePresenceFrames, type Peer } from "./usePresence.js";

type Listener = (e: MessageEvent<string>) => void;
class FakeES {
  static last: FakeES | null = null;
  static opened = 0;
  readyState = 1;
  onerror: (() => void) | null = null;
  private ls = new Map<string, Listener[]>();
  constructor(readonly url: string) {
    FakeES.last = this;
    FakeES.opened += 1;
  }
  addEventListener(type: string, l: Listener) {
    this.ls.set(type, [...(this.ls.get(type) ?? []), l]);
  }
  emit(type: string, data: unknown) {
    for (const l of this.ls.get(type) ?? []) l(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
  close() {
    this.readyState = 2;
  }
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("presence room", () => {
  it("tracks the people, sends where you are only when it changes, and retries after off", async () => {
    vi.useFakeTimers();
    const posts: unknown[] = [];
    const room = createPresenceRoom({ EventSource: FakeES as unknown as typeof EventSource, post: async (b) => (posts.push(b), 200) });
    const changed = vi.fn();
    const stop = room.subscribe(changed);
    expect(FakeES.last!.url).toBe("/api/presence");
    room.where("/pricing", { src: "a.tsx:1:1", label: "<Card>" });
    expect(posts).toEqual([]); // not in the room yet
    FakeES.last!.emit("hello", {
      relay: "r1",
      you: { id: "me", name: "Sam", color: "#000" },
      members: [{ id: "p1", name: "Maya", color: "#111", cursor: null, view: { url: "/" } }],
      project: "acme/shop",
      workspace: "acme",
    });
    expect(room.get().peers.map((p) => p.name)).toEqual(["Maya"]);
    expect(posts).toEqual([{ relay: "r1", view: { url: "/pricing", scrollX: 0, scrollY: 0 }, focus: { src: "a.tsx:1:1", label: "<Card>" } }]);
    room.where("/pricing", { src: "a.tsx:1:1", label: "<Card>" });
    expect(posts).toHaveLength(1);
    room.where("/", null);
    expect(posts[1]).toEqual({ relay: "r1", view: { url: "/", scrollX: 0, scrollY: 0 }, cursor: null, focus: null });
    FakeES.last!.emit("join", { member: { id: "p2", name: "Dev", color: "#222", cursor: { x: 1, y: 2 }, view: { url: "/" } } });
    expect(
      byRoute(room.get().peers)
        .get("/")!
        .map((p) => p.name),
    ).toEqual(["Maya", "Dev"]);
    FakeES.last!.emit("leave", { id: "p1" });
    expect(room.get().peers.map((p) => p.name)).toEqual(["Dev"]);
    const opened = FakeES.opened;
    FakeES.last!.emit("off", { reason: "signed-out", message: "Sign in" });
    expect(room.get()).toMatchObject({ peers: [], you: null, off: { reason: "signed-out" } });
    vi.advanceTimersByTime(60_000);
    expect(FakeES.opened).toBe(opened + 1);
    expect(changed).toHaveBeenCalled();
    stop();
    expect(FakeES.last!.readyState).toBe(2);
  });
});

const maya: Peer = {
  id: "p1",
  name: "Maya",
  color: "#0e9f6e",
  cursor: null,
  view: { url: "/invoices", scrollX: 0, scrollY: 0 },
  focus: { src: "src/Pill.tsx:4:7", label: "<StatusPill>" },
};
const dev: Peer = {
  id: "p2",
  name: "Dev",
  color: "#0e7490",
  cursor: null,
  view: { url: "/", scrollX: 0, scrollY: 0 },
  focus: { src: "src/Nav.tsx:2:3", label: "<Nav>" },
};
const mayaSelection = { id: "p1", name: "Maya", color: "#0e9f6e", src: "src/Pill.tsx:4:7", label: "<StatusPill>" };

describe("teammates' selections (#175)", () => {
  it("lists the selections of the people on this screen, and none on the canvas", () => {
    const jo: Peer = { id: "p3", name: "Jo", color: "#7c3aed", cursor: null, view: { url: "/invoices", scrollX: 0, scrollY: 0 }, focus: null };
    expect(peerSelections([maya, dev, jo], "/invoices")).toEqual([mayaSelection]);
    expect(peerSelections([maya, dev], "/")).toEqual([{ id: "p2", name: "Dev", color: "#0e7490", src: "src/Nav.tsx:2:3", label: "<Nav>" }]);
    expect(peerSelections([maya, dev], null)).toEqual([]);
    // A focus from the room without a src is skipped; one without a label is sent without it.
    const odd: Peer[] = [
      { ...maya, focus: { src: "", label: "<X>" } },
      { ...dev, view: maya.view, focus: { src: "src/A.tsx:1:1" } as Peer["focus"] },
    ];
    expect(peerSelections(odd, "/invoices")).toEqual([{ id: "p2", name: "Dev", color: "#0e7490", src: "src/A.tsx:1:1" }]);
  });

  it("broadcasts inspa:peer-selections as people select, [] when nobody has, and re-sends it to a frame that loads", () => {
    const room = createPresenceRoom({ EventSource: FakeES as unknown as typeof EventSource, post: async () => 200 });
    const sent: UiToOverlayMessage[] = [];
    const toFrame: UiToOverlayMessage[] = [];
    const broadcast = (m: UiToOverlayMessage) => void sent.push(m);
    const sendTo = (_w: Window | null | undefined, m: UiToOverlayMessage) => void toFrame.push(m);
    const { result } = renderHook(() => usePresenceFrames({ route: "/invoices", focus: null, broadcast, sendTo, room }));
    const selectionsSent = () => sent.filter((m) => m.type === "inspa:peer-selections");
    const msg = (selections: unknown[]) => ({ type: "inspa:peer-selections", version: PROTOCOL_VERSION, selections });
    expect(selectionsSent()).toEqual([msg([])]);

    act(() =>
      FakeES.last!.emit("hello", { relay: "r1", you: { id: "me", name: "Sam", color: "#000" }, members: [maya, dev], project: "acme/shop", workspace: "acme" }),
    );
    expect(selectionsSent().at(-1)).toEqual(msg([mayaSelection]));
    const count = selectionsSent().length;
    // Maya moving her pointer does not re-send the same selections.
    act(() => FakeES.last!.emit("update", { member: { ...maya, cursor: { x: 3, y: 4 } } }));
    expect(selectionsSent()).toHaveLength(count);

    act(() => result.current.onFrameReady({ source: null } as unknown as MessageFrom));
    expect(toFrame.filter((m) => m.type === "inspa:peer-selections")).toEqual([msg([mayaSelection])]);

    // Maya clears her selection: the frame's list is cleared.
    act(() => FakeES.last!.emit("update", { member: { ...maya, focus: null } }));
    expect(selectionsSent().at(-1)).toEqual(msg([]));
  });
});
