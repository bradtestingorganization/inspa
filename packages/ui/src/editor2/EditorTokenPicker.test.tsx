// The new editor's token picker (#547, master doc › E09 Inspector IN-14) under jsdom: search by name lists the
// matches with their uses, the current token is checked, ↑ ↓ preview, ↵ applies, Esc closes, an off-token value gets
// Suggested first and "Use a raw value…" (flagged), and "Propose a new token…" is disabled.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TokenPicker, type FieldValue, type Token } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";

const COLOUR: Token[] = [
  { name: "--color-danger", value: "#b42318", group: "Colour", uses: 3 },
  { name: "--color-danger-bg", value: "#fdeceb", group: "Colour", uses: 1 },
  { name: "--color-ok", value: "#1e7a4a", group: "Colour" },
];

afterEach(() => cleanup());

function mount(value: FieldValue) {
  const onPick = vi.fn();
  const onPreview = vi.fn();
  const onClose = vi.fn();
  render(
    <TokenPicker anchor={null} name="Fill" value={value} tokens={COLOUR} kind="Colour" swatches onPick={onPick} onPreview={onPreview} onClose={onClose} />,
  );
  const search = screen.getByRole("combobox", { name: "Search tokens" });
  return { onPick, onPreview, onClose, search };
}

const names = () => screen.getAllByTestId("editor-tokpick-token").map((o) => o.querySelector(".n")!.textContent);

// V3-07 Token picker (1 Dec, over E09): a colour field's tokens are swatches, 8 to a row, named as people read them (no
// dashes); the focused swatch is the option that is aria-selected (it starts on the current token, or on the nearest
// one for an off-token value); ← → move by one and ↑ ↓ by a row; the focused token's name and value read under the grid.
describe("TokenPicker", () => {
  it("shows the field's tokens as swatches, focus on the current one, the search focused", () => {
    const { search } = mount({ token: COLOUR[1]! });
    expect(document.activeElement).toBe(search);
    expect(names()).toEqual(["color-danger", "color-danger-bg", "color-ok"]);
    const rows = screen.getAllByTestId("editor-tokpick-token");
    expect(rows.map((r) => r.getAttribute("data-token"))).toEqual(COLOUR.map((t) => t.name));
    expect(rows[1]!.getAttribute("aria-selected")).toBe("true");
    expect(rows[1]!.hasAttribute("data-highlighted")).toBe(true);
    expect(rows[0]!.getAttribute("aria-label")).toBe("color-danger, #b42318");
    expect(document.querySelector(".ed-tokpick-focus")!.textContent).toBe("color-danger-bg#fdeceb");
    expect(screen.getByTestId("editor-tokpick-propose").getAttribute("aria-disabled")).toBe("true");
  });

  it("search narrows by name; → previews, ↵ applies", () => {
    const { search, onPick, onPreview } = mount({ token: COLOUR[2]! });
    fireEvent.change(search, { target: { value: "dang" } });
    expect(names()).toEqual(["color-danger", "color-danger-bg"]);
    fireEvent.keyDown(search, { key: "ArrowRight" });
    expect(onPreview).toHaveBeenLastCalledWith({ token: COLOUR[1] });
    // ↓ is a row of 8: there is none, so it holds.
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith({ token: COLOUR[1] });
  });

  it("an off-token value: focus starts on the nearest token, and the raw value is flagged", () => {
    const { search, onPick } = mount({ raw: "rgb(181, 36, 25)" });
    const rows = screen.getAllByTestId("editor-tokpick-token");
    expect(rows[0]!.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("editor-tokpick-raw").textContent).toContain("flagged");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith({ token: COLOUR[0] });
  });

  it("applying the current token only closes: no write, so no agent run (#312)", () => {
    const { search, onPick, onClose } = mount({ token: COLOUR[1]! });
    // The current token is highlighted on open, so ↵ straight away is the likeliest way to hit it.
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
    fireEvent.click(screen.getAllByTestId("editor-tokpick-token")[1]!);
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(2);
    // Another token still applies.
    fireEvent.click(screen.getAllByTestId("editor-tokpick-token")[0]!);
    expect(onPick).toHaveBeenCalledWith({ token: COLOUR[0] });
  });

  it("Esc closes; Propose never applies", () => {
    const { search, onClose, onPick } = mount({ token: COLOUR[0]! });
    fireEvent.click(screen.getByTestId("editor-tokpick-propose"));
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
