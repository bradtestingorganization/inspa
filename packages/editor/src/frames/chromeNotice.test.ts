// Check in Chrome, the flow (#235): targets from the doc and the app URL, one window per selected frame opened in the
// click's own task, and the notice a result that didn't open leaves (with the default-browser fallback only when
// Chrome itself failed). The notice is per editor mount.
import { describe, expect, it, vi } from "vitest";
import { createDocStore, type Frame } from "../doc.js";
import { createSessionStore } from "../session.js";
import { createViewStore } from "../view.js";
import { CHROME_FAILED, DEFAULT_FAILED, POPUP_BLOCKED, THEME_QUERY } from "./checkInChrome.js";
import { checkInChromeFlow, chromeNoticeStoreOf, createChromeNoticeStore } from "./chromeNotice.js";

const APP = "http://localhost:5173/";
const frame = (id: string, route: string, over: Partial<Frame> = {}): Frame => ({
  id,
  name: id,
  route,
  x: 0,
  y: 0,
  w: 1280,
  h: 800,
  src: `${APP.slice(0, -1)}${route}`,
  ...over,
});

function setup(appUrl: string | null = APP) {
  const doc = createDocStore({
    frames: [
      frame("inv", "/invoices", { w: 390, h: 844 }),
      frame("cust", "/customers"),
      frame("draft", "", { src: null, draft: true }),
    ],
  });
  const session = createSessionStore({ app: { state: appUrl ? "running" : "stopped", url: appUrl } });
  const notices = createChromeNoticeStore();
  return { doc, session, notices };
}

/** A browser tab: `open` returns a window, or null when `blocked`. */
const tab = (blocked = false) => ({ open: vi.fn(() => (blocked ? null : ({ opener: {} } as unknown as Window))) });
/** The desktop window: the shell's opener, failing for Chrome when `chromeFails`, and for the default too when `allFail`. */
const desktop = (chromeFails: boolean, allFail = false) => {
  const invoke = vi.fn(async (_cmd: string, args: { with?: string }) => {
    if (allFail || (chromeFails && args.with === "chrome")) throw new Error("no");
  });
  return { win: { __TAURI__: { core: { invoke } } } as unknown as Window, invoke };
};

describe("Check in Chrome flow (#235)", () => {
  it("two selected frames give two pages, in selection order; a draft or no app gives none (the entry is disabled)", () => {
    const { doc, session, notices } = setup();
    const flow = checkInChromeFlow(doc, session, notices, tab() as unknown as Window);
    expect(flow.targetsFor(["cust", "inv"]).map((t) => t.url)).toEqual([`${APP}customers`, `${APP}invoices`]);
    expect(flow.targetsFor(["inv"])[0]).toMatchObject({ width: 390, height: 844 });
    expect(flow.targetsFor(["draft"])).toEqual([]);
    const off = setup(null);
    expect(checkInChromeFlow(off.doc, off.session, off.notices).targetsFor(["inv"])).toEqual([]);
  });

  it("the page opens at the frame's theme once the frame has one", () => {
    const { doc, session, notices } = setup();
    doc.setState({ frames: [{ ...frame("inv", "/invoices"), theme: "dark" } as Frame] });
    expect(checkInChromeFlow(doc, session, notices).targetsFor(["inv"])[0]?.url).toBe(`${APP}invoices?${THEME_QUERY}=dark`);
  });

  it("in a browser tab every window opens before check() first awaits (the click's gesture)", async () => {
    const { doc, session, notices } = setup();
    const win = tab();
    const flow = checkInChromeFlow(doc, session, notices, win as unknown as Window);
    const p = flow.check(["inv", "cust"]);
    expect(win.open).toHaveBeenCalledTimes(2);
    expect(win.open.mock.calls[0]).toEqual([`${APP}invoices`, "_blank", "popup,width=390,height=844"]);
    expect(await p).toBe("opened");
    expect(notices.getState().notice).toBeNull();
  });

  it("a blocked pop-up says so, with no fallback (it would be the same window.open)", async () => {
    const { doc, session, notices } = setup();
    expect(await checkInChromeFlow(doc, session, notices, tab(true) as unknown as Window).check(["inv"])).toBe("blocked");
    expect(notices.getState().notice).toEqual({ text: POPUP_BLOCKED, fallback: [] });
  });

  it("Chrome failing in the desktop window offers the default browser, which opens and clears the notice", async () => {
    const { doc, session, notices } = setup();
    const { win, invoke } = desktop(true);
    const flow = checkInChromeFlow(doc, session, notices, win);
    expect(await flow.check(["inv", "cust"])).toBe("chrome-failed");
    expect(notices.getState().notice?.text).toBe(CHROME_FAILED);
    expect(notices.getState().notice?.fallback.map((t) => t.frameId)).toEqual(["inv", "cust"]);
    expect(await flow.openDefault()).toBe("opened");
    expect(invoke).toHaveBeenLastCalledWith("plugin:opener|open_url", { url: `${APP}customers` });
    expect(notices.getState().notice).toBeNull();
  });

  it("the default browser failing too says so, text only", async () => {
    const { doc, session, notices } = setup();
    const flow = checkInChromeFlow(doc, session, notices, desktop(true, true).win);
    await flow.check(["inv"]);
    expect(await flow.openDefault()).toBe("default-failed");
    expect(notices.getState().notice).toEqual({ text: DEFAULT_FAILED, fallback: [] });
    notices.getState().dismiss();
    expect(notices.getState().notice).toBeNull();
  });

  it("nothing to open does nothing, and leaves no notice", async () => {
    const { doc, session, notices } = setup();
    const win = tab();
    expect(await checkInChromeFlow(doc, session, notices, win as unknown as Window).check(["draft"])).toBe("opened");
    expect(win.open).not.toHaveBeenCalled();
    expect(notices.getState().notice).toBeNull();
  });

  it("each editor mount has its own notice", () => {
    const a = createViewStore();
    const b = createViewStore();
    expect(chromeNoticeStoreOf(a)).toBe(chromeNoticeStoreOf(a));
    expect(chromeNoticeStoreOf(a)).not.toBe(chromeNoticeStoreOf(b));
  });
});
