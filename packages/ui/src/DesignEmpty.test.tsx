// The Design tab with nothing selected (#146): Nothing selected, the Project rows and the Design check card.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesignEmpty, DesignEmptyLive, DesignEmptyProject, NOTHING_SELECTED_HINT, type DesignEmptyApi } from "./DesignEmpty.js";
import { publishLiveCheck, publishLiveFindings } from "./designCheckBus.js";
import { depthStore } from "./modes/index.js";
import type { Token } from "./tokens.js";

afterEach(() => {
  cleanup();
  act(() => {
    publishLiveFindings(null);
    publishLiveCheck(null);
    depthStore.set("pro");
  });
});

const tokens: Token[] = [
  { name: "--brand", value: "#2448d8", file: "src/tokens.css", themes: { dark: "#6f8cff" } },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
];

const label = (row: string) => document.querySelector(`[data-row-label="${row}"]`);
const value = (row: string) => document.querySelector(`[data-row-value="${row}"]`)?.textContent;

describe("DesignEmpty (#146)", () => {
  it("says nothing is selected and how to select", () => {
    render(<DesignEmpty project={{}} check={null} />);
    expect(screen.getByText("Nothing selected")).toBeTruthy();
    expect(screen.getByText(NOTHING_SELECTED_HINT)).toBeTruthy();
    // Nothing known: no Project section, no card.
    expect(screen.queryByTestId("design-empty-project")).toBeNull();
    expect(screen.queryByTestId("design-empty-check")).toBeNull();
  });

  it("shows a row per known fact and leaves the rest out", () => {
    const { rerender } = render(<DesignEmpty project={{ framework: "Vite + React", styling: "Tailwind v4", tokens, components: 31, agent: "Claude Code" }} check={null} />);
    expect(screen.getByText("Project")).toBeTruthy();
    expect(value("Framework")).toBe("Vite + React");
    expect(value("Styling")).toBe("Tailwind v4");
    expect(value("Tokens")).toBe("2 · light and dark");
    expect(value("Components")).toBe("31");
    expect(value("Agent")).toBe("Claude Code");
    rerender(<DesignEmpty project={{ tokens: [tokens[1]!], agent: "Fake agent" }} check={null} />);
    expect(label("Framework")).toBeNull();
    expect(label("Styling")).toBeNull();
    expect(label("Components")).toBeNull();
    expect(value("Tokens")).toBe("1");
    expect(value("Agent")).toBe("Fake agent");
  });

  it("the card counts the off-token values by kind and Review opens the check", () => {
    const onReview = vi.fn();
    render(<DesignEmpty project={{}} check={{ count: 4, byKind: { color: 3, spacing: 1 } }} onReview={onReview} />);
    expect(screen.getByText("Design check")).toBeTruthy();
    expect(screen.getByTestId("design-empty-check-count").textContent).toBe("4");
    expect(screen.getByText("3 colours and 1 spacing value bypass your tokens.")).toBeTruthy();
    fireEvent.click(screen.getByTestId("design-empty-review"));
    expect(onReview).toHaveBeenCalledTimes(1);
  });

  it("with no findings the card says so, with no badge", () => {
    render(<DesignEmpty project={{}} check={{ count: 0, byKind: {} }} onReview={() => undefined} />);
    expect(screen.getByTestId("design-empty-check")).toBeTruthy();
    expect(screen.getByText("Every value on this screen uses your tokens.")).toBeTruthy();
    expect(screen.queryByTestId("design-empty-check-count")).toBeNull();
    expect(screen.queryByTestId("design-empty-review")).toBeNull();
  });

  it("says the caller's all-clear (the canvas's) with no findings", () => {
    render(<DesignEmpty project={{}} check={{ count: 0, byKind: {} }} allClear="Every value on the 3 checked screens uses your tokens." />);
    expect(screen.getByText("Every value on the 3 checked screens uses your tokens.")).toBeTruthy();
  });
});

describe("DesignEmptyLive (#146)", () => {
  const api = (over: Partial<DesignEmptyApi> = {}): DesignEmptyApi => ({
    getConfig: () => Promise.resolve({ appUrl: "http://localhost:5173", framework: "Vite + React" }),
    getTailwind: () => Promise.resolve(null),
    getTokens: () => Promise.resolve({ files: ["src/tokens.css"], tokens }),
    getComponents: () => Promise.resolve(Array.from({ length: 12 }, () => ({ name: "X", file: "x.tsx", line: 1, folder: "", shared: true, props: [], extends: [], uses: 0 }))),
    getSettings: () =>
      Promise.resolve({
        settings: {},
        resolved: { provider: "claude", edit: "", options: "", plan: "", env: {} },
        providers: [{ id: "claude", label: "Claude Code (your login)", available: true, models: [] }],
      }),
    ...over,
  });

  it("reads the project from the editor's API", async () => {
    render(<DesignEmptyLive api={api()} />);
    await waitFor(() => expect(value("Agent")).toBe("Claude Code"));
    expect(value("Framework")).toBe("Vite + React");
    expect(value("Tokens")).toBe("2 · light and dark");
    expect(value("Components")).toBe("12");
    // Not Tailwind is not proof of plain CSS: no Styling row.
    expect(label("Styling")).toBeNull();
  });

  it("a failed or missing read leaves only its row out", async () => {
    render(<DesignEmptyLive api={api({ getSettings: () => Promise.reject(new Error("down")), getComponents: undefined, getTailwind: () => Promise.resolve({ version: 4, file: "src/index.css" }) })} />);
    await waitFor(() => expect(value("Styling")).toBe("Tailwind v4"));
    expect(value("Tokens")).toBe("2 · light and dark");
    expect(label("Agent")).toBeNull();
    expect(label("Components")).toBeNull();
  });

  it("the card follows the live check, and Review opens it", async () => {
    const show = vi.fn();
    render(<DesignEmptyLive api={{}} />);
    expect(screen.queryByTestId("design-empty-check")).toBeNull();
    act(() => {
      publishLiveCheck({ show });
      publishLiveFindings({ count: 2, byKind: { color: 1, "font-size": 1 } });
    });
    expect(screen.getByTestId("design-empty-check-count").textContent).toBe("2");
    expect(screen.getByText("1 colour and 1 font size bypass your tokens.")).toBeTruthy();
    fireEvent.click(screen.getByTestId("design-empty-review"));
    expect(show).toHaveBeenCalledTimes(1);
    act(() => publishLiveFindings(null));
    expect(screen.queryByTestId("design-empty-check")).toBeNull();
  });

  it("DesignEmptyProject reads the project and shows the check its caller gives (the canvas's), not the live one", async () => {
    const onReview = vi.fn();
    render(<DesignEmptyProject api={api()} check={{ count: 5, byKind: { color: 3, spacing: 2 } }} onReview={onReview} />);
    await waitFor(() => expect(value("Agent")).toBe("Claude Code"));
    expect(screen.getByTestId("design-empty-check-count").textContent).toBe("5");
    act(() => publishLiveFindings({ count: 1, byKind: { radius: 1 } }));
    expect(screen.getByTestId("design-empty-check-count").textContent).toBe("5");
    fireEvent.click(screen.getByTestId("design-empty-review"));
    expect(onReview).toHaveBeenCalledTimes(1);
  });

  it("Simple mode keeps the Tokens row and names no token", async () => {
    act(() => depthStore.set("simple"));
    render(<DesignEmptyLive api={api()} />);
    await waitFor(() => expect(value("Tokens")).toBe("2 · light and dark"));
    act(() => publishLiveFindings({ count: 1, byKind: { spacing: 1 } }));
    const text = screen.getByTestId("design-empty").textContent ?? "";
    expect(text).not.toMatch(/--|brand|space-2/);
  });
});
