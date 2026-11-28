// @vitest-environment jsdom
import { createElement, act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InspaScript, loadInspaOverlay, resetInspaOverlayForTests } from "../src/overlay-client.js";

const overlay = vi.hoisted(() => ({ installOverlay: vi.fn() }));
// The component's default `import("@inspa/vite-plugin/overlay")`, with installOverlay counted.
vi.mock("@inspa/vite-plugin/overlay", () => ({ installOverlay: overlay.installOverlay }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function fakeImport() {
  const installOverlay = vi.fn();
  const importOverlay = vi.fn(async () => ({ installOverlay }));
  return { installOverlay, importOverlay };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  resetInspaOverlayForTests();
  delete (window as { __INSPA__?: unknown }).__INSPA__;
  overlay.installOverlay.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe("loadInspaOverlay", () => {
  it("does nothing in production", async () => {
    const { importOverlay, installOverlay } = fakeImport();
    expect(await loadInspaOverlay({ dev: false, importOverlay })).toBe(false);
    expect(importOverlay).not.toHaveBeenCalled();
    expect(installOverlay).not.toHaveBeenCalled();
    expect((window as { __INSPA__?: unknown }).__INSPA__).toBeUndefined();
  });

  it("defaults to off when NODE_ENV is production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { importOverlay } = fakeImport();
    expect(await loadInspaOverlay({ importOverlay })).toBe(false);
    expect(importOverlay).not.toHaveBeenCalled();
  });

  it("loads in a production build that withInspa marked as a preview (INSPA_PREVIEW_BUILD=1, #1666)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("INSPA_PREVIEW_BUILD", "1");
    const { importOverlay, installOverlay } = fakeImport();
    expect(await loadInspaOverlay({ importOverlay })).toBe(true);
    expect(installOverlay).toHaveBeenCalledTimes(1);
    expect((window as { __INSPA__?: unknown }).__INSPA__).toEqual({ version: 1 }); // no root in a deployable build
  });

  it("stays off in production when INSPA_PREVIEW_BUILD is 0", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("INSPA_PREVIEW_BUILD", "0");
    const { importOverlay } = fakeImport();
    expect(await loadInspaOverlay({ importOverlay })).toBe(false);
    expect(importOverlay).not.toHaveBeenCalled();
  });

  it("in dev imports and installs the overlay once, however often it is called", async () => {
    const { importOverlay, installOverlay } = fakeImport();
    const results = await Promise.all([loadInspaOverlay({ dev: true, importOverlay }), loadInspaOverlay({ dev: true, importOverlay })]);
    expect(await loadInspaOverlay({ dev: true, importOverlay })).toBe(true);
    expect(results).toEqual([true, true]);
    expect(importOverlay).toHaveBeenCalledTimes(1);
    expect(installOverlay).toHaveBeenCalledTimes(1);
  });

  it("publishes window.__INSPA__ with the root from INSPA_ROOT (set by withInspa)", async () => {
    vi.stubEnv("INSPA_ROOT", "/projects/shop");
    await loadInspaOverlay({ dev: true, importOverlay: fakeImport().importOverlay });
    expect((window as { __INSPA__?: unknown }).__INSPA__).toEqual({ version: 1, root: "/projects/shop" });
  });

  it("retries after a failed import", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const installOverlay = vi.fn();
    const importOverlay = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({ installOverlay });
    expect(await loadInspaOverlay({ dev: true, importOverlay })).toBe(false);
    expect(await loadInspaOverlay({ dev: true, importOverlay })).toBe(true);
    expect(installOverlay).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalledOnce();
    err.mockRestore();
  });
});

describe("<InspaScript />", () => {
  it("renders nothing (server render, production)", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(renderToString(createElement("div", null, createElement(InspaScript)))).toBe("<div></div>");
  });

  it("renders nothing and loads nothing in production", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(createElement(InspaScript, { dev: false })));
    await flush();
    expect(host.innerHTML).toBe("");
    expect(overlay.installOverlay).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  it("in dev loads the real overlay module once, across remounts and StrictMode double effects", async () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(createElement(StrictMode, null, createElement(InspaScript, { dev: true }), createElement(InspaScript, { dev: true }))));
    await flush();
    expect(host.innerHTML).toBe("");
    act(() => root.unmount());
    const again = createRoot(host);
    await act(async () => again.render(createElement(InspaScript, { dev: true })));
    await flush();
    expect(overlay.installOverlay).toHaveBeenCalledTimes(1);
    act(() => again.unmount());
  });
});
