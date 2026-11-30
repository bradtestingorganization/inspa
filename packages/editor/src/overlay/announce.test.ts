import { describe, expect, it } from "vitest";
import { DEFAULT_VIEWPORTS, type AppViewports, type FrameFacts } from "../frames/facts.js";
import { frameWords } from "./announce.js";
import { announceText, type ElementRef } from "./selection.js";

const facts = (viewport: number, theme: FrameFacts["theme"] = "light"): FrameFacts => ({
  states: [],
  current: null,
  viewport,
  theme,
  status: { kind: "live" },
  kind: "route",
});

/** Tailwind's sm and md, and a dark mode. */
const APP: AppViewports = {
  ...DEFAULT_VIEWPORTS,
  breakpoints: [
    { name: "sm", width: 640, source: "tailwind-config", file: "tailwind.config.js" },
    { name: "md", width: 768, source: "tailwind-config", file: "tailwind.config.js" },
  ],
  darkMode: { has: true, mechanism: "class", selector: ".dark" },
};

const pro = { simple: false };

describe("frameWords (SY-2: the frame's size and theme, as its header chips say them)", () => {
  it("names the breakpoint the width is in, without the width", () => {
    expect(frameWords(facts(1280), APP, pro)).toEqual(["md", "light"]);
    expect(frameWords(facts(700, "dark"), APP, pro)).toEqual(["sm", "dark"]);
  });

  it("names a preset at its own width", () => {
    expect(frameWords(facts(834), APP, pro)).toEqual(["Tablet", "light"]);
  });

  it("says the width in px when nothing names it", () => {
    expect(frameWords(facts(500), APP, pro)).toEqual(["500 px", "light"]);
    expect(frameWords(facts(1280), DEFAULT_VIEWPORTS, pro)).toEqual(["1280 px"]);
  });

  it("says the device in Simple", () => {
    expect(frameWords(facts(1280), APP, { simple: true })).toEqual(["Desktop", "light"]);
    expect(frameWords(facts(390), APP, { simple: true })).toEqual(["Phone", "light"]);
  });

  it("says the theme only where the theme chip shows: the app has a dark mode and the frame is not a draft", () => {
    expect(frameWords(facts(1280), { ...APP, darkMode: { has: false } }, pro)).toEqual(["md"]);
    expect(frameWords(facts(1280), APP, { simple: false, draft: true })).toEqual(["md"]);
    expect(frameWords(facts(1280, "system"), APP, pro)).toEqual(["md", "system theme"]);
  });

  it("says nothing for a frame the host has no facts about", () => {
    expect(frameWords(null, APP, pro)).toEqual([]);
  });
});

describe("announceText with the frame's words", () => {
  const pill: ElementRef = {
    frameId: "s2",
    src: "StatusPill.tsx:3:10",
    nth: 0,
    box: { x: 0, y: 0, width: 10, height: 10 },
    name: "StatusPill",
    isComponent: true,
  };

  it("reads the master doc's line", () => {
    expect(announceText([pill], "Invoices", 3, ["md", "light"])).toBe("StatusPill, component, on Invoices, md, light. 3 like this.");
  });

  it("puts them after the frame's name for a multi-selection too", () => {
    expect(announceText([pill, { ...pill, nth: 1 }], "Invoices", 3, ["md"])).toBe("2 selected: StatusPill, component, on Invoices, md. 3 like this.");
  });

  it("drops them with no frame name, and reads as before without them", () => {
    expect(announceText([pill], undefined, 0, ["md"])).toBe("StatusPill, component");
    expect(announceText([pill], "Invoices")).toBe("StatusPill, component, on Invoices");
  });
});
