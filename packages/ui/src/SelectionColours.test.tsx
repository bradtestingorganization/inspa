import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SelectionColourRequest } from "./api.js";
import { outsideCount, rulesToRewrite, SelectionColours } from "./SelectionColours.js";
import { PROTOCOL_VERSION, type SelectionColour, type UiToOverlayMessage } from "./protocol.js";

afterEach(cleanup);

const ORIGIN = "http://localhost:5173";
const COLOURS: SelectionColour[] = [
  {
    colour: "--color-ink-muted",
    kind: "token",
    value: "#5b6070",
    count: 3,
    rules: [
      { file: "src/billing/InvoiceTable.css", selector: ".invoice-table th", inside: 2, outside: 0 },
      { file: "src/App.css", selector: ".muted", inside: 1, outside: 4 },
    ],
  },
  { colour: "rgb(227, 229, 234)", kind: "raw", value: "rgb(227, 229, 234)", count: 1, rules: [{ file: "src/billing/InvoiceTable.css", selector: ".invoice-table td", inside: 1, outside: 0 }] },
];
const TOKENS = [
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
  { name: "--color-ink-muted", value: "#5b6070", file: "src/tokens.css" },
  { name: "--space-3", value: "12px", file: "src/tokens.css" },
];

function setup() {
  const sent: UiToOverlayMessage[] = [];
  const apply = vi.fn((req: SelectionColourRequest) => Promise.resolve({ files: ["src/billing/InvoiceTable.css"], count: req.rules.length, message: "Selection colours: done", step: 1 }));
  const onApplied = vi.fn();
  render(
    <SelectionColours
      appOrigin={ORIGIN}
      send={(m) => sent.push(m)}
      selectionKey="src/billing/InvoiceTable.tsx:11:5"
      loadTokens={() => Promise.resolve({ tokens: TOKENS })}
      apply={apply}
      route={() => ({ route: "/invoices" })}
      onApplied={onApplied}
    />,
  );
  const answer = () =>
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { origin: ORIGIN, data: { type: "inspa:selection-colours-result", version: PROTOCOL_VERSION, colours: COLOURS } }));
    });
  return { sent, apply, onApplied, answer };
}

describe("SelectionColours (#515)", () => {
  it("counts shared rules and picks the rules to rewrite", () => {
    expect(outsideCount(COLOURS[0]!)).toBe(4);
    expect(rulesToRewrite(COLOURS[0]!, false)).toEqual([{ file: "src/billing/InvoiceTable.css", selector: ".invoice-table th" }]);
    expect(rulesToRewrite(COLOURS[0]!, true)).toHaveLength(2);
  });

  it("scans on mount and lists each colour with its token or off-token raw value, count and outside reach", async () => {
    const { sent, answer } = setup();
    expect(sent[0]).toEqual({ type: "inspa:selection-colours", version: PROTOCOL_VERSION, scan: true });
    expect(screen.getByText("Reading colours…")).toBeTruthy();
    answer();
    const rows = screen.getByTestId("selection-colours").querySelectorAll("li");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("--color-ink-muted");
    expect(rows[0]!.textContent).toContain("3 uses");
    expect(rows[0]!.textContent).toContain("also used by 4 elements outside");
    expect(rows[1]!.getAttribute("data-kind")).toBe("raw");
    expect(rows[1]!.textContent).toContain("off-token");
    expect(rows[1]!.textContent).toContain("1 use");
  });

  it("previews a choice live, skips shared rules by default, and applies as one request", async () => {
    const { sent, apply, onApplied, answer } = setup();
    answer();
    fireEvent.click(screen.getByText("--color-ink-muted"));
    fireEvent.click(await screen.findByTestId("colours-change-to"));
    const ink = await screen.findByRole("button", { name: "--color-ink" });
    expect(document.querySelectorAll(".ip-fsel-item")).toHaveLength(1); // --color-ink only (not itself, not spacing)
    fireEvent.click(ink);
    expect(sent.at(-1)).toEqual({ type: "inspa:selection-colours", version: PROTOCOL_VERSION, preview: { from: "--color-ink-muted", to: "--color-ink" } });
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Apply"));
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
    expect(apply).toHaveBeenCalledWith({ from: "--color-ink-muted", to: "--color-ink", rules: [{ file: "src/billing/InvoiceTable.css", selector: ".invoice-table th" }], route: "/invoices" });
    expect(sent.at(-1)).toEqual({ type: "inspa:selection-colours", version: PROTOCOL_VERSION, preview: null });
  });

  it("rewrites shared rules only when the designer chooses to", async () => {
    const { apply, answer } = setup();
    answer();
    fireEvent.click(screen.getByText("--color-ink-muted"));
    fireEvent.click(await screen.findByTestId("colours-change-to"));
    fireEvent.click(await screen.findByRole("button", { name: "--color-ink" }));
    fireEvent.click(screen.getByLabelText("Rewrite them too"));
    fireEvent.click(screen.getByText("Apply"));
    await waitFor(() => expect(apply).toHaveBeenCalled());
    expect(apply.mock.calls[0]![0].rules).toHaveLength(2);
  });
});
