import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GridControls } from "./GridControls.js";
import type { StyleChange } from "./protocol.js";

afterEach(cleanup);

const TOKENS = [
  { name: "--space-2", value: "8px", file: "t.css" },
  { name: "--space-3", value: "12px", file: "t.css" },
  { name: "--space-4", value: "16px", file: "t.css" },
];

function Harness({ computed, onSet }: { computed: Record<string, string>; onSet: (prop: string, c: StyleChange | null) => void }) {
  const [changes, setChanges] = useState<StyleChange[]>([]);
  return (
    <GridControls
      computed={computed}
      changes={changes}
      tokens={TOKENS}
      disabled={false}
      onSet={(prop, c) => {
        onSet(prop, c);
        setChanges((xs) => [...xs.filter((x) => x.prop !== prop), ...(c ? [c] : [])]);
      }}
    />
  );
}

const GRID = {
  display: "grid",
  "grid-template-columns": "200px 200px 200px",
  "grid-template-rows": "80px",
  "column-gap": "16px",
  "row-gap": "16px",
  "parent-display": "block",
  "child-count": "3",
  "child-boxes": "0,0,200,80;216,0,200,80;432,0,200,80",
};

describe("GridControls (#429)", () => {
  it("renders nothing for a leaf that isn't in a grid", () => {
    const { container } = render(<Harness computed={{ display: "block", "child-count": "0", "parent-display": "block" }} onSet={vi.fn()} />);
    expect(container.innerHTML).toBe("");
  });

  it("steps a grid's columns 3 → 2 as repeat(2, minmax(0, 1fr)), and back to the code with revert", () => {
    const onSet = vi.fn();
    render(<Harness computed={GRID} onSet={onSet} />);
    expect(screen.getByTestId("grid-columns-count").textContent).toBe("3");
    fireEvent.click(screen.getByRole("button", { name: "Fewer columns" }));
    expect(onSet).toHaveBeenLastCalledWith("grid-template-columns", { prop: "grid-template-columns", value: "repeat(2, minmax(0, 1fr))" });
    expect(screen.getByTestId("grid-columns-count").textContent).toBe("2");
    expect((screen.getByLabelText("Columns template") as HTMLInputElement).value).toBe("repeat(2, minmax(0, 1fr))");
    fireEvent.click(screen.getByRole("button", { name: "Revert columns" }));
    expect(onSet).toHaveBeenLastCalledWith("grid-template-columns", null);
    expect(screen.getByTestId("grid-columns-count").textContent).toBe("3");
  });

  it("takes a custom template typed in the text field", () => {
    const onSet = vi.fn();
    render(<Harness computed={GRID} onSet={onSet} />);
    fireEvent.change(screen.getByLabelText("Columns template"), { target: { value: "220px 1fr" } });
    expect(onSet).toHaveBeenLastCalledWith("grid-template-columns", { prop: "grid-template-columns", value: "220px 1fr" });
    expect(screen.getByTestId("grid-columns-count").textContent).toBe("2");
  });

  it("rows are optional: stepping below one goes back to implicit rows", () => {
    const onSet = vi.fn();
    render(<Harness computed={GRID} onSet={onSet} />);
    fireEvent.click(screen.getByRole("button", { name: "More rows" }));
    expect(onSet).toHaveBeenLastCalledWith("grid-template-rows", { prop: "grid-template-rows", value: "repeat(2, minmax(0, 1fr))" });
    fireEvent.click(screen.getByRole("button", { name: "Fewer rows" }));
    fireEvent.click(screen.getByRole("button", { name: "Fewer rows" }));
    expect(onSet).toHaveBeenLastCalledWith("grid-template-rows", { prop: "grid-template-rows", value: "none" });
    expect(screen.getByTestId("grid-rows-count").textContent).toBe("Auto");
  });

  it("column and row gaps step through the spacing tokens", () => {
    const onSet = vi.fn();
    render(<Harness computed={GRID} onSet={onSet} />);
    expect(screen.getByTestId("token-column-gap").textContent).toBe("--space-4");
    fireEvent.click(screen.getByRole("button", { name: "Smaller column gap" }));
    expect(onSet).toHaveBeenLastCalledWith("column-gap", { prop: "column-gap", value: "var(--space-3)", token: "--space-3" });
    fireEvent.click(screen.getByTestId("token-select-row-gap"));
    fireEvent.click(screen.getByRole("button", { name: "--space-2" }));
    expect(onSet).toHaveBeenLastCalledWith("row-gap", { prop: "row-gap", value: "var(--space-2)", token: "--space-2" });
  });

  it("Convert to grid on a flex row writes display, the visual columns and the gap token together", () => {
    const onSet = vi.fn();
    render(
      <Harness
        computed={{ display: "flex", gap: "16px", "parent-display": "block", "child-count": "3", "child-boxes": "0,0,90,40;106,0,90,40;212,0,90,40" }}
        onSet={onSet}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Convert to grid" }));
    expect(onSet.mock.calls).toEqual([
      ["display", { prop: "display", value: "grid" }],
      ["grid-template-columns", { prop: "grid-template-columns", value: "repeat(3, minmax(0, 1fr))" }],
      ["gap", { prop: "gap", value: "var(--space-4)", token: "--space-4" }],
    ]);
    // The pending display: grid turns the controls into the grid ones.
    expect(screen.queryByRole("button", { name: "Convert to grid" })).toBeNull();
    expect(screen.getByTestId("grid-columns-count").textContent).toBe("3");
  });

  it("a grid child gets Span, limited to the parent's columns", () => {
    const onSet = vi.fn();
    render(
      <Harness
        computed={{ display: "block", "child-count": "0", "parent-display": "grid", "parent-grid-template-columns": "200px 200px", "parent-grid-template-rows": "80px", "grid-column": "auto", "grid-row": "auto" }}
        onSet={onSet}
      />,
    );
    expect(screen.getByTestId("grid-column-span").textContent).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "Larger column span" }));
    expect(onSet).toHaveBeenLastCalledWith("grid-column", { prop: "grid-column", value: "span 2" });
    expect((screen.getByRole("button", { name: "Larger column span" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Larger row span" }));
    expect(onSet).toHaveBeenLastCalledWith("grid-row", { prop: "grid-row", value: "span 2" });
    fireEvent.click(screen.getByRole("button", { name: "Smaller column span" }));
    expect(onSet).toHaveBeenLastCalledWith("grid-column", null);
  });
});
