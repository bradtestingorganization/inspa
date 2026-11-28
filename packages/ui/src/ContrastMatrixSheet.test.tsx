import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContrastMatrix } from "./ContrastMatrixSheet.js";
import { PROTOCOL_VERSION, type AuditElement, type UiToOverlayMessage } from "./protocol.js";
import { themedTokens, type Token } from "./tokens.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const TOKENS: Token[] = [
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
  { name: "--color-text", value: "var(--color-ink)", file: "src/tokens.css" },
  { name: "--color-surface", value: "#ffffff", file: "src/tokens.css" },
  { name: "--color-border", value: "#e3e5ea", file: "src/tokens.css" },
  { name: "--color-brand", value: "oklch(60% 0.2 260)", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
];

function audit(elements: AuditElement[]) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "inspa:audit", version: PROTOCOL_VERSION, url: `${APP}/`, elements }, origin: APP }));
  });
}

const cell = (fg: string, bg: string) => document.querySelector(`[data-pair="${fg}|${bg}"]`) as HTMLButtonElement | null;

describe("ContrastMatrix (#506)", () => {
  it("lists colour tokens as rows and columns with ratios and badges; unresolvable values apart", async () => {
    render(<ContrastMatrix loadTokens={() => Promise.resolve({ tokens: TOKENS })} onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId("contrast-summary").textContent).toMatch(/^4 colour tokens/));
    expect(document.querySelectorAll("tbody tr")).toHaveLength(4);
    const ink = cell("--color-ink", "--color-surface")!;
    expect(ink.textContent).toContain("Aa");
    expect(ink.textContent).toContain("19.");
    expect(ink.dataset.pass).toBe("aa");
    // The alias resolves to the same colour.
    expect(cell("--color-text", "--color-surface")!.textContent).toBe(ink.textContent);
    expect(cell("--color-border", "--color-surface")!.dataset.pass).toBe("fail");
    expect(screen.getByTestId("contrast-unresolvable").textContent).toContain("--color-brand");
    expect(screen.getByTestId("contrast-unresolvable").textContent).not.toContain("--space-2");
    // No audit data: no "used on this page" toggle; no themes: no theme switch.
    expect(screen.queryByLabelText("Only pairs used on this page")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Theme" })).toBeNull();
  });

  it("Only failing pairs hides passing cells; Only pairs used on this page appears with audit data", async () => {
    const sent: UiToOverlayMessage[] = [];
    const { unmount } = render(
      <ContrastMatrix loadTokens={() => Promise.resolve({ tokens: TOKENS })} appOrigin={APP} send={(m) => sent.push(m)} onClose={() => {}} />,
    );
    expect(sent).toContainEqual({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: true });
    await waitFor(() => expect(cell("--color-ink", "--color-surface")).not.toBeNull());

    fireEvent.click(screen.getByLabelText("Only failing pairs"));
    expect(cell("--color-ink", "--color-surface")).toBeNull();
    expect(cell("--color-border", "--color-surface")).not.toBeNull();
    fireEvent.click(screen.getByLabelText("Only failing pairs"));

    expect(screen.queryByLabelText("Only pairs used on this page")).toBeNull();
    audit([
      { src: "a.tsx:1:1", component: "A", tag: "p", count: 1, values: {}, contrast: { color: "rgb(14, 15, 18)", backgrounds: ["rgb(255, 255, 255)"], fontSize: "14px", fontWeight: "400" } },
    ]);
    fireEvent.click(await screen.findByLabelText("Only pairs used on this page"));
    expect(document.querySelectorAll("tbody tr")).toHaveLength(2); // --color-ink and its alias --color-text
    expect(cell("--color-ink", "--color-surface")).not.toBeNull();
    expect(cell("--color-border", "--color-surface")).toBeNull();
    // Both toggles: no failing pair is used on this page.
    fireEvent.click(screen.getByLabelText("Only failing pairs"));
    expect(screen.getByTestId("contrast-empty")).toBeTruthy();

    unmount();
    expect(sent).toContainEqual({ type: "inspa:get-audit", version: PROTOCOL_VERSION, on: false });
  });

  it("clicking a cell shows both tokens with values and Where used for each", async () => {
    const onWhereUsed = vi.fn();
    const { rerender } = render(<ContrastMatrix loadTokens={() => Promise.resolve({ tokens: TOKENS })} onWhereUsed={onWhereUsed} onClose={() => {}} />);
    await waitFor(() => expect(cell("--color-text", "--color-border")).not.toBeNull());
    fireEvent.click(cell("--color-text", "--color-border")!);
    const detail = screen.getByTestId("contrast-detail");
    expect(within(screen.getByTestId("contrast-text")).getByText("--color-text")).toBeTruthy();
    expect(screen.getByTestId("contrast-text").textContent).toContain("var(--color-ink) → #0e0f12");
    expect(screen.getByTestId("contrast-background").textContent).toContain("#e3e5ea");
    expect(detail.textContent).toMatch(/AA large/);
    fireEvent.click(within(detail).getByRole("button", { name: "Where used: --color-border" }));
    expect(onWhereUsed).toHaveBeenCalledWith({ name: "--color-border", value: "#e3e5ea", file: "src/tokens.css" });
    expect(screen.getByTestId("contrast-usage").textContent).toBe("Looking…");
    rerender(
      <ContrastMatrix
        loadTokens={() => Promise.resolve({ tokens: TOKENS })}
        onWhereUsed={onWhereUsed}
        usage={{ name: "--color-border", count: 3, srcs: [], properties: ["border-top-color"] }}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("contrast-usage").textContent).toBe("3 on this page"));
  });

  it("a theme switch forces the theme and recomputes from that theme's values", async () => {
    const onTheme = vi.fn();
    const dark = { "--color-ink": "#eceef2", "--color-surface": "#17191e" };
    const light = () => Promise.resolve({ tokens: TOKENS });
    const themed = () => Promise.resolve({ tokens: themedTokens(TOKENS, dark) });
    const { rerender } = render(<ContrastMatrix loadTokens={light} themes={["dark"]} theme={null} onTheme={onTheme} onClose={() => {}} />);
    await waitFor(() => expect(cell("--color-border", "--color-surface")?.dataset.pass).toBe("fail"));
    fireEvent.change(screen.getByRole("combobox", { name: "Theme" }), { target: { value: "dark" } });
    expect(onTheme).toHaveBeenCalledWith("dark");
    rerender(<ContrastMatrix loadTokens={themed} themes={["dark"]} theme="dark" onTheme={onTheme} onClose={() => {}} />);
    await waitFor(() => expect(cell("--color-border", "--color-surface")?.dataset.pass).toBe("aa"));
    expect((screen.getByRole("combobox", { name: "Theme" }) as HTMLSelectElement).value).toBe("dark");
  });
});
