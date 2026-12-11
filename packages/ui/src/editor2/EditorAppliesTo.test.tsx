// The new editor's Applies to (#547, master doc › E09 Inspector IN-4) under jsdom: This one · Like this · Component as
// a radio group with their counts, a click and ← → pick, and a segment that can't be picked stays in place,
// aria-disabled, with a tooltip that says why.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  AppliesTo,
  appliesOptions,
  validAppliesTo,
  type AppliesToChoice,
} from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => cleanup());

function mount(canCarry: boolean, value?: AppliesToChoice) {
  const onChange = vi.fn();
  const facts = { canCarry, likeThis: 3, uses: 11 };
  render(
    <AppliesTo
      options={appliesOptions(facts)}
      value={value ?? validAppliesTo(null, facts)}
      onChange={onChange}
    />,
  );
  return { onChange };
}

const seg = (id: string) => screen.getByTestId(`editor-applies-${id}`);

describe("AppliesTo", () => {
  it("shows This one, Like this and Everywhere (V3-07; the Component choice) with their counts, the default (Like this) checked", () => {
    mount(true);
    const group = screen.getByRole("radiogroup", { name: "Applies to" });
    expect(
      [...group.querySelectorAll("[role=radio]")].map((r) => r.textContent),
    ).toEqual(["This one", "Like this3", "Everywhere11"]);
    expect(seg("like").getAttribute("aria-checked")).toBe("true");
    expect(seg("like").tabIndex).toBe(0);
    expect(seg("component").tabIndex).toBe(-1);
  });

  it("picks on a click and with ← →", () => {
    const { onChange } = mount(true, "one");
    fireEvent.click(seg("component"));
    expect(onChange).toHaveBeenLastCalledWith("component");
    fireEvent.keyDown(seg("one"), { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("like");
    fireEvent.keyDown(seg("one"), { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("component");
  });

  it("defaults to Component when nothing at the call site can carry the edit, and the instance segments can't be picked", () => {
    const { onChange } = mount(false);
    expect(seg("component").getAttribute("aria-checked")).toBe("true");
    for (const id of ["one", "like"]) {
      expect(seg(id).getAttribute("aria-disabled")).toBe("true");
      expect(seg(id).title).toMatch(/call site/);
      fireEvent.click(seg(id));
    }
    fireEvent.keyDown(seg("component"), { key: "ArrowLeft" });
    expect(onChange).not.toHaveBeenCalled();
  });
});
