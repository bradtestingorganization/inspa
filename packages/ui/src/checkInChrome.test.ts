import { describe, expect, it, vi } from "vitest";
import type { Screen } from "./canvasModel.js";
import { checkInChrome, chromeTarget, chromeTargets, openExternal, THEME_QUERY } from "./checkInChrome.js";

const APP = "http://127.0.0.1:5173/";
const screen = (id: string, over: Partial<Screen> = {}): Screen => ({ id, route: "/", x: 0, y: 0, w: 1280, h: 800, ...over }) as Screen;

describe("chromeTarget (#235)", () => {
  it("a 390px dark frame of /invoices gives the proxied /invoices URL with that size and theme", () => {
    const t = chromeTarget(screen("a", { route: "/invoices", w: 390, h: 844, theme: "dark" }), { appUrl: APP });
    expect(t).toEqual({ screenId: "a", url: `http://127.0.0.1:5173/invoices?${THEME_QUERY}=dark`, width: 390, height: 844, theme: "dark" });
  });

  it("a System frame carries no theme, and keeps the route's own query", () => {
    const t = chromeTarget(screen("a", { route: "/invoices?page=2" }), { appUrl: APP });
    expect(t?.url).toBe("http://127.0.0.1:5173/invoices?page=2");
    expect(t?.theme).toBeNull();
  });

  it("a base-branch frame opens the base branch's app; none running gives nothing", () => {
    expect(chromeTarget(screen("a", { branch: "main" }), { appUrl: APP, mainUrl: "http://127.0.0.1:6000/" })?.url).toBe("http://127.0.0.1:6000/");
    expect(chromeTarget(screen("a", { branch: "main" }), { appUrl: APP })).toBeNull();
    expect(chromeTarget(screen("a"), { appUrl: null })).toBeNull();
  });

  it("never leaves the app's origin", () => {
    expect(chromeTarget(screen("a", { route: "https://example.com/x" }), { appUrl: APP })).toBeNull();
  });

  it("two selected frames give two URLs, in the selection's order", () => {
    const screens = [screen("a", { route: "/invoices" }), screen("b", { route: "/clients", w: 390, h: 844 }), screen("c")];
    expect(chromeTargets(screens, ["b", "a", "gone"], { appUrl: APP }).map((t) => t.url)).toEqual(["http://127.0.0.1:5173/clients", "http://127.0.0.1:5173/invoices"]);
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

  it("in the desktop window asks the shell's opener for Chrome; a failure reads as no Chrome", async () => {
    const invoke = vi.fn(async () => undefined);
    const win = { __TAURI__: { core: { invoke } } } as unknown as Window;
    expect(await openExternal("http://x/", { browser: "chrome" }, win)).toBe("opened");
    expect(invoke).toHaveBeenCalledWith("plugin:opener|open_url", { url: "http://x/", with: "chrome" });
    await openExternal("http://x/", { browser: "default" }, win);
    expect(invoke).toHaveBeenLastCalledWith("plugin:opener|open_url", { url: "http://x/" });
    const failing = { __TAURI__: { core: { invoke: async () => Promise.reject(new Error("no app")) } } } as unknown as Window;
    expect(await openExternal("http://x/", { browser: "chrome" }, failing)).toBe("no-chrome");
  });

  it("checkInChrome opens one page per target, all in the click's task in a browser tab", async () => {
    const open = vi.fn(() => ({}) as Window);
    const win = { open } as unknown as Window;
    const p = checkInChrome([{ screenId: "a", url: "http://x/a", width: 390, height: 844, theme: null }, { screenId: "b", url: "http://x/b", width: 1280, height: 800, theme: "dark" }], win);
    expect(open).toHaveBeenCalledTimes(2);
    expect(await p).toBe("opened");
  });
});
