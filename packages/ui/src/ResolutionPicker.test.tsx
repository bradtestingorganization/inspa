// Resolution presets: one dropdown (device icon, preset name, size), grouped by device type, Rotate beside it; it answers with size ids.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResolutionPicker } from "./ResolutionPicker";

afterEach(cleanup);

const picker = () => screen.getByTestId("res") as HTMLElement;
const item = (name: RegExp) => within(screen.getByRole("group", { name: "Size presets" })).getByRole("button", { name });

describe("ResolutionPicker", () => {
  it("shows the current preset on the trigger and lists every preset under its device type", () => {
    render(<ResolutionPicker data-testid="res" label="Size" value={{ viewport: "desktop", w: 1920, h: 1080 }} onChange={vi.fn()} />);
    expect(picker().dataset.value).toBe("desktop-1920");
    const trigger = screen.getByRole("button", { name: /^Size/ });
    expect(trigger.textContent).toContain("Full HD");
    expect(trigger.textContent).toContain("1920×1080");
    expect(trigger.querySelector("svg")?.dataset.icon).toBe("screen");
    const groups = within(screen.getByRole("group", { name: "Size presets" })).getAllByRole("group").map((g) => g.getAttribute("aria-label"));
    expect(groups).toEqual(["Desktop", "Laptop", "Tablet", "Mobile"]);
    expect(item(/^Full HD/).getAttribute("aria-pressed")).toBe("true");
    // A desktop does not rotate.
    expect(screen.queryByRole("button", { name: /Rotate/ })).toBeNull();
  });

  it("answers with size ids: a preset, and Rotate; landscape lists landscape sizes", () => {
    const onChange = vi.fn();
    const { rerender } = render(<ResolutionPicker data-testid="res" label="Size" value={{ viewport: "tablet", w: 768, h: 1024 }} onChange={onChange} />);
    // The tablet class's default size is the iPad preset, under its old id.
    expect(picker().dataset.value).toBe("tablet");
    fireEvent.click(screen.getByRole("button", { name: "Rotate to landscape" }));
    expect(onChange).toHaveBeenLastCalledWith("ipad:landscape");
    fireEvent.click(item(/^Pixel 8/));
    expect(onChange).toHaveBeenLastCalledWith("pixel-8");
    fireEvent.click(item(/^Laptop 1366/));
    expect(onChange).toHaveBeenLastCalledWith("laptop-1366");

    rerender(<ResolutionPicker data-testid="res" label="Size" value={{ viewport: "tablet", w: 1024, h: 768 }} onChange={onChange} />);
    expect(picker().dataset.value).toBe("ipad:landscape");
    expect(screen.getByRole("button", { name: "Rotate to portrait" }).getAttribute("aria-pressed")).toBe("true");
    expect(item(/^iPad Pro 12\.9/).textContent).toContain("1366×1024");
    fireEvent.click(item(/^iPhone 15 Pro Max/));
    expect(onChange).toHaveBeenLastCalledWith("iphone-15-pro-max:landscape");
  });

  it("offers Custom, and names a size no preset has", () => {
    const onChange = vi.fn();
    const { rerender } = render(<ResolutionPicker data-testid="res" label="Size" allowCustom value={{ viewport: "phone", w: 390, h: 844 }} onChange={onChange} />);
    fireEvent.click(item(/^Custom/));
    expect(onChange).toHaveBeenLastCalledWith("custom");
    rerender(<ResolutionPicker data-testid="res" label="Size" allowCustom value={{ viewport: "custom", w: 1000, h: 600 }} onChange={onChange} />);
    expect(picker().dataset.value).toBe("custom");
    expect(screen.getByRole("button", { name: /^Size/ }).textContent).toContain("Custom1000×600");
    rerender(<ResolutionPicker data-testid="res" label="Size" emptyLabel="Fit" value={{ viewport: "custom", w: 0, h: 0 }} onChange={onChange} />);
    expect(screen.getByRole("button", { name: /^Size/ }).textContent).toContain("Fit");
  });
});
