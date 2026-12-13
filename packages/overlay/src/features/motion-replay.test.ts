// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SRC_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import { PROTOCOL_VERSION } from "../protocol.js";
import { installMotionReplay, replayEnter } from "./motion-replay.js";

let replay: ReturnType<typeof installMotionReplay>;

beforeEach(() => {
  document.body.innerHTML = "";
  vi.useFakeTimers();
  replay = installMotionReplay({ win: window, doc: document } as unknown as OverlayContext);
});
afterEach(() => {
  replay.dispose?.();
  vi.useRealTimers();
});

const send = (which: "enter" | "exit", src: string, ms?: number) =>
  replay.onMessage!["inspa:motion-replay"]!(
    { type: "inspa:motion-replay", version: PROTOCOL_VERSION, which, src, ...(ms !== undefined ? { ms } : {}) },
    new MessageEvent("message"),
  );

describe("inspa:motion-replay (MO-3, #1753)", () => {
  it("enter hides the element for one style flush and puts its own inline display back", () => {
    const toast = document.createElement("div");
    toast.setAttribute(SRC_ATTRIBUTE, "src/Toast.tsx:3:3");
    toast.style.setProperty("display", "flex");
    document.body.append(toast);
    const seen: string[] = [];
    const real = window.getComputedStyle.bind(window);
    const spy = vi.spyOn(window, "getComputedStyle").mockImplementation((el, p) => {
      seen.push((el as HTMLElement).style.getPropertyValue("display"));
      return real(el, p);
    });
    send("enter", "src/Toast.tsx:3:3");
    spy.mockRestore();
    expect(seen).toEqual(["none"]);
    expect(toast.getAttribute("style")).toBe("display: flex;");
    const bare = document.createElement("p");
    replayEnter(bare, window);
    expect(bare.getAttribute("style") ?? "").toBe("");
  });

  it("exit hides a [hidden]-style element, then shows it again after the exit's time; nothing is left behind", () => {
    const tip = document.createElement("div");
    tip.setAttribute(SRC_ATTRIBUTE, "src/Tip.tsx:1:1");
    document.body.append(tip);
    send("exit", "src/Tip.tsx:1:1", 200);
    expect(tip.hidden).toBe(true);
    vi.advanceTimersByTime(260);
    expect(tip.hidden).toBe(false);
  });

  it("exit on an open dialog closes it and opens it again", () => {
    const dialog = document.createElement("dialog");
    dialog.setAttribute(SRC_ATTRIBUTE, "src/InvoiceDialog.tsx:3:3");
    document.body.append(dialog);
    dialog.show();
    expect(dialog.open).toBe(true);
    send("exit", "src/InvoiceDialog.tsx:3:3", 100);
    expect(dialog.open).toBe(false);
    vi.advanceTimersByTime(200);
    expect(dialog.open).toBe(true);
  });

  it("an element that isn't on the page, or one already hidden, is left alone", () => {
    send("exit", "src/Nowhere.tsx:1:1");
    const gone = document.createElement("div");
    gone.setAttribute(SRC_ATTRIBUTE, "src/Gone.tsx:1:1");
    gone.hidden = true;
    document.body.append(gone);
    send("exit", "src/Gone.tsx:1:1");
    vi.advanceTimersByTime(1000);
    expect(gone.hidden).toBe(true);
  });
});
