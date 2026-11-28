import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickDesign } from "./QuickDesign.js";
import type { Token } from "./tokens.js";

const TOKENS: Token[] = [
  { name: "--tp-space-gutter", value: "20px" },
  { name: "--tp-space-card", value: "24px" },
  { name: "--space-1", value: "4px" },
  { name: "--space-2", value: "8px" },
  { name: "--space-3", value: "12px" },
  { name: "--radius-sm", value: "4px" },
  { name: "--radius-md", value: "6px" },
  { name: "--text-sm", value: "12px" },
  { name: "--text-md", value: "14px" },
  ...Array.from({ length: 9 }, (_, i) => ({ name: `--tp-color-${i}`, value: `#00000${i}` })),
] as Token[];

const COMPUTED = {
  padding: "8px",
  "padding-top": "8px",
  "padding-right": "8px",
  "padding-bottom": "8px",
  "padding-left": "8px",
  "border-radius": "5px",
  "background-color": "rgb(0, 0, 3)",
  color: "rgb(1, 2, 3)",
  "font-size": "14px",
  "font-weight": "400",
  width: "100px",
  height: "40px",
};

async function setup(computed: Record<string, string> = COMPUTED) {
  const onPick = vi.fn();
  const loadTokens = () => Promise.resolve({ tokens: TOKENS });
  render(<QuickDesign computed={computed} loadTokens={loadTokens} onPick={onPick} />);
  await act(async () => {});
  return onPick;
}

describe("QuickDesign (Ink: one control per property)", () => {
  afterEach(cleanup);

  it("shows one field per property, not a wall of chips: the token and its value, or the raw value marked off-system", async () => {
    await setup();
    expect(document.querySelector(".ip-quick-chip")).toBeNull();
    const padding = screen.getByTestId("quick-padding");
    expect(padding.textContent).toContain("space-2");
    expect(padding.textContent).toContain("8px");
    const radius = screen.getByTestId("quick-radius");
    expect(radius.textContent).toContain("5px");
    expect(within(radius).getByRole("img", { name: "off-system" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Use radius-/ })).toBeTruthy();
    expect(screen.getByTestId("colour-fill").textContent).toContain("tp-color-3");
  });

  it("the chevron opens the token menu: grouped, the current one ticked, each with its value; a pick applies it", async () => {
    const onPick = await setup();
    fireEvent.click(screen.getByTestId("quick-padding"));
    const current = screen.getByRole("button", { name: "--space-2" });
    expect(current.getAttribute("aria-pressed")).toBe("true");
    expect(current.textContent).toContain("8px");
    expect(screen.getByText("tp-space")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "--tp-space-card" }));
    expect(onPick).toHaveBeenLastCalledWith({ prop: "padding", value: "var(--tp-space-card)", token: "--tp-space-card" });
    expect(screen.getByTestId("quick-padding").getAttribute("aria-expanded")).toBe("false");
  });

  it("Custom… turns the field into a text input; Enter applies the raw value", async () => {
    const onPick = await setup();
    fireEvent.click(screen.getByTestId("quick-font-size"));
    fireEvent.click(screen.getByRole("button", { name: "Custom…" }));
    const input = screen.getByLabelText("Size custom value");
    fireEvent.change(input, { target: { value: "15px" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ prop: "font-size", value: "15px" }));
  });

  it("the ghost suggestion applies the nearest token", async () => {
    const onPick = await setup();
    fireEvent.click(screen.getByRole("button", { name: /^Use radius-/ }));
    expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ prop: "border-radius", token: expect.stringMatching(/^--radius-/) }));
  });

  it("padding with different sides shows one field per side on a 2-column grid; a side pick keeps the others", async () => {
    const onPick = await setup({ ...COMPUTED, padding: "8px 12px", "padding-right": "12px", "padding-left": "12px" });
    const sides = screen.getByRole("group", { name: "Padding sides" });
    expect(sides.className).toContain("ip-grid2");
    fireEvent.click(screen.getByTestId("quick-padding-left"));
    fireEvent.click(screen.getByRole("button", { name: "--space-1" }));
    expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ prop: "padding", value: "8px 12px 8px var(--space-1)" }));
  });

  it("over 8 tokens the menu is searchable; Weight is a menu-select too", async () => {
    const onPick = await setup();
    fireEvent.click(screen.getByTestId("colour-text-colour"));
    expect(screen.getByPlaceholderText("Search tokens")).toBeTruthy();
    fireEvent.click(screen.getByTestId("quick-font-weight"));
    fireEvent.click(screen.getByRole("button", { name: "600" }));
    expect(onPick).toHaveBeenLastCalledWith({ prop: "font-weight", value: "600" });
  });

  it("arrow keys move between the menu's items", async () => {
    await setup();
    fireEvent.click(screen.getByTestId("quick-radius"));
    const first = screen.getByRole("button", { name: "--radius-sm" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "--radius-md" }));
  });
});
