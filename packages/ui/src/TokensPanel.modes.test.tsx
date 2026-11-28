// Tokens tab: editing a token per mode (competitor audit #5).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Token } from "./tokens.js";
import { wireTokenEdits } from "./tokenEdits.js";
import { TokensPanel } from "./TokensPanel.js";

const TOKENS: Token[] = [
  { name: "--color-surface", value: "#ffffff", file: "src/tokens.css", themes: { dark: "#17191e" } },
  { name: "--color-ink", value: "#111111", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
];

let unwire: (() => void) | undefined;
afterEach(() => {
  cleanup();
  unwire?.();
  unwire = undefined;
});

const setup = (themes: string[] = []) => {
  let theme: string | null = null;
  const forceTheme = vi.fn((t: string | null) => {
    theme = t;
  });
  unwire = wireTokenEdits({ api: {}, forceTheme, theme: () => theme, themes });
  const onPreview = vi.fn();
  const onKeep = vi.fn(async () => {});
  render(<TokensPanel load={async () => ({ tokens: TOKENS })} onPick={vi.fn()} onPreview={onPreview} onKeep={onKeep} />);
  return { onPreview, onKeep, forceTheme, theme: () => theme };
};

describe("TokensPanel per mode", () => {
  it("shows the dark swatch beside a token that has one", async () => {
    setup();
    await screen.findByText("--color-surface");
    const modes = screen.getAllByTestId("swatch-mode");
    expect(modes.map((s) => [s.dataset.mode, s.style.background])).toEqual([["dark", "rgb(23, 25, 30)"]]);
  });

  it("Light | Dark columns: editing Dark forces dark on the canvas, Keep writes only dark, the theme comes back", async () => {
    const { onPreview, onKeep, forceTheme, theme } = setup(["dark"]);
    fireEvent.click(await screen.findByRole("button", { name: "Edit --color-surface" }));
    const light = screen.getByRole("button", { name: /^Light/ });
    const dark = screen.getByRole("button", { name: /^Dark/ });
    expect(light.getAttribute("aria-pressed")).toBe("true");
    expect(forceTheme).toHaveBeenLastCalledWith("light");
    fireEvent.click(dark);
    expect(forceTheme).toHaveBeenLastCalledWith("dark");
    const hex = screen.getByLabelText("--color-surface value") as HTMLInputElement;
    expect(hex.value).toBe("#17191e");
    fireEvent.change(hex, { target: { value: "#222222" } });
    expect(onPreview).toHaveBeenLastCalledWith("--color-surface", "#222222");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep" })));
    expect(onKeep).toHaveBeenCalledTimes(1);
    expect(onKeep).toHaveBeenCalledWith(TOKENS[0], "#222222", "dark");
    expect(screen.queryByTestId("token-edit")).toBeNull();
    // The theme forced before the edit (none) is back.
    expect(theme()).toBeNull();
  });

  it("edits both modes and keeps each one; a token without its own dark value gets one", async () => {
    const { onKeep } = setup(["dark"]);
    fireEvent.click(await screen.findByRole("button", { name: "Edit --color-ink" }));
    const hex = screen.getByLabelText("--color-ink value") as HTMLInputElement;
    fireEvent.change(hex, { target: { value: "#000000" } });
    fireEvent.click(screen.getByRole("button", { name: /^Dark/ }));
    expect(hex.value).toBe("#111111"); // inherits the base value
    fireEvent.change(hex, { target: { value: "#eeeeee" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep" })));
    expect(onKeep.mock.calls).toEqual([
      [TOKENS[1], "#000000", "base"],
      [TOKENS[1], "#eeeeee", "dark"],
    ]);
  });

  it("no themes anywhere: the one-value editor, no mode sent", async () => {
    const { onKeep } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "Edit --space-2" }));
    expect(screen.queryByTestId("token-modes")).toBeNull();
    fireEvent.change(screen.getByLabelText("--space-2 number"), { target: { value: "12" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Keep" })));
    expect(onKeep).toHaveBeenCalledWith(TOKENS[2], "12px");
  });
});
