import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TidyUp } from "./TidyUp.js";
import { tidyPlan, type TidyPlan } from "./tidyModel.js";

afterEach(cleanup);

const TOKENS = [
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--space-3", value: "12px", file: "src/tokens.css" },
  { name: "--space-4", value: "16px", file: "src/tokens.css" },
];

function plan(parentDisplay: string): TidyPlan {
  const p = tidyPlan(
    [
      { key: "a", rect: { x: 0, y: 0, width: 200, height: 100 }, margin: "0px", parentDisplay, parentDirection: "column", parent: "p" },
      { key: "b", rect: { x: 0, y: 112, width: 200, height: 100 }, margin: "12px 0px 0px", parentDisplay, parentDirection: "column", parent: "p" },
      { key: "c", rect: { x: 0, y: 228, width: 200, height: 100 }, margin: "16px 0px 10px", parentDisplay, parentDirection: "column", parent: "p" },
      { key: "d", rect: { x: 0, y: 338, width: 200, height: 100 }, margin: "0px", parentDisplay, parentDirection: "column", parent: "p" },
    ],
    TOKENS,
  );
  if ("reason" in p) throw new Error(p.reason);
  return p;
}

function Harness({ p, onApply, others }: { p: TidyPlan; onApply: (token: string) => void; others?: number }) {
  const [token, setToken] = useState(p.token);
  return <TidyUp plan={p} count={4} parentLabel="InvoiceCards" {...(others !== undefined ? { others } : {})} token={token} onToken={setToken} onApply={() => onApply(token)} />;
}

describe("TidyUp", () => {
  it("shows the spacings now and the nearest token, and applies the chosen one", () => {
    const onApply = vi.fn();
    render(<Harness p={plan("flex")} onApply={onApply} />);
    expect(screen.getByTestId("tidy-spacings").textContent).toBe("12, 16, 10 px");
    const select = screen.getByTestId("tidy-gap-token");
    expect(select.textContent).toContain("space-3");
    fireEvent.click(select);
    expect(screen.getByRole("button", { name: "--space-3" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "--space-3" }).textContent).toContain("12px · nearest");
    fireEvent.click(select);
    expect(screen.getByText(/gap on InvoiceCards/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tidy up" }));
    expect(onApply).toHaveBeenLastCalledWith("--space-3");
    fireEvent.click(select);
    fireEvent.click(screen.getByRole("button", { name: "--space-4" }));
    fireEvent.click(screen.getByRole("button", { name: "Tidy up" }));
    expect(onApply).toHaveBeenLastCalledWith("--space-4");
  });

  it("says a block parent becomes flex and that other children get the gap too", () => {
    render(<Harness p={plan("block")} onApply={() => undefined} others={2} />);
    expect(screen.getByText(/The parent becomes a flex column/)).toBeTruthy();
    expect(screen.getByText(/other 2 children|2 other children/)).toBeTruthy();
  });

  it("is disabled while busy", () => {
    const p = plan("flex");
    render(<TidyUp plan={p} count={4} token={p.token} onToken={() => undefined} onApply={() => undefined} busy />);
    expect((screen.getByRole("button", { name: "Tidy up" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
