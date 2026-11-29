// @vitest-environment jsdom
import { createDocStore } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import { frameMenuCommands, reloadFrame } from "./hostFrameMenu.js";

function canvas() {
  const root = document.createElement("div");
  root.innerHTML =
    '<div data-frame="s1"><iframe src="http://127.0.0.1:5173/dashboard"></iframe></div>' +
    '<div data-frame="s2"><iframe src="http://127.0.0.1:5173/invoices"></iframe></div>' +
    '<div data-frame="d1"></div>';
  return root;
}

const doc = () => {
  const d = createDocStore();
  d.getState().mirror({
    frames: [
      { id: "s1", name: "Dashboard", route: "/dashboard", x: 0, y: 0, w: 1280, h: 800, src: "http://127.0.0.1:5173/dashboard" },
      { id: "d1", name: "New screen", route: "", x: 0, y: 900, w: 1280, h: 800, src: null, draft: true },
    ],
  });
  return d;
};

describe("hostFrameMenu", () => {
  it("reloads only the frame it is asked to, by setting its iframe's src again", () => {
    const root = canvas();
    const set = vi.spyOn(HTMLIFrameElement.prototype, "setAttribute");
    expect(reloadFrame(root, "s1")).toBe(true);
    expect(set).toHaveBeenCalledTimes(1);
    expect(set.mock.instances[0]).toBe(root.querySelector('[data-frame="s1"] iframe'));
    expect(set).toHaveBeenCalledWith("src", "http://127.0.0.1:5173/dashboard");
    set.mockRestore();
  });

  it("reports false for a frame with no page", () => {
    expect(reloadFrame(canvas(), "d1")).toBe(false);
    expect(reloadFrame(canvas(), "nope")).toBe(false);
  });

  it("copies the frame's page URL, and offers no Copy URL without a clipboard", async () => {
    const writeText = vi.fn(async () => undefined);
    const c = frameMenuCommands(doc(), { writeText }, canvas());
    c.copyUrl!("s1");
    expect(writeText).toHaveBeenCalledWith("http://127.0.0.1:5173/dashboard");
    c.copyUrl!("d1");
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(frameMenuCommands(doc(), undefined, canvas()).copyUrl).toBeUndefined();
    expect(typeof frameMenuCommands(doc(), undefined, canvas()).reload).toBe("function");
  });
});
