// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { hideDevErrorOverlay } from "./vite-overlay.js";

describe("hideDevErrorOverlay (#1763)", () => {
  it("hides Vite's error overlay, including one Vite adds later, and adds its rule once", () => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    const before = document.createElement("vite-error-overlay");
    document.body.appendChild(before);
    expect(getComputedStyle(before).display).not.toBe("none");

    hideDevErrorOverlay();
    hideDevErrorOverlay();

    expect(document.querySelectorAll("style[data-inspa-vite-overlay]")).toHaveLength(1);
    expect(getComputedStyle(before).display).toBe("none");
    const after = document.createElement("vite-error-overlay");
    document.body.appendChild(after);
    expect(getComputedStyle(after).display).toBe("none");
  });

  it("leaves the app's own elements alone", () => {
    document.body.innerHTML = "<div id='app'>Invoices</div>";
    hideDevErrorOverlay();
    expect(getComputedStyle(document.getElementById("app")!).display).not.toBe("none");
  });
});
