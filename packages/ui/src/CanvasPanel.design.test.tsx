/** The canvas's right panel, Design with nothing selected (#146; master doc › Canvas screens › C03): the empty view. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Screen, WorkspaceDoc } from "./canvasModel.js";
import { CanvasPanel, type CanvasPanelProps } from "./CanvasPanel.js";
import { DesignEmpty } from "./DesignEmpty.js";

afterEach(cleanup);

const pricing: Screen = { id: "s1", route: "/pricing", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, label: "Pricing" };
const doc: WorkspaceDoc = { schemaVersion: 2, screens: [pricing] };

function open(props: Partial<CanvasPanelProps> = {}) {
  render(<CanvasPanel doc={doc} screen={null} sessionName="Denser pricing" themes={[]} dataStates={[]} onSettings={vi.fn()} onFocus={vi.fn()} onSelect={vi.fn()} {...props} />);
}

describe("CanvasPanel Design, nothing selected (#146)", () => {
  it("shows the empty view in place of the session when the canvas gives one", () => {
    const onReview = vi.fn();
    open({ empty: <DesignEmpty project={{ components: 31, agent: "Claude Code" }} check={{ count: 4, byKind: { color: 3, spacing: 1 } }} onReview={onReview} /> });
    const empty = screen.getByTestId("design-empty");
    expect(empty.textContent).toContain("Nothing selected");
    expect(screen.getByText("Project")).toBeTruthy();
    expect(screen.getByTestId("design-empty-check-count").textContent).toBe("4");
    expect(screen.queryByText("Denser pricing")).toBeNull();
    fireEvent.click(screen.getByTestId("design-empty-review"));
    expect(onReview).toHaveBeenCalledTimes(1);
  });

  it("a selected screen shows its Design, not the empty view", () => {
    open({ screen: pricing, empty: <DesignEmpty project={{}} check={null} /> });
    expect(screen.queryByTestId("design-empty")).toBeNull();
    expect(screen.getByTestId("panel-focus")).toBeTruthy();
  });

  it("without one, Design is the session as before", () => {
    open();
    expect(screen.queryByTestId("design-empty")).toBeNull();
    expect(screen.getByText("Denser pricing")).toBeTruthy();
  });
});
