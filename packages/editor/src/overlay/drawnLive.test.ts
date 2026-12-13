// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { frameDrawnLive } from "./drawnLive.js";

function frame(id: string, detail: string): string {
  return `<div data-testid="editor-frame" data-frame="${id}"><div class="ed-frame" data-detail="${detail}"></div></div>`;
}

describe("frameDrawnLive (#1770)", () => {
  let root: HTMLElement;
  beforeEach(() => {
    root = document.createElement("div");
    root.innerHTML = frame("a", "live") + frame("b", "snapshot") + frame("c", "block");
  });

  it("is true only for a frame whose body shows the live app", () => {
    expect(frameDrawnLive(root, "a")).toBe(true);
    expect(frameDrawnLive(root, "b")).toBe(false);
    expect(frameDrawnLive(root, "c")).toBe(false);
  });

  it("follows the body's tier as it changes", () => {
    root.querySelector<HTMLElement>('[data-frame="b"] .ed-frame')!.dataset.detail = "live";
    expect(frameDrawnLive(root, "b")).toBe(true);
    root.querySelector<HTMLElement>('[data-frame="a"] .ed-frame')!.dataset.detail = "snapshot";
    expect(frameDrawnLive(root, "a")).toBe(false);
  });

  it("a frame with no body on the canvas is not live", () => {
    expect(frameDrawnLive(root, "missing")).toBe(false);
  });
});
