/** Before and after on a change, and Peek before (#1369): the thumbnails, the held peek, and both in the App. */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi, SessionInfo, SessionShots, StepShots } from "./api.js";
import { App } from "./App.js";
import { ChangeShots, conditionsText, thumbOf } from "./ChangeShots.js";
import { shortcutOf, SHORTCUTS } from "./commands.js";
import { HistoryPanel } from "./History.js";
import { historyCommands } from "./palette/history.commands.js";
import { PEEK_FLASH_MS, PeekLayer, peekShot, usePeek } from "./Peek.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const U = "http://ui/api/session/shots/s-1/";
const FULL: StepShots = {
  n: 2,
  before: { page: `${U}2-before-page.png`, element: `${U}2-before-element.png` },
  after: { page: `${U}2-after-page.png`, element: `${U}2-after-element.png` },
  conditions: { width: 1280, height: 800, route: "/invoices" },
};
const FIX = "Install Microsoft Edge or Google Chrome.";

describe("<ChangeShots> (#1369)", () => {
  it("shows the element before and after, and opens the compare from either", () => {
    const onOpen = vi.fn();
    render(<ChangeShots n={2} shots={FULL} onOpen={onOpen} />);
    const before = screen.getByTestId("change-shot-before-2");
    const after = screen.getByTestId("change-shot-after-2");
    expect(before.querySelector("img")!.getAttribute("src")).toBe(`${U}2-before-element.png`);
    expect(after.querySelector("img")!.getAttribute("src")).toBe(`${U}2-after-element.png`);
    expect(screen.getByTestId("change-shots-2").getAttribute("data-of")).toBe("element");
    expect(before.getAttribute("aria-label")).toBe("Before of change 2: compare before and after");
    fireEvent.click(before);
    fireEvent.click(after);
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("falls back to the screen when the change had no element", () => {
    render(<ChangeShots n={1} shots={{ n: 1, before: { page: `${U}1-before-page.png` }, after: { page: `${U}1-after-page.png` } }} onOpen={() => {}} />);
    expect(screen.getByTestId("change-shots-1").getAttribute("data-of")).toBe("screen");
    expect(screen.getByTestId("change-shot-after-1").querySelector("img")!.getAttribute("src")).toBe(`${U}1-after-page.png`);
    expect(thumbOf(undefined)).toBeNull();
  });

  it("shows a skeleton while the after shot is being taken", () => {
    const { rerender } = render(<ChangeShots n={2} shots={{ n: 2, before: FULL.before!, pending: true }} onOpen={() => {}} />);
    expect(screen.getByTestId("change-shot-before-2")).toBeTruthy();
    expect(screen.getByTestId("change-shot-pending-2").getAttribute("aria-label")).toBe("Taking the after shot of change 2");
    expect(screen.queryByTestId("change-shot-after-2")).toBeNull();
    // Nothing on disk yet at all: both slots are there, the after one waiting.
    rerender(<ChangeShots n={2} shots={{ n: 2, pending: true }} onOpen={() => {}} />);
    expect(screen.getByTestId("change-shot-pending-2")).toBeTruthy();
    rerender(<ChangeShots n={2} shots={FULL} onOpen={() => {}} />);
    expect(screen.queryByTestId("change-shot-pending-2")).toBeNull();
  });

  it("says why a side is missing when the other one is there", () => {
    render(<ChangeShots n={2} shots={{ n: 2, before: { skipped: "the change landed before the before shot was taken" }, after: FULL.after! }} onOpen={() => {}} />);
    expect(screen.getByTestId("change-shot-none-before-2").getAttribute("title")).toBe("the change landed before the before shot was taken");
    expect(screen.getByTestId("change-shot-after-2")).toBeTruthy();
  });

  it("without a screenshot browser the row says why with the fix, and only where asked to", () => {
    const none: StepShots = { n: 2, before: { skipped: "no screenshot browser (offline)" }, after: { skipped: "no screenshot browser (offline)" } };
    const { rerender, container } = render(<ChangeShots n={2} shots={none} sayWhy fix={FIX} onOpen={() => {}} />);
    expect(screen.getByTestId("change-shots-why-2").textContent).toBe(`No before and after: no screenshot browser (offline). ${FIX}`);
    // Another reason, or a browser that is still being set up: no fix to offer.
    rerender(<ChangeShots n={2} shots={{ n: 2, after: { skipped: "screenshots took longer than 20 s" } }} sayWhy fix={FIX} onOpen={() => {}} />);
    expect(screen.getByTestId("change-shots-why-2").textContent).toBe("No before and after: screenshots took longer than 20 s.");
    rerender(<ChangeShots n={2} shots={{ n: 2, before: { skipped: "the screenshot browser wasn't set up yet" } }} sayWhy fix={FIX} onOpen={() => {}} />);
    expect(screen.getByTestId("change-shots-why-2").textContent).toBe("No before and after: the screenshot browser wasn't set up yet.");
    // Older rows stay quiet, and a change the server has nothing for draws nothing.
    rerender(<ChangeShots n={2} shots={none} fix={FIX} onOpen={() => {}} />);
    expect(container.textContent).toBe("");
    rerender(<ChangeShots n={2} shots={undefined} sayWhy onOpen={() => {}} />);
    expect(container.textContent).toBe("");
  });

  it("names the conditions both sides were shot in", () => {
    expect(conditionsText({ width: 1280, height: 800 })).toBe("1280 × 800 · the app's own theme");
    expect(conditionsText({ width: 390, height: 844, theme: "dark", route: "/invoices?state=empty" })).toBe("390 × 844 · dark theme · /invoices?state=empty");
    expect(conditionsText(undefined)).toBe("");
  });

  it("History draws a change's thumbnails in its row, not on undone changes or the session start", () => {
    const AT = "2026-11-11T10:00:00Z";
    const session: SessionInfo = {
      id: "s-1",
      name: "S",
      cur: 2,
      steps: [
        { n: 0, kind: "manual", summary: "Session start", at: AT },
        { n: 1, kind: "prompt", prompt: "denser", at: AT },
        { n: 2, kind: "prompt", prompt: "bolder", at: AT },
        { n: 3, kind: "prompt", prompt: "undone one", at: AT },
      ],
    };
    const shotsOf = vi.fn((n: number) => <span data-testid={`shots-${n}`} />);
    render(<HistoryPanel session={session} busy={false} note={null} onGoto={vi.fn()} onDrop={vi.fn()} shotsOf={shotsOf} />);
    expect(shotsOf.mock.calls.map((c) => c[0]).sort()).toEqual([1, 2]);
    expect(screen.getByTestId("history-step-2").querySelector('[data-testid="shots-2"]')).toBeTruthy();
  });
});

describe("Peek before (#1369)", () => {
  const shots = (over: Partial<SessionShots> = {}): SessionShots => ({ session: "s-1", cur: 2, steps: [{ n: 1, before: { page: `${U}1-before-page.png` } }, FULL], compare: {}, ...over });

  it("peeks at the current change's before screen shot", () => {
    expect(peekShot(shots())).toEqual({ step: 2, src: `${U}2-before-page.png` });
    // After an undo the current change is the earlier one.
    expect(peekShot(shots({ cur: 1 }))).toEqual({ step: 1, src: `${U}1-before-page.png` });
    expect(peekShot(null)).toEqual({ reason: "No change yet: make one, then hold \\ to see the screen before it" });
    expect(peekShot(shots({ cur: 0 }))).toHaveProperty("reason");
    expect(peekShot(shots({ steps: [{ n: 2, before: { skipped: "no screenshot browser (offline)" } }] }))).toEqual({
      reason: "No before shot of the current change: no screenshot browser (offline)",
    });
    expect(peekShot(shots({ steps: [] }))).toEqual({ reason: "The current change has no before shot" });
  });

  it("\\ is the shortcut (Ink v8; B before), in the cheat sheet and the palette", () => {
    const k = (key: string, over = {}) => ({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...over });
    expect(shortcutOf(k("\\"))).toBe("peek-before");
    expect(shortcutOf(k("B"))).toBeNull();
    expect(shortcutOf(k("\\", { metaKey: true }))).toBeNull();
    expect(SHORTCUTS.find((s) => s.id === "peek-before")).toMatchObject({ keys: "\\", label: expect.stringMatching(/^Peek: hold/) });

    const peek = vi.fn();
    const base = { canUndo: false, canRedo: false, pending: false, undoing: false, historyBusy: false, undo: vi.fn(), redo: vi.fn(), session: null, gotoStep: vi.fn(), peek };
    const on = historyCommands({ ...base, peekReason: null }).find((c) => c.id === "peek-before")!;
    expect(on).toMatchObject({ title: "Peek before", shortcut: "peek-before", disabled: false });
    on.run();
    expect(peek).toHaveBeenCalled();
    const off = historyCommands({ ...base, peekReason: "The current change has no before shot" }).find((c) => c.id === "peek-before")!;
    expect(off).toMatchObject({ disabled: true, reason: "The current change has no before shot" });
  });

  it("shows while B is held and ends on release or when the window loses focus", () => {
    const { result, rerender } = renderHook(({ can }) => usePeek(can), { initialProps: { can: true } });
    expect(result.current.on).toBe(false);
    act(() => result.current.hold());
    expect(result.current.on).toBe(true);
    act(() => void window.dispatchEvent(new KeyboardEvent("keyup", { key: "a" })));
    expect(result.current.on).toBe(true);
    act(() => void window.dispatchEvent(new KeyboardEvent("keyup", { key: "\\" })));
    expect(result.current.on).toBe(false);
    act(() => result.current.hold());
    act(() => void window.dispatchEvent(new Event("blur")));
    expect(result.current.on).toBe(false);
    // Nothing to show: holding does nothing; losing the shot while it shows ends it.
    act(() => result.current.hold());
    rerender({ can: false });
    expect(result.current.on).toBe(false);
    act(() => result.current.hold());
    expect(result.current.on).toBe(false);
  });

  it("the palette shows it for a moment", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => usePeek(true));
    act(() => result.current.flash());
    expect(result.current.on).toBe(true);
    act(() => void vi.advanceTimersByTime(PEEK_FLASH_MS - 1));
    expect(result.current.on).toBe(true);
    act(() => void vi.advanceTimersByTime(2));
    expect(result.current.on).toBe(false);
  });

  it("lays the shot on the frame, moved by the page's scroll, cropped to the selection when there is one", () => {
    const APP = "http://localhost:5173";
    const frame = { postMessage: vi.fn() } as unknown as Window;
    const view = (data: Record<string, unknown>) =>
      act(() => void window.dispatchEvent(new MessageEvent("message", { origin: APP, source: frame as unknown as MessageEventSource, data: { type: "inspa:view", version: PROTOCOL_VERSION, url: `${APP}/`, ...data } })));
    const frameStyle = { width: "1280px", height: "800px" };
    const { rerender } = render(<PeekLayer shot={{ step: 2, src: `${U}2-before-page.png` }} frameStyle={frameStyle} sessionWindow={() => frame} sessionOrigin={APP} crop={false} />);
    // It asks the overlay where the page is.
    expect(frame.postMessage).toHaveBeenCalledWith({ type: "inspa:get-view", version: PROTOCOL_VERSION }, APP);
    const layer = screen.getByTestId("peek-layer");
    const img = screen.getByTestId("peek-img") as HTMLImageElement;
    expect(layer.style.width).toBe("1280px");
    expect(img.getAttribute("src")).toBe(`${U}2-before-page.png`);
    expect(screen.getByTestId("peek-tag").textContent).toBe("Before");
    expect(img.style.transform).toBe("translate(0px, 0px)");

    view({ scrollX: 0, scrollY: 420, selected: { x: 100, y: 60, width: 200, height: 40 } });
    expect(img.style.transform).toBe("translate(0px, -420px)");
    // No crop without a selection in the editor: the whole screen shows.
    expect(screen.getByTestId("peek-clip").style.clipPath).toBe("");
    expect(layer.hasAttribute("data-cropped")).toBe(false);

    rerender(<PeekLayer shot={{ step: 2, src: `${U}2-before-page.png` }} frameStyle={frameStyle} sessionWindow={() => frame} sessionOrigin={APP} crop />);
    view({ scrollX: 0, scrollY: 420, selected: { x: 100, y: 60, width: 200, height: 40 } });
    expect(screen.getByTestId("peek-clip").style.clipPath).toBe("inset(60px calc(100% - 300px) calc(100% - 100px) 100px)");
    expect(layer.hasAttribute("data-cropped")).toBe(true);
    // A message from elsewhere is ignored.
    act(() => void window.dispatchEvent(new MessageEvent("message", { origin: "http://evil.test", data: { type: "inspa:view", version: PROTOCOL_VERSION, url: "x", scrollX: 0, scrollY: 999 } })));
    expect(img.style.transform).toBe("translate(0px, -420px)");
  });
});

describe("App: before and after on a change, and the peek (#1369)", () => {
  const APP = "http://localhost:5173";
  const AT = "2026-11-11T10:00:00Z";
  const session: SessionInfo = {
    id: "s-1",
    name: "S",
    cur: 1,
    steps: [
      { n: 0, kind: "manual", summary: "Session start", at: AT },
      { n: 1, kind: "prompt", prompt: "denser", src: "src/App.tsx:3:5", component: "App", at: AT },
    ],
  };
  const ONE: StepShots = { ...FULL, n: 1, before: { page: `${U}1-before-page.png`, element: `${U}1-before-element.png` }, after: { page: `${U}1-after-page.png`, element: `${U}1-after-element.png` } };

  async function open(steps: StepShots[] | (() => StepShots[])) {
    const sessionShots = vi.fn(async (_opts?: { wait?: boolean }) => ({ session: "s-1", cur: 1, steps: typeof steps === "function" ? steps() : steps, compare: {}, fix: FIX }));
    const api: InspaApi = {
      getConfig: async () => ({ appUrl: APP }),
      edit: async () => ({ ok: true, files: [] }),
      getSession: async () => session,
      sessionAction: vi.fn(),
      sessionShots,
    };
    render(<App api={api} search="" />);
    await screen.findByTitle("Your app");
    await act(async () => {});
    openPanel("History");
    return { api, sessionShots };
  }

  it("the change's row shows both thumbnails with no click, read without waiting; a click opens the compare on the element", async () => {
    const { sessionShots } = await open([ONE]);
    const row = await screen.findByTestId("history-step-1");
    await waitFor(() => expect(row.querySelector('[data-testid="change-shot-after-1"]')).toBeTruthy());
    expect(sessionShots).toHaveBeenCalledWith({ wait: false });
    expect(row.querySelector('[data-testid="change-shot-before-1"] img')!.getAttribute("src")).toBe(`${U}1-before-element.png`);

    await act(async () => {
      fireEvent.click(screen.getByTestId("change-shot-before-1"));
    });
    const dialog = screen.getByTestId("visual-compare");
    expect(dialog.getAttribute("aria-label")).toBe("Step 1: before / after");
    expect((screen.getByAltText("Element after") as HTMLImageElement).getAttribute("src")).toBe(`${U}1-after-element.png`);
    expect(screen.getByTestId("compare-conditions").textContent).toContain("1280 × 800");
  });

  it("asks again while the after shot is being taken", async () => {
    let calls = 0;
    await open(() => (++calls < 2 ? [{ n: 1, before: ONE.before!, pending: true }] : [ONE]));
    await screen.findByTestId("change-shot-pending-1");
    await waitFor(() => expect(screen.getByTestId("change-shot-after-1")).toBeTruthy(), { timeout: 3000 });
    expect(screen.queryByTestId("change-shot-pending-1")).toBeNull();
  });

  it("without a screenshot browser the newest change says why, with the fix", async () => {
    await open([{ n: 1, before: { skipped: "no screenshot browser (you're offline)" }, after: { skipped: "no screenshot browser (you're offline)" } }]);
    const why = await screen.findByTestId("change-shots-why-1");
    expect(why.textContent).toBe(`No before and after: no screenshot browser (you're offline). ${FIX}`);
  });

  it("holding B shows the before shot over the frame; releasing it, or B released inside the app, ends it", async () => {
    await open([ONE]);
    await screen.findByTestId("change-shot-after-1");
    expect(screen.queryByTestId("peek-layer")).toBeNull();
    fireEvent.keyDown(window, { key: "\\" });
    const layer = screen.getByTestId("peek-layer");
    expect((screen.getByTestId("peek-img") as HTMLImageElement).getAttribute("src")).toBe(`${U}1-before-page.png`);
    expect(layer.getAttribute("data-step")).toBe("1");
    expect(screen.getByTestId("frame-box").contains(layer)).toBe(true);
    fireEvent.keyUp(window, { key: "\\" });
    expect(screen.queryByTestId("peek-layer")).toBeNull();

    // With focus in the app the overlay forwards the key, and its release.
    const frame = (screen.getByTitle("Your app") as HTMLIFrameElement).contentWindow;
    const fromApp = (data: Record<string, unknown>) =>
      act(() => void window.dispatchEvent(new MessageEvent("message", { origin: APP, source: frame, data: { type: "inspa:key", version: PROTOCOL_VERSION, key: "\\", meta: false, ctrl: false, shift: false, alt: false, ...data } })));
    fromApp({});
    expect(screen.getByTestId("peek-layer")).toBeTruthy();
    fromApp({ up: true });
    expect(screen.queryByTestId("peek-layer")).toBeNull();

    // Typing a "\\" in the prompt is just a character.
    fireEvent.keyDown(screen.getByLabelText("Describe the change"), { key: "\\" });
    expect(screen.queryByTestId("peek-layer")).toBeNull();
  });

  it("B does nothing when the current change has no before shot", async () => {
    await open([{ n: 1, before: { skipped: "the change landed before the before shot was taken" }, after: ONE.after! }]);
    await screen.findByTestId("change-shot-after-1");
    fireEvent.keyDown(window, { key: "\\" });
    expect(screen.queryByTestId("peek-layer")).toBeNull();
  });
});
