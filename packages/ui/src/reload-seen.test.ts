/** Timing (#1372): the UI tells the server when the app frame hot-reloaded. */
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HOT_UPDATE_MESSAGE } from "./protocol.js";
import { isReloadMessage } from "./reload-seen.js";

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
});
