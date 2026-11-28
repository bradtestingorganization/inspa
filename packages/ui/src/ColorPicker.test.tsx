import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ColorPicker } from "./ColorPicker.js";

// jsdom has no PointerEvent: without one, fireEvent.pointer* drops clientX/clientY.
if (typeof window.PointerEvent === "undefined") {
  (window as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = class extends MouseEvent {} as typeof MouseEvent;
}

const rect = { left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;

describe("ColorPicker (Ink)", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("sliders carry their values; arrow keys move them and commit", () => {
    const onCommit = vi.fn();
    render(<ColorPicker label="Fill" value="#ff0000" onChange={() => {}} onCommit={onCommit} />);
    const hue = screen.getByRole("slider", { name: "Fill hue" });
    expect(hue.getAttribute("aria-valuenow")).toBe("0");
    fireEvent.keyDown(hue, { key: "ArrowRight", shiftKey: true });
    expect(hue.getAttribute("aria-valuenow")).toBe("10");
    expect(onCommit).toHaveBeenLastCalledWith("#ff2a00");
    const alpha = screen.getByRole("slider", { name: "Fill alpha" });
    expect(alpha.getAttribute("aria-valuenow")).toBe("100");
    fireEvent.keyDown(alpha, { key: "PageDown" });
    expect(alpha.getAttribute("aria-valuenow")).toBe("90");
    expect(onCommit).toHaveBeenLastCalledWith("rgba(255, 42, 0, 0.9)");
    const sv = screen.getByRole("slider", { name: "Fill saturation and brightness" });
    fireEvent.keyDown(sv, { key: "ArrowDown" });
    expect(sv.getAttribute("aria-valuetext")).toBe("Saturation 100%, brightness 99%");
  });

  it("dragging previews once a frame and commits on release, adding a recent colour", () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const onChange = vi.fn();
    const onCommit = vi.fn();
    render(<ColorPicker label="Fill" value="#ff0000" onChange={onChange} onCommit={onCommit} />);
    const sv = screen.getByRole("slider", { name: "Fill saturation and brightness" });
    fireEvent.pointerDown(sv, { button: 0, clientX: 100, clientY: 50, pointerId: 1 });
    fireEvent.pointerMove(sv, { clientX: 100, clientY: 60, pointerId: 1 });
    expect(frames).toHaveLength(1);
    act(() => frames.shift()!(0));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith("#660000");
    fireEvent.pointerUp(sv, { clientX: 0, clientY: 0, pointerId: 1 });
    expect(onCommit).toHaveBeenLastCalledWith("#ffffff");
    expect(screen.getByRole("button", { name: "Recent colour #ffffff" })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("inspa:recent-colours")!)).toEqual(["#ffffff"]);
  });

  it("R G B and alpha fields commit typed numbers; a recent swatch commits its colour", () => {
    localStorage.setItem("inspa:recent-colours", JSON.stringify(["#00ff00"]));
    const onCommit = vi.fn();
    render(<ColorPicker label="Fill" value="#000000" onChange={() => {}} onCommit={onCommit} />);
    const red = screen.getByLabelText("Fill red");
    fireEvent.change(red, { target: { value: "255" } });
    fireEvent.blur(red);
    expect(onCommit).toHaveBeenLastCalledWith("#ff0000");
    fireEvent.keyDown(screen.getByLabelText("Fill alpha percent"), { key: "ArrowDown", shiftKey: true });
    expect(onCommit).toHaveBeenLastCalledWith("rgba(255, 0, 0, 0.9)");
    fireEvent.click(screen.getByRole("button", { name: "Recent colour #00ff00" }));
    expect(onCommit).toHaveBeenLastCalledWith("#00ff00");
  });

  it("shows the screen eyedropper only where the browser has one", async () => {
    const { unmount } = render(<ColorPicker label="Fill" value="#000000" onChange={() => {}} onCommit={() => {}} />);
    expect(screen.queryByRole("button", { name: "Pick a colour from the screen" })).toBeNull();
    unmount();
    (window as unknown as { EyeDropper: unknown }).EyeDropper = class {
      open() {
        return Promise.resolve({ sRGBHex: "#abcdef" });
      }
    };
    const onCommit = vi.fn();
    render(<ColorPicker label="Fill" value="#000000" onChange={() => {}} onCommit={onCommit} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Pick a colour from the screen" })));
    expect(onCommit).toHaveBeenCalledWith("#abcdef");
    delete (window as unknown as { EyeDropper?: unknown }).EyeDropper;
  });
});
