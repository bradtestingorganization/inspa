// @vitest-environment jsdom
// The hidden reader counts in the live-frame budget (master doc › E03 SH-3, 8 live at most; #1518).
import { afterEach, describe, expect, it } from "vitest";
import type { Frame } from "../doc.js";
import { MAX_LIVE } from "../lod.js";
import { hiddenFits, readHidden } from "./screenReader.js";

const frame = (id: string): Frame => ({ id, label: id, route: `/${id}`, x: 0, y: 0, w: 640, h: 400, src: `/${id}` }) as unknown as Frame;

/** `n` live canvas frames: a [data-frame] with its iframe each. */
function mountLive(n: number): HTMLElement[] {
  return Array.from({ length: n }, (_, i) => {
    const el = document.createElement("div");
    el.dataset.frame = `live${i}`;
    el.appendChild(document.createElement("iframe"));
    document.body.appendChild(el);
    return el;
  });
}

const readers = () => document.querySelectorAll("iframe[data-inspa-reader]").length;
const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the hidden reader and the live budget", () => {
  it("fits only while the canvas runs fewer than MAX_LIVE live frames", () => {
    expect(hiddenFits(0)).toBe(true);
    expect(hiddenFits(MAX_LIVE - 1)).toBe(true);
    expect(hiddenFits(MAX_LIVE)).toBe(false);
  });

  it("does not load a page when the canvas has the whole budget", async () => {
    mountLive(MAX_LIVE);
    const read = readHidden(frame("full"));
    await tick();
    expect(readers()).toBe(0);
    expect(await read).toBeNull();
  });

  it("leaves at once, with no answer kept, when the canvas fills the budget mid-read; reads again once there is room", async () => {
    const live = mountLive(MAX_LIVE - 1);
    const read = readHidden(frame("mid"));
    await tick();
    expect(readers()).toBe(1);
    // The canvas mounts one more live frame: canvas plus reader would be MAX_LIVE + 1.
    live.push(...mountLive(1));
    await Promise.resolve();
    expect(readers()).toBe(0);
    expect(document.querySelectorAll("iframe").length).toBe(MAX_LIVE);
    expect(await read).toBeNull();
    // Nothing was cached: with room again the same screen is loaded again.
    live.pop()!.remove();
    void readHidden(frame("mid"));
    await tick();
    expect(readers()).toBe(1);
  });
});
