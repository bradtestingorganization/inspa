/** Scope chip (#237): the chip in the Design head, and its click going to the Apply at row. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BreakpointScopeRow } from "./BreakpointScopeRow.js";
import { ScopeChip } from "./ScopeChip.js";
import type { Token } from "./tokens.js";

afterEach(cleanup);

const TOKENS: Token[] = [{ name: "--breakpoint-md", value: "768px", file: "src/tokens.css" }];
const md = { width: 768, from: { width: 768, query: "token" as const, file: "src/tokens.css" } };

describe("ScopeChip", () => {
  it("names the app's breakpoint (from its token) and the forced theme", async () => {
    const loadTokens = vi.fn(() => Promise.resolve({ tokens: TOKENS }));
    render(<ScopeChip scope="below" breakpoint={md} theme="dark" loadTokens={loadTokens} />);
    expect(await screen.findByText("md · dark")).toBeTruthy();
    expect(screen.getByTestId("scope-chip").getAttribute("title")).toContain("@media (max-width: 768px)");
  });

  it("follows the scope and the theme", () => {
    const { rerender } = render(<ScopeChip scope="below" breakpoint={{ width: 390 }} theme="light" />);
    expect(screen.getByTestId("scope-chip").textContent).toBe("≤ 390px · light");
    rerender(<ScopeChip scope="all" breakpoint={{ width: 390 }} theme={null} />);
    expect(screen.getByTestId("scope-chip").textContent).toBe("All sizes · all themes");
    rerender(<ScopeChip scope="below" breakpoint={{ width: 390 }} theme="dark" simple />);
    expect(screen.getByTestId("scope-chip").textContent).toBe("Phone size · dark");
  });

  it("does not load tokens when the breakpoint is the canvas width", () => {
    const loadTokens = vi.fn(() => Promise.resolve({ tokens: TOKENS }));
    render(<ScopeChip scope="below" breakpoint={{ width: 390 }} theme={null} loadTokens={loadTokens} />);
    expect(loadTokens).not.toHaveBeenCalled();
  });

  it("desktop-wide (no Apply at row): a plain badge, not a button", () => {
    render(<ScopeChip scope="all" breakpoint={null} theme="dark" />);
    const chip = screen.getByTestId("scope-chip");
    expect(chip.tagName).toBe("SPAN");
    expect(chip.textContent).toBe("All sizes · dark");
  });

  it("clicking it goes to the Apply at row and focuses its current choice", () => {
    render(
      <>
        <ScopeChip scope="below" breakpoint={{ width: 390 }} theme={null} />
        <BreakpointScopeRow scope="below" breakpoint={{ width: 390 }} rule={null} onScope={() => undefined} />
      </>,
    );
    const scrolled = vi.fn();
    screen.getByTestId("breakpoint-scope").scrollIntoView = scrolled;
    fireEvent.click(screen.getByRole("button", { name: "Edits apply at: ≤ 390px · all themes" }));
    expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });
    expect(document.activeElement?.textContent).toBe("This size and below (≤ 390px)");
  });
});
