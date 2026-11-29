// Which script ran in a long task (#416): the picker and the line the perf log prints.
import { describe, expect, it } from "vitest";
import { attributed, attributionLine, scriptLine, split } from "./long-task-attribution.mjs";

const href = "http://127.0.0.1:4100/?editor=2";
const script = (over) => ({
  invoker: "FrameRequestCallback",
  invokerType: "user-callback",
  sourceURL: "http://127.0.0.1:4100/assets/editor.js?v=1",
  sourceFunctionName: "paint",
  sourceCharPosition: 1234,
  duration: 40,
  forcedStyleAndLayoutDuration: 0,
  ...over,
});
const loaf = (over) => ({
  entryType: "long-animation-frame",
  href,
  startTime: 1000,
  duration: 83.5,
  blockingDuration: 33.5,
  renderStart: 1070,
  styleAndLayoutStart: 1075,
  scripts: [script({ duration: 12 }), script({ duration: 55.2, sourceFunctionName: "layout", invoker: "Window.onpointermove", invokerType: "event-listener" })],
  ...over,
});
const longtask = (over) => ({ entryType: "longtask", href, startTime: 1002, duration: 70, container: { type: "window", src: "", name: "" }, ...over });

describe("e2e/long-task-attribution.mjs attributed", () => {
  it("is nothing for a reading that is not a long task", () => {
    expect(attributed([loaf()], 0)).toBeUndefined();
    expect(attributed([loaf()], 50)).toBeUndefined();
  });

  it("picks the entry the reading came from, not a longer warm-up one", () => {
    const warmup = loaf({ startTime: 100, duration: 196 });
    const read = loaf();
    expect(attributed([warmup, read], 83.5)).toEqual({ entry: read });
    expect(attributed([warmup], 83.5)).toBeUndefined();
  });

  it("pairs a longtask with the long animation frame it ran in, in the same document", () => {
    const frame = loaf({ duration: 72 });
    const other = loaf({ href: "http://127.0.0.1:4100/live", duration: 60 });
    const t = longtask();
    expect(attributed([other, t, frame], 70)).toEqual({ entry: t, frame });
    expect(attributed([other, t], 70)).toEqual({ entry: t });
  });

  it("prefers the long animation frame when both read the same", () => {
    const f = loaf({ duration: 70 });
    expect(attributed([longtask(), f], 70)).toEqual({ entry: f });
  });
});

describe("e2e/long-task-attribution.mjs lines", () => {
  it("splits a frame into script, style+layout and render", () => {
    expect(split(loaf())).toEqual({ script: 67.2, styleAndLayout: 8.5, render: 13.5, other: 2.8 });
    expect(split(loaf({ renderStart: 0, styleAndLayoutStart: 0, scripts: [] }))).toEqual({ script: 0, styleAndLayout: 0, render: 0, other: 83.5 });
  });

  it("names a script by invoker, function and file", () => {
    expect(scriptLine(script({ forcedStyleAndLayoutDuration: 3.04 }))).toBe(
      "40 ms user-callback FrameRequestCallback → paint /assets/editor.js:1234, forced style+layout 3 ms",
    );
    expect(scriptLine(script({ sourceFunctionName: "", sourceURL: "", sourceCharPosition: -1 }))).toBe(
      "40 ms user-callback FrameRequestCallback → (anonymous)",
    );
  });

  it("puts the longest scripts first", () => {
    expect(attributionLine({ entry: loaf() })).toBe(
      `long-animation-frame 83.5 ms in ${href}, blocking 33.5 ms; script 67.2 ms, style+layout 8.5 ms, render 13.5 ms, other 2.8 ms; scripts: ` +
        "55.2 ms event-listener Window.onpointermove → layout /assets/editor.js:1234 | 12 ms user-callback FrameRequestCallback → paint /assets/editor.js:1234",
    );
  });

  it("says when a longtask had no frame to attribute it", () => {
    expect(attributionLine({ entry: longtask() })).toBe(`longtask 70 ms in ${href} (container window); no long animation frame, so no script attribution`);
    expect(attributionLine({ entry: longtask(), frame: loaf({ duration: 71, scripts: [] }) })).toMatch(
      /^longtask 70 ms in .*; in a 71 ms long animation frame, blocking 33.5 ms; .*scripts: none attributed$/,
    );
  });
});
