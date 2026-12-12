// Which script ran in a long task (#416): the picker and the line the perf log prints.
import { describe, expect, it } from "vitest";
import { attributed, attributionLine, frameOf, owned, ownedAll, scriptLine, split } from "./long-task-attribution.mjs";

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

describe("e2e/long-task-attribution.mjs owned (#1135, T-MO-08)", () => {
  it("is a longtask's whole duration", () => {
    expect(owned(longtask({ duration: 70 }))).toBe(70);
  });

  it("is a long animation frame's scripts plus its render, not the stall around them", () => {
    // #1335's CI reading: a 57.9 ms frame with 12.4 ms of script and 8.7 ms of render; 36.8 ms owned by nothing.
    const stall = loaf({ duration: 57.9, renderStart: 1000 + 57.9 - 8.7, styleAndLayoutStart: 0, scripts: [script({ duration: 12.4 })] });
    expect(owned(stall)).toBe(21.1);
    // #1135 (02:26): the rail panel's 220.3 ms frame, 0 ms of script and 1 ms of render.
    expect(owned(loaf({ duration: 220.3, renderStart: 1000 + 219.3, styleAndLayoutStart: 0, scripts: [] }))).toBe(1);
  });

  it("still holds a frame the page spends in its own script over 50 ms (#1178's History mount)", () => {
    const mount = loaf({
      duration: 109.3,
      renderStart: 0,
      styleAndLayoutStart: 0,
      scripts: [script({ duration: 91.2, forcedStyleAndLayoutDuration: 48.3, invoker: "#document.onkeydown", invokerType: "event-listener" })],
    });
    expect(owned(mount)).toBe(91.2);
    expect(owned(mount)).toBeGreaterThan(50);
  });

  it("is never more than the frame, when a rAF callback is counted as both script and render", () => {
    expect(owned(loaf({ duration: 60, renderStart: 1010, scripts: [script({ duration: 55 })] }))).toBe(60);
  });

  it("lets attributed pick the entry an owned reading came from", () => {
    const stall = loaf({ startTime: 10, duration: 220.3, renderStart: 10 + 219.3, scripts: [] });
    const read = loaf();
    const entries = [stall, read].map((e) => ({ ...e, owned: owned(e) }));
    expect(owned(read)).toBe(80.7);
    expect(attributed(entries, 80.7, (e) => e.owned)).toEqual({ entry: entries[1] });
    expect(attributed(entries, 80.7)).toBeUndefined();
  });
});

describe("e2e/long-task-attribution.mjs ownedAll (#1599, T-MO-08)", () => {
  // CI's reds (job 150351258438, History with 130 turns): a 107 ms longtask inside a 114.2 ms frame with no script listed
  // and 4.7 ms of render; read as 107 ms owned, it failed T-MO-08's 60 ms line on a PR that did not touch History.
  const stallFrame = loaf({ startTime: 11801.5, duration: 114.2, renderStart: 11801.5 + 114.2 - 4.7, styleAndLayoutStart: 0, scripts: [] });
  const stallTask = longtask({ startTime: 11802.9, duration: 107 });

  it("gives a longtask inside a long animation frame the frame's owned time", () => {
    expect(frameOf([stallFrame, stallTask], stallTask)).toBe(stallFrame);
    expect(ownedAll([stallTask, stallFrame])).toEqual([4.7, 4.7]);
  });

  it("keeps a longtask's whole duration with no frame around it, or a frame of another document", () => {
    expect(ownedAll([stallTask])).toEqual([107]);
    const other = { ...stallFrame, href: "http://127.0.0.1:4100/other" };
    expect(frameOf([other, stallTask], stallTask)).toBeUndefined();
    expect(ownedAll([other, stallTask])).toEqual([4.7, 107]);
    const iframeTask = longtask({ startTime: 11802.9, duration: 107, container: { type: "iframe", src: "/app", name: "" } });
    expect(ownedAll([stallFrame, iframeTask])[1]).toBe(107);
    const before = loaf({ startTime: 11700, duration: 60, renderStart: 11755, scripts: [] });
    expect(ownedAll([before, stallTask])[1]).toBe(107);
  });

  it("keeps the whole duration of a task in a cross-origin live frame, whose container reads window (#1781)", () => {
    // The perf spec's 80 ms check in the live app: the editor's frame lists no script of it, so pairing read 0.3 ms.
    const liveFrame = loaf({ startTime: 12099.2, duration: 80.8, renderStart: 12179.7, styleAndLayoutStart: 12180, scripts: [] });
    const liveTask = longtask({ startTime: 12099.5, duration: 80, name: "cross-origin-descendant" });
    expect(ownedAll([liveFrame, liveTask])[1]).toBe(80);
    expect(ownedAll([stallFrame, { ...stallTask, name: "self" }])).toEqual([4.7, 4.7]);
  });

  it("still holds a task the page spends in its own script (#1178's History mount)", () => {
    const mount = loaf({ startTime: 1000, duration: 109.3, renderStart: 0, styleAndLayoutStart: 0, scripts: [script({ duration: 91.2 })] });
    const task = longtask({ startTime: 1000.5, duration: 100 });
    expect(Math.max(...ownedAll([mount, task]))).toBe(91.2);
    expect(Math.max(...ownedAll([mount, task]))).toBeGreaterThan(60);
  });
});
