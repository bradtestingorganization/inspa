import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BoxModel } from "./BoxModel.js";
import type { StyleChange } from "./protocol.js";

afterEach(cleanup);

const TOKENS = [
  { name: "--space-2", value: "8px", file: "t.css" },
  { name: "--space-3", value: "12px", file: "t.css" },
  { name: "--space-4", value: "16px", file: "t.css" },
];
const COMPUTED = { padding: "8px 16px", margin: "0px", border: "1px solid rgb(0, 0, 0)", width: "120px", height: "32px" };

function Harness({ onSet }: { onSet: (prop: string, c: StyleChange | null) => void }) {
  const [changes, setChanges] = useState<Record<string, StyleChange | undefined>>({});
  return (
    <BoxModel
      computed={COMPUTED}
      padding={changes.padding}
      margin={changes.margin}
      tokens={TOKENS}
      onSet={(prop, c) => {
        onSet(prop, c);
        setChanges((x) => ({ ...x, [prop]: c ?? undefined }));
      }}
    />
  );
}

describe("BoxModel (#311)", () => {
  it("labels each side with its token and shows the content size", () => {
    render(<Harness onSet={() => {}} />);
    expect(screen.getByRole("button", { name: /^Padding top\b/ }).textContent).toBe("space-2");
    expect(screen.getByRole("button", { name: /^Padding left\b/ }).textContent).toBe("space-4");
    expect(screen.getByRole("button", { name: /^Margin top\b/ }).textContent).toBe("0");
    expect(screen.getByTestId("box-content").textContent).toBe("120 × 32");
  });

  it("puts each side's visible value in its accessible name (WCAG 2.5.3, #1004)", () => {
    render(<Harness onSet={() => {}} />);
    expect(screen.getByTestId("box-padding-top").getAttribute("aria-label")).toBe("Padding top space-2");
    expect(screen.getByTestId("box-margin-top").getAttribute("aria-label")).toBe("Margin top 0");
  });

  it("picking a token for one side changes only that side of the shorthand", () => {
    const onSet = vi.fn();
    render(<Harness onSet={onSet} />);
    fireEvent.click(screen.getByRole("button", { name: /^Padding left\b/ }));
    const edit = screen.getByRole("group", { name: "Edit padding left" });
    fireEvent.click(within(edit).getByTestId("box-padding-left-token"));
    fireEvent.click(within(edit).getByRole("button", { name: "--space-3" }));
    expect(onSet).toHaveBeenLastCalledWith("padding", { prop: "padding", value: "8px 16px 8px var(--space-3)" });
    expect(screen.getByRole("button", { name: /^Padding left\b/ }).textContent).toBe("space-3");
    expect(screen.getByRole("button", { name: /^Padding right\b/ }).textContent).toBe("space-4");
  });

  it("steps one side along the scale", () => {
    const onSet = vi.fn();
    render(<Harness onSet={onSet} />);
    fireEvent.click(screen.getByRole("button", { name: /^Padding top\b/ }));
    fireEvent.click(screen.getByRole("button", { name: "Larger padding top" }));
    expect(onSet).toHaveBeenLastCalledWith("padding", { prop: "padding", value: "var(--space-3) 16px 8px" });
    fireEvent.click(screen.getByRole("button", { name: "Smaller padding top" }));
    expect(onSet).toHaveBeenLastCalledWith("padding", { prop: "padding", value: "var(--space-2) 16px 8px" });
    expect(screen.getByRole("button", { name: /^Padding top\b/ }).textContent).toBe("space-2");
  });

  it("flags a raw off-scale side and offers the nearest token", () => {
    const onSet = vi.fn();
    render(<BoxModel computed={{ ...COMPUTED, margin: "10px" }} tokens={TOKENS} onSet={onSet} />);
    const side = screen.getByRole("button", { name: /^Margin bottom\b/ });
    expect(side.getAttribute("data-off")).toBe("true");
    fireEvent.click(side);
    const suggest = within(screen.getByRole("group", { name: "Edit margin bottom" })).getByRole("button", { name: /^use --space-/ });
    fireEvent.click(suggest);
    expect(onSet.mock.calls.at(-1)![0]).toBe("margin");
    expect(onSet.mock.calls.at(-1)![1].value).toMatch(/^10px 10px var\(--space-[23]\)$/);
  });
});
