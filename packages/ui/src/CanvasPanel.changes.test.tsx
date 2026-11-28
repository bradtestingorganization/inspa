/** The canvas's right panel, Changes: grouped by design system and screen, a screen group focuses its screen, undo. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionActionResult, SessionStep } from "./api/session.js";
import type { Screen, WorkspaceDoc } from "./canvasModel.js";
import { CanvasPanel, type CanvasPanelProps } from "./CanvasPanel.js";

afterEach(cleanup);

const AT = "2026-11-23T10:00:00Z";
const pricing: Screen = { id: "s1", route: "/pricing", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, label: "Pricing" };
const home: Screen = { id: "s2", route: "/", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 };
const doc: WorkspaceDoc = { schemaVersion: 2, screens: [pricing, home] };
const steps: SessionStep[] = [
  { n: 0, kind: "manual", summary: "Session start", at: AT },
  { n: 1, kind: "prompt", prompt: "Denser plans", route: "/pricing", files: ["src/pages/Pricing.tsx"], at: AT },
  { n: 2, kind: "tokens", summary: "Brand colour", files: ["src/tokens.css"], at: AT },
  { n: 3, kind: "prompt", prompt: "Bolder hero", route: "/", files: ["src/pages/Home.tsx"], at: AT },
];

function open(props: Partial<CanvasPanelProps> = {}) {
  const onFocus = vi.fn();
  render(
    <CanvasPanel doc={doc} screen={null} steps={steps} cur={3} themes={[]} dataStates={[]} onSettings={vi.fn()} onFocus={onFocus} onSelect={vi.fn()} {...props} />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "Changes" }));
  return { onFocus };
}

describe("CanvasPanel Changes", () => {
  it("groups the design system and each screen by its canvas title, with counts; groups close", () => {
    open();
    const groups = screen.getAllByTestId("changes-group");
    expect(groups.map((g) => [g.dataset.scope, g.querySelector(".ip-change-group-name")?.textContent, g.querySelector(".ip-change-group-count")?.textContent])).toEqual([
      ["system", "Design system", "1"],
      ["screen", "/", "1"],
      ["screen", "Pricing · /pricing", "1"],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Collapse Design system" }));
    expect(screen.queryByTestId("changes-step-2")).toBeNull();
  });

  it("clicking a screen group focuses that screen", () => {
    const { onFocus } = open();
    fireEvent.click(screen.getByRole("button", { name: "Pricing · /pricing" }));
    expect(onFocus).toHaveBeenCalledWith(pricing);
  });

  it("Undo this change and Undo all design-system changes go through the session, with a toast", async () => {
    const onAct = vi.fn<NonNullable<CanvasPanelProps["onAct"]>>(async (): Promise<SessionActionResult> => ({ session: { id: "x", name: "x", cur: 4, steps }, files: [] }));
    open({ onAct });
    await act(async () => fireEvent.click(screen.getByTestId("changes-undo-change-1")));
    expect(onAct).toHaveBeenCalledWith("revert", { steps: [1] });
    expect(screen.getByTestId("change-toast").textContent).toMatch(/^Undid change 1/);
    fireEvent.click(screen.getByRole("button", { name: "Undo all design-system changes" }));
    await act(async () => fireEvent.click(screen.getByTestId("change-group-confirm-yes")));
    expect(onAct).toHaveBeenLastCalledWith("revert", { steps: [2] });
    expect(screen.getByTestId("change-toast").textContent).toMatch(/^Undid 1 design-system change/);
  });

  it("without a session action there is no undo", () => {
    open();
    expect(screen.queryByTestId("change-undo-1")).toBeNull();
    expect(screen.queryByTestId("change-group-undo")).toBeNull();
  });
});
