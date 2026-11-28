/** Ink v8 §12.14: the tab's presence room: people come and go, where you are is sent once per change, `off` retries. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { byRoute, createPresenceRoom } from "./usePresence.js";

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

afterEach(() => vi.useRealTimers());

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
    FakeES.last!.emit("hello", { relay: "r1", you: { id: "me", name: "Sam", color: "#000" }, members: [{ id: "p1", name: "Maya", color: "#111", cursor: null, view: { url: "/" } }], project: "acme/shop", workspace: "acme" });
    expect(room.get().peers.map((p) => p.name)).toEqual(["Maya"]);
    expect(posts).toEqual([{ relay: "r1", view: { url: "/pricing", scrollX: 0, scrollY: 0 }, focus: { src: "a.tsx:1:1", label: "<Card>" } }]);
    room.where("/pricing", { src: "a.tsx:1:1", label: "<Card>" });
    expect(posts).toHaveLength(1);
    room.where("/", null);
    expect(posts[1]).toEqual({ relay: "r1", view: { url: "/", scrollX: 0, scrollY: 0 }, cursor: null, focus: null });
    FakeES.last!.emit("join", { member: { id: "p2", name: "Dev", color: "#222", cursor: { x: 1, y: 2 }, view: { url: "/" } } });
    expect(byRoute(room.get().peers).get("/")!.map((p) => p.name)).toEqual(["Maya", "Dev"]);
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
