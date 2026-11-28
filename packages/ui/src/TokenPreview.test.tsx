import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Token } from "./tokens.js";
import { TokenPreview } from "./TokenPreview.js";
import { TokensPanel } from "./TokensPanel.js";

afterEach(cleanup);

const tk = (name: string, value: string): Token => ({ name, value, file: "src/tokens.css" });

const TOKENS: Token[] = [
  tk("--color-accent", "#2b59ff"),
  tk("--space-2", "8px"),
  tk("--space-huge", "12rem"),
  tk("--radius-md", "6px"),
  tk("--fs-lg", "15px"),
  tk("--font-weight-bold", "700"),
  tk("--font-sans", "Geist, sans-serif"),
  tk("--shadow-md", "0 8px 24px rgba(0, 0, 0, 0.12)"),
  tk("--dur-fast", "140ms"),
  tk("--gap", "var(--space-2)"),
];

const previewOf = (name: string) => {
  const btn = document.querySelector(`[data-token="${name}"]`)!;
  return btn.querySelector<HTMLElement>("[data-testid=token-preview]");
};

describe("TokenPreview (#750)", () => {
  it("renders a preview per kind in the Tokens panel", async () => {
    render(<TokensPanel load={async () => ({ tokens: TOKENS })} onPick={vi.fn()} />);
    await screen.findByText("--color-accent");
    // the colour keeps its swatch, no extra preview
    expect(screen.getAllByTestId("swatch")).toHaveLength(1);
    expect(previewOf("--color-accent")).toBeNull();
    const bar = previewOf("--space-2")!.querySelector<HTMLElement>(".ip-token-bar")!;
    expect(bar.style.width).toBe("8px");
    const huge = previewOf("--space-huge")!;
    expect(huge.querySelector<HTMLElement>(".ip-token-bar")!.style.width).toBe("96px");
    expect(huge.textContent).toBe("192px");
    expect(previewOf("--radius-md")!.style.borderRadius).toBe("6px");
    expect(previewOf("--fs-lg")!.style.fontSize).toBe("15px");
    expect(previewOf("--fs-lg")!.textContent).toBe("Ag");
    expect(previewOf("--font-weight-bold")!.style.fontWeight).toBe("700");
    expect(previewOf("--font-sans")!.style.fontFamily).toContain("Geist");
    expect(previewOf("--shadow-md")!.dataset.preview).toBe("shadow");
    expect(previewOf("--shadow-md")!.style.boxShadow).toContain("24px");
    expect(previewOf("--dur-fast")).toBeNull();
    // var() resolves through the list
    expect(previewOf("--gap")!.querySelector<HTMLElement>(".ip-token-bar")!.style.width).toBe("8px");
  });

  it("renders nothing for an unresolvable cycle", () => {
    const tokens = [tk("--space-a", "var(--space-b)"), tk("--space-b", "var(--space-a)")];
    const { container } = render(<TokenPreview token={tokens[0]!} tokens={tokens} />);
    expect(container.innerHTML).toBe("");
  });
});
