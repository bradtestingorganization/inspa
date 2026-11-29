import { describe, expect, it, vi } from "vitest";
import {
  type ChromeFrame,
  CHROME_FAILED,
  checkInChrome,
  chromeTarget,
  chromeTargets,
  DEFAULT_FAILED,
  openExternal,
  openFailureText,
  openInDefaultBrowser,
  THEME_QUERY,
} from "./checkInChrome.js";

// Ported from closed PR #260's packages/ui/src/checkInChrome.test.ts (#235). The frame now brings its own `src` (the
// host builds it from the route, the state and the branch), so the base-branch and data-state cases are the host's.

const APP = "http://127.0.0.1:5173/";
const frame = (id: string, over: Partial<ChromeFrame> = {}): ChromeFrame => ({ id, w: 1280, h: 800, src: APP, ...over });

describe("chromeTarget (#235)", () => {
  it("a 390px dark frame of /invoices gives the proxied /invoices URL with that size and theme", () => {
    const t = chromeTarget(frame("a", { src: `${APP}invoices`, w: 390, h: 844, theme: "dark" }), APP);
    expect(t).toEqual({ frameId: "a", url: `http://127.0.0.1:5173/invoices?${THEME_QUERY}=dark`, width: 390, height: 844, theme: "dark" });
  });

  it("a System frame carries no theme, and keeps the route's own query", () => {
    const t = chromeTarget(frame("a", { src: `${APP}invoices?page=2` }), APP);
    expect(t?.url).toBe("http://127.0.0.1:5173/invoices?page=2");
    expect(t?.theme).toBeNull();
    expect(chromeTarget(frame("a", { src: `${APP}invoices?page=2`, theme: "dark" }), APP)?.url).toBe(
      `http://127.0.0.1:5173/invoices?page=2&${THEME_QUERY}=dark`,
    );
  });

  it("a draft, or a frame with no app running, gives nothing", () => {
    expect(chromeTarget(frame("a", { src: null }), APP)).toBeNull();
    expect(chromeTarget(frame("a"), null)).toBeNull();
    expect(chromeTarget(frame("a", { src: "not a url" }), APP)).toBeNull();
  });

  it("never leaves the app's origin", () => {
    expect(chromeTarget(frame("a", { src: "https://example.com/x" }), APP)).toBeNull();
    expect(chromeTarget(frame("a", { src: "http://127.0.0.1:6000/" }), APP)).toBeNull();
    expect(chromeTarget(frame("a", { src: "javascript:alert(1)" }), APP)).toBeNull();
  });

  it("rounds the window to whole pixels", () => {
    expect(chromeTarget(frame("a", { w: 390.4, h: 843.6 }), APP)).toMatchObject({ width: 390, height: 844 });
  });

  it("two selected frames give two URLs, in the selection's order", () => {
    const frames = [frame("a", { src: `${APP}invoices` }), frame("b", { src: `${APP}clients`, w: 390, h: 844 }), frame("c"), frame("d", { src: null })];
    expect(chromeTargets(frames, ["b", "a", "d", "gone"], APP).map((t) => t.url)).toEqual(["http://127.0.0.1:5173/clients", "http://127.0.0.1:5173/invoices"]);
  });
});

describe("openExternal (#235)", () => {
  it("in a browser tab opens a window at the frame's size", async () => {
    const open = vi.fn(() => ({ opener: {} }) as unknown as Window);
    const win = { open } as unknown as Window;
    expect(await openExternal("http://x/", { browser: "chrome", width: 390, height: 844 }, win)).toBe("opened");
    expect(open).toHaveBeenCalledWith("http://x/", "_blank", "popup,width=390,height=844");
  });

  it("a blocked pop-up reads as blocked", async () => {
    const win = { open: () => null } as unknown as Window;
    expect(await openExternal("http://x/", {}, win)).toBe("blocked");
  });

  it("in the desktop window asks the shell's opener for Chrome; a failure reads as Chrome failing, not missing", async () => {
    const invoke = vi.fn(async () => undefined);
    const win = { __TAURI__: { core: { invoke } } } as unknown as Window;
    expect(await openExternal("http://x/", { browser: "chrome" }, win)).toBe("opened");
    expect(invoke).toHaveBeenCalledWith("plugin:opener|open_url", { url: "http://x/", with: "chrome" });
    await openExternal("http://x/", { browser: "default" }, win);
    expect(invoke).toHaveBeenLastCalledWith("plugin:opener|open_url", { url: "http://x/" });
    const failing = { __TAURI__: { core: { invoke: async () => Promise.reject(new Error("no app")) } } } as unknown as Window;
    expect(await openExternal("http://x/", { browser: "chrome" }, failing)).toBe("chrome-failed");
    expect(await openExternal("http://x/", { browser: "default" }, failing)).toBe("default-failed");
  });

  it("the failure sentences never claim Chrome isn't installed, and name no URL", () => {
    expect(openFailureText("opened")).toBeNull();
    expect(openFailureText("chrome-failed")).toBe(CHROME_FAILED);
    expect(openFailureText("default-failed")).toBe(DEFAULT_FAILED);
    for (const r of ["chrome-failed", "default-failed", "blocked"] as const) {
      expect(openFailureText(r)).not.toMatch(/install/i);
      expect(openFailureText(r)).not.toMatch(/https?:|\//);
    }
  });

  it("openInDefaultBrowser opens every target without Chrome and reports the first failure", async () => {
    const invoke = vi.fn(async (_cmd: string, args: { url: string }) => {
      if (args.url.endsWith("/b")) throw new Error("not allowed");
    });
    const win = { __TAURI__: { core: { invoke } } } as unknown as Window;
    const targets = [
      { frameId: "a", url: "http://x/a", width: 390, height: 844, theme: null },
      { frameId: "b", url: "http://x/b", width: 1280, height: 800, theme: null },
    ];
    expect(await openInDefaultBrowser(targets, win)).toBe("default-failed");
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenCalledWith("plugin:opener|open_url", { url: "http://x/a" });
    expect(await openInDefaultBrowser(targets.slice(0, 1), win)).toBe("opened");
  });

  it("checkInChrome opens one page per target, all in the click's task in a browser tab", async () => {
    const open = vi.fn(() => ({}) as Window);
    const win = { open } as unknown as Window;
    const p = checkInChrome(
      [
        { frameId: "a", url: "http://x/a", width: 390, height: 844, theme: null },
        { frameId: "b", url: "http://x/b", width: 1280, height: 800, theme: "dark" },
      ],
      win,
    );
    expect(open).toHaveBeenCalledTimes(2);
    expect(await p).toBe("opened");
  });

  it("checkInChrome in the desktop window stops at the first frame Chrome can't open", async () => {
    const invoke = vi.fn(async (_cmd: string, args: { url: string }) => {
      if (args.url.endsWith("/a")) throw new Error("not allowed");
    });
    const win = { __TAURI__: { core: { invoke } } } as unknown as Window;
    const r = await checkInChrome(
      [
        { frameId: "a", url: "http://x/a", width: 390, height: 844, theme: null },
        { frameId: "b", url: "http://x/b", width: 1280, height: 800, theme: null },
      ],
      win,
    );
    expect(r).toBe("chrome-failed");
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
