import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ColorField, toHex } from "./ColorField.js";

const TOKENS = Array.from({ length: 10 }, (_, i) => ({ name: `--color-${i}`, value: `#00000${i}`, kind: "color" as const }));

describe("ColorField", () => {
  it("is one swatch until opened; then Design system lists the tokens, searchable, and a pick closes it", () => {
    const onToken = vi.fn();
    render(<ColorField label="Background" value="#000001" options={TOKENS as never} token="--color-1" onToken={onToken} onCustom={() => {}} />);
    expect(screen.queryByRole("button", { name: "Background --color-3" })).toBeNull();
    fireEvent.click(screen.getByTestId("colour-background"));
    expect(screen.getByRole("tab", { name: "Design system" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "Background --color-1" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(screen.getByPlaceholderText("Search tokens"), { target: { value: "color-3" } });
    expect(screen.queryByRole("button", { name: "Background --color-1" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Background --color-3" }));
    expect(onToken).toHaveBeenCalledWith("--color-3");
    expect(screen.getByTestId("colour-background").getAttribute("aria-expanded")).toBe("false");
  });

  it("Picker is the Ink picker: it starts at the value and a typed hex sets a custom colour", () => {
    const onCustom = vi.fn();
    render(<ColorField label="Text colour" value="rgb(255, 0, 16)" options={TOKENS as never} token={null} onToken={() => {}} onCustom={onCustom} />);
    fireEvent.click(screen.getByTestId("colour-text-colour"));
    fireEvent.click(screen.getByRole("tab", { name: "Picker" }));
    expect(document.querySelector('input[type="color"]')).toBeNull();
    const hex = screen.getByLabelText("Text colour hex") as HTMLInputElement;
    expect(hex.value).toBe("#ff0010");
    fireEvent.change(hex, { target: { value: "#123456" } });
    fireEvent.keyDown(hex, { key: "Enter" });
    expect(onCustom).toHaveBeenLastCalledWith("#123456");
  });

  it("field draws the token: swatch, name and resolved value", () => {
    render(<ColorField field label="Fill" value="var(--color-2)" options={TOKENS as never} token="--color-2" onToken={() => {}} onCustom={() => {}} />);
    const trigger = screen.getByTestId("colour-fill");
    expect(trigger.textContent).toContain("color-2");
    expect(trigger.textContent).toContain("#000002");
    expect(trigger.querySelector(".ip-fsel-swatch")).not.toBeNull();
  });

  it("toHex reads hex and rgb, else black", () => {
    expect(toHex("#abc")).toBe("#aabbcc");
    expect(toHex("rgba(1, 2, 3, 0.5)")).toBe("#010203");
    expect(toHex("var(--x)")).toBe("#000000");
  });
});
