// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installOverlay, type OverlayHandle } from "../src/overlay/client.js";

describe("overlay inspa:token-preview (#423)", () => {
  let overlay: OverlayHandle;
  const send = (data: unknown) =>
    window.dispatchEvent(
      new MessageEvent("message", { data: { version: 1, ...(data as object) }, source: window.parent, origin: "http://localhost:4400" }),
    );
  const root = () => document.documentElement.style;

  beforeEach(() => {
    root().cssText = "";
    overlay = installOverlay({ post: () => {}, mode: "edit", settleMs: 5 });
  });
  afterEach(() => {
    overlay.destroy();
    root().cssText = "";
  });

  it("sets the custom property on :root live and removes it on null", () => {
    send({ type: "inspa:token-preview", name: "--color-accent", value: "#ff3366" });
    expect(root().getPropertyValue("--color-accent").trim()).toBe("#ff3366");
    send({ type: "inspa:token-preview", name: "--color-accent", value: "#00ff00" });
    expect(root().getPropertyValue("--color-accent").trim()).toBe("#00ff00");
    send({ type: "inspa:token-preview", name: "--color-accent", value: null });
    expect(root().getPropertyValue("--color-accent")).toBe("");
  });

  it("restores an inline value :root already had", () => {
    root().setProperty("--space-4", "16px");
    send({ type: "inspa:token-preview", name: "--space-4", value: "20px" });
    expect(root().getPropertyValue("--space-4").trim()).toBe("20px");
    send({ type: "inspa:token-preview", name: "--space-4", value: null });
    expect(root().getPropertyValue("--space-4").trim()).toBe("16px");
  });

  it("ignores bad names and values", () => {
    send({ type: "inspa:token-preview", name: "color", value: "red" });
    send({ type: "inspa:token-preview", name: "--x", value: "red; color: blue" });
    expect(root().cssText).toBe("");
  });
});
