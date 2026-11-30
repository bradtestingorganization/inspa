// The Check in Chrome action (#235, master doc › E04 Frames FR-11): windows open in the click's own task, a run with
// nothing to open says why, Chrome failing offers the default browser, and late results never overwrite newer ones.
import { describe, expect, it, vi } from "vitest";
import { CHROME_FAILED, DEFAULT_FAILED, POPUP_BLOCKED, type ChromeFrame } from "./checkInChrome.js";
import { chromeCheckFor, createChromeCheck, NO_APP, NO_PAGE, NO_PAGES, NO_SELECTION } from "./chromeCheck.js";

const APP = "http://127.0.0.1:5173/";
const frame = (id: string, over: Partial<ChromeFrame> = {}): ChromeFrame => ({ id, w: 1280, h: 800, src: `${APP}${id}`, ...over });
const FRAMES = [frame("invoices"), frame("clients", { w: 390, h: 844 }), frame("draft", { src: null })];

const tab = (opens = true) => {
  const open = vi.fn(() => (opens ? ({ opener: {} } as unknown as Window) : null));
  return { open, win: { open } as unknown as Window };
};

const desktop = (fails: (args: { with?: string }) => boolean) => {
  const invoke = vi.fn(async (_cmd: string, args: { url: string; with?: string }) => {
    if (fails(args)) throw new Error("refused");
  });
  return { invoke, win: { __TAURI__: { core: { invoke } } } as unknown as Window };
};

describe("Check in Chrome action (#235)", () => {
  it("in a browser tab opens every window before the first await (the pop-up blocker keeps the gesture)", async () => {
    const { open, win } = tab();
    const store = createChromeCheck(win);
    const done = store.getState().run(FRAMES, ["clients", "invoices"], APP);
    // Still in the click's task: both windows already asked for, in the selection's order, at each frame's size.
    expect(open.mock.calls).toEqual([
      [`${APP}clients`, "_blank", "popup,width=390,height=844"],
      [`${APP}invoices`, "_blank", "popup,width=1280,height=800"],
    ]);
    expect(await done).toBe("opened");
    expect(store.getState().notice).toBeNull();
  });

  it("in the desktop window asks the shell for Chrome in the click's task", async () => {
    const { invoke, win } = desktop(() => false);
    const done = createChromeCheck(win).getState().run(FRAMES, ["invoices"], APP);
    expect(invoke).toHaveBeenCalledWith("plugin:opener|open_url", { url: `${APP}invoices`, with: "chrome" });
    expect(await done).toBe("opened");
  });

  it("with nothing to open says why instead of doing nothing", async () => {
    const { open, win } = tab();
    const store = createChromeCheck(win);
    expect(await store.getState().run(FRAMES, ["invoices"], null)).toBe("empty");
    expect(store.getState().notice).toEqual({ text: NO_APP, offerDefault: false });
    expect(await store.getState().run(FRAMES, ["draft"], APP)).toBe("empty");
    expect(store.getState().notice?.text).toBe(NO_PAGE);
    expect(await store.getState().run(FRAMES, ["draft", "gone"], APP)).toBe("empty");
    expect(store.getState().notice?.text).toBe(NO_PAGES);
    // The palette with nothing selected: say to select a frame, whatever the app is doing.
    expect(await store.getState().run(FRAMES, [], APP)).toBe("empty");
    expect(store.getState().notice?.text).toBe(NO_SELECTION);
    expect(await store.getState().run([], [], null)).toBe("empty");
    expect(store.getState().notice?.text).toBe(NO_SELECTION);
    expect(open).not.toHaveBeenCalled();
  });

  it("when Chrome can't be opened offers the default browser for the same pages", async () => {
    const { invoke, win } = desktop((a) => a.with === "chrome");
    const store = createChromeCheck(win);
    expect(await store.getState().run(FRAMES, ["invoices", "clients"], APP)).toBe("chrome-failed");
    expect(store.getState().notice).toEqual({ text: CHROME_FAILED, offerDefault: true });
    invoke.mockClear();
    expect(await store.getState().openDefault()).toBe("opened");
    expect(invoke.mock.calls.map((c) => c[1])).toEqual([{ url: `${APP}invoices` }, { url: `${APP}clients` }]);
    expect(store.getState().notice).toBeNull();
  });

  it("says so when the default browser fails too, with no further offer", async () => {
    const { win } = desktop(() => true);
    const store = createChromeCheck(win);
    await store.getState().run(FRAMES, ["invoices"], APP);
    expect(await store.getState().openDefault()).toBe("default-failed");
    expect(store.getState().notice).toEqual({ text: DEFAULT_FAILED, offerDefault: false });
  });

  it("a blocked pop-up says so in a browser tab", async () => {
    const { win } = tab(false);
    const store = createChromeCheck(win);
    expect(await store.getState().run(FRAMES, ["invoices"], APP)).toBe("blocked");
    expect(store.getState().notice).toEqual({ text: POPUP_BLOCKED, offerDefault: false });
  });

  it("a result that comes back after Dismiss or a newer run says nothing", async () => {
    let refuse: (e: Error) => void = () => {};
    const invoke = vi.fn(() => new Promise<void>((_, reject) => (refuse = reject)));
    const store = createChromeCheck({ __TAURI__: { core: { invoke } } } as unknown as Window);
    const done = store.getState().run(FRAMES, ["invoices"], APP);
    store.getState().dismiss();
    refuse(new Error("refused"));
    expect(await done).toBe("chrome-failed");
    expect(store.getState().notice).toBeNull();
  });

  it("one store per window, shared by the action and the notice", () => {
    const a = tab().win;
    const b = tab().win;
    expect(chromeCheckFor(a)).toBe(chromeCheckFor(a));
    expect(chromeCheckFor(a)).not.toBe(chromeCheckFor(b));
  });
});
