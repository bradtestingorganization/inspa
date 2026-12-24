/** Timing (#1372): the UI tells the server when the app frame hot-reloaded. */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOT_UPDATE_MESSAGE } from "./protocol.js";
import { isReloadMessage, postReloadSeen, RELOAD_SEEN_DELAY_MS, useReloadSeen } from "./reload-seen.js";

const frame = {} as Window; // any window that is not this one: the app frame
const message = (data: unknown, source: unknown = frame) => window.dispatchEvent(new MessageEvent("message", { data, source: source as Window }));

describe("reload seen (#1372)", () => {
  let fetchMock: ReturnType<typeof vi.fn<(path: string, init?: RequestInit) => Promise<Response>>>;
  // Files share a worker: a chat list another one left open asks for `/api/chats` again every few seconds, through this.
  let stray: ReturnType<typeof setInterval>;
  beforeEach(() => {
    vi.useFakeTimers();
    stray = setInterval(() => void fetch("/api/chats").catch(() => undefined), 10);
    fetchMock = vi.fn(async (_path: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: true, recorded: true }), { status: 200 }));
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path !== "/api/timing/reloaded") throw new TypeError("Failed to fetch");
      return fetchMock(path, init);
    });
  });
  afterEach(() => {
    clearInterval(stray);
    cleanup(); // unmount the hooks, so one test's listener never answers the next test's message
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("knows the two messages that mean the app (re)loaded code", () => {
    expect(isReloadMessage({ type: HOT_UPDATE_MESSAGE, version: 1 })).toBe(true);
    expect(isReloadMessage({ type: "inspa:ready", version: 1, url: "http://x/" })).toBe(true);
    expect(isReloadMessage({ type: "inspa:select" })).toBe(false);
    expect(isReloadMessage("inspa:hot-update")).toBe(false);
    expect(isReloadMessage(null)).toBe(false);
  });

  it("posts once for a burst of hot updates from the app frame, then tells the caller it was recorded", async () => {
    const onRecorded = vi.fn();
    renderHook(() => useReloadSeen(onRecorded));
    message({ type: HOT_UPDATE_MESSAGE, version: 1 });
    message({ type: HOT_UPDATE_MESSAGE, version: 1 });
    message({ type: "inspa:ready", version: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RELOAD_SEEN_DELAY_MS + 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/timing/reloaded", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    await vi.waitFor(() => expect(onRecorded).toHaveBeenCalledTimes(1));
  });

  it("ignores other messages, and messages from this window itself", async () => {
    renderHook(() => useReloadSeen());
    message({ type: "inspa:select", version: 1 });
    message({ type: HOT_UPDATE_MESSAGE, version: 1 }, window);
    await vi.advanceTimersByTimeAsync(RELOAD_SEEN_DELAY_MS * 3);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not call back when the server recorded nothing, and never throws when there is no server", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, recorded: false }), { status: 200 }));
    expect(await postReloadSeen()).toBe(false);
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await postReloadSeen()).toBe(false);
    fetchMock.mockResolvedValueOnce(new Response("nope", { status: 404 }));
    expect(await postReloadSeen()).toBe(false);
    expect(await postReloadSeen(undefined as never)).toBe(true); // the default fetch (the stub) answers "recorded"
  });

  it("stops listening when unmounted", async () => {
    const { unmount } = renderHook(() => useReloadSeen());
    unmount();
    message({ type: HOT_UPDATE_MESSAGE, version: 1 });
    await vi.advanceTimersByTimeAsync(RELOAD_SEEN_DELAY_MS * 3);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
