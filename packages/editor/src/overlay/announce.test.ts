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

/** The frame on the canvas: 1280 wide, until the host says its viewport. */
const FRAME = { w: 1280 };

describe("frameWords (SY-2: the frame's size and theme, as its header chips say them)", () => {
  it("names the device the size chip names, without the width (AU-4 #1193)", () => {
    expect(frameWords(FRAME, facts(1280), APP, false)).toEqual(["Desktop", "light"]);
    expect(frameWords(FRAME, facts(700, "dark"), APP, false)).toEqual(["Tablet", "dark"]);
  });

  it("names a preset at its own width", () => {
    expect(frameWords(FRAME, facts(834), APP, false)).toEqual(["Tablet", "light"]);
  });

  it("names a device for any width", () => {
    expect(frameWords(FRAME, facts(500), APP, false)).toEqual(["Phone", "light"]);
    expect(frameWords(FRAME, facts(1280), DEFAULT_VIEWPORTS, false)).toEqual(["Desktop"]);
  });

  it("says the device in Simple", () => {
    expect(frameWords(FRAME, facts(1280), APP, true)).toEqual(["Desktop", "light"]);
    expect(frameWords(FRAME, facts(390), APP, true)).toEqual(["Phone", "light"]);
  });

  it("says the theme only where the theme chip shows: the app has a dark mode and the frame is not a draft", () => {
    expect(frameWords(FRAME, facts(1280), { ...APP, darkMode: { has: false } }, false)).toEqual(["Desktop"]);
    expect(frameWords({ w: 1280, draft: true }, facts(1280), APP, false)).toEqual(["Desktop"]);
    expect(frameWords(FRAME, facts(1280, "system"), APP, false)).toEqual(["Desktop", "system theme"]);
  });

  it("reads a frame the host has no facts about as its chips do: its width on the canvas, and System", () => {
    expect(frameWords(FRAME, null, APP, false)).toEqual(["Desktop", "system theme"]);
    expect(frameWords({ w: 834 }, null, { ...APP, darkMode: { has: false } }, false)).toEqual(["Tablet"]);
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
