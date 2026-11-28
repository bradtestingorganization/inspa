import { afterEach, describe, expect, it } from "vitest";
import { applyChromeTheme, readChromeTheme } from "./chromeTheme.js";

afterEach(() => applyChromeTheme("system"));

describe("chrome theme (Ink v8)", () => {
  it("pins dark or light on <html> and remembers it; System clears both", () => {
    expect(readChromeTheme()).toBe("system");
    applyChromeTheme("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(readChromeTheme()).toBe("dark");
    applyChromeTheme("system");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(readChromeTheme()).toBe("system");
  });
});
