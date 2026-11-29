import { describe, expect, it, vi } from "vitest";
import { createBridge, frameOrigin, type BridgeHost } from "./bridge.js";

const ORIGIN = "http://127.0.0.1:5173";

function fakeHost() {
  const fns = new Set<(e: MessageEvent) => void>();
  const host: BridgeHost = {
    addEventListener: (_t, fn) => fns.add(fn),
    removeEventListener: (_t, fn) => fns.delete(fn),
  };
  const send = (data: unknown, source: unknown, origin = ORIGIN) => {
    for (const fn of fns) fn({ data, source, origin } as MessageEvent);
  };
  return { host, send, fns };
}

function fakeFrame() {
  const posted: Array<{ msg: unknown; origin: string }> = [];
  return { posted, postMessage: (msg: unknown, origin: string) => posted.push({ msg, origin }) };
}

const boxes = (requestId: string) => ({ type: "inspa:boxes", version: 1, requestId, scrollX: 0, scrollY: 0, width: 100, height: 100, boxes: [] });

describe("createBridge", () => {
  it("posts to the frame's origin and resolves the answer that carries the request's id", async () => {
    const { host, send } = fakeHost();
    const frame = fakeFrame();
    const bridge = createBridge(host, () => frame, ORIGIN);
    const answer = bridge.request({ type: "inspa:get-boxes" }, "inspa:boxes");
    expect(frame.posted).toHaveLength(1);
    const sent = frame.posted[0]!;
    expect(sent.origin).toBe(ORIGIN);
    const id = (sent.msg as { requestId: string }).requestId;
    expect(sent.msg).toEqual({ type: "inspa:get-boxes", version: 1, requestId: id });
    send(boxes("someone-else"), frame);
    send(boxes(id), frame);
    expect((await answer)?.requestId).toBe(id);
  });

  it("rejects a message from another origin or another window", async () => {
    const { host, send } = fakeHost();
    const frame = fakeFrame();
    const bridge = createBridge(host, () => frame, ORIGIN);
    const seen = vi.fn();
    bridge.onMessage(seen);
    send({ type: "inspa:ready", version: 1, url: "x" }, frame, "http://evil.test");
    send({ type: "inspa:ready", version: 1, url: "x" }, fakeFrame());
    expect(seen).not.toHaveBeenCalled();
    send({ type: "inspa:ready", version: 1, url: "x" }, frame);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("rejects a message that does not parse as an overlay message", () => {
    const { host, send } = fakeHost();
    const frame = fakeFrame();
    const bridge = createBridge(host, () => frame, ORIGIN);
    const seen = vi.fn();
    bridge.onMessage(seen);
    send({ type: "inspa:boxes", version: 1, requestId: "r" }, frame);
    send({ type: "inspa:nope", version: 1 }, frame);
    send("inspa:ready", frame);
    send({ type: "other", version: 1 }, frame);
    expect(seen).not.toHaveBeenCalled();
    send({ type: "inspa:hot-update", version: 1 }, frame);
    expect(seen).toHaveBeenCalledWith({ type: "inspa:hot-update", version: 1 });
  });

  it("resolves null on a timeout, with no frame, and when closed", async () => {
    vi.useFakeTimers();
    try {
      const { host, fns } = fakeHost();
      const frame = fakeFrame();
      const bridge = createBridge(host, () => frame, ORIGIN);
      const late = bridge.request({ type: "inspa:get-boxes" }, "inspa:boxes", 100);
      vi.advanceTimersByTime(101);
      expect(await late).toBeNull();
      const open = bridge.request({ type: "inspa:get-boxes" }, "inspa:boxes");
      bridge.close();
      expect(await open).toBeNull();
      expect(fns.size).toBe(0);
      expect(await createBridge(host, () => null, ORIGIN).request({ type: "inspa:get-boxes" }, "inspa:boxes")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats a frame lookup that throws as no frame: post is false, request resolves null, messages are dropped", async () => {
    const { host, send } = fakeHost();
    const bridge = createBridge(
      host,
      () => {
        throw new TypeError("no frame here");
      },
      ORIGIN,
    );
    const seen = vi.fn();
    bridge.onMessage(seen);
    expect(bridge.post({ type: "inspa:get-boxes", version: 1, requestId: "r" })).toBe(false);
    await expect(bridge.request({ type: "inspa:get-boxes" }, "inspa:boxes")).resolves.toBeNull();
    expect(() => send({ type: "inspa:ready", version: 1, url: "x" }, fakeFrame())).not.toThrow();
    expect(seen).not.toHaveBeenCalled();
  });
});

describe("frameOrigin", () => {
  it("reads the origin of a frame's src against the editor's URL", () => {
    expect(frameOrigin("http://127.0.0.1:5173/invoices", "http://127.0.0.1:4000/")).toBe("http://127.0.0.1:5173");
    expect(frameOrigin("/app/invoices", "http://127.0.0.1:4000/")).toBe("http://127.0.0.1:4000");
  });
});
