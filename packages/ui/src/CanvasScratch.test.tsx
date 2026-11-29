import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CanvasScratch, DRAFT_SHEET_STYLE, draftSheetClass } from "./CanvasScratch.js";
import type { ScratchItem } from "./scratchModel.js";

afterEach(cleanup);

const draft = (id: string, blocks: ScratchItem["blocks"] = []): ScratchItem => ({ id, kind: "draft", x: 0, y: 0, w: 1280, h: 800, name: id, blocks });

describe("a draft's sheet (#292, DS-Canvas 'Pending: generating and new')", () => {
  it("is the kit's new sheet, not the Ink-era .ip-scratch-body", () => {
    render(<CanvasScratch items={[draft("a")]} zoom={1} onChange={vi.fn()} />);
    const sheet = screen.getByTestId("scratch-sheet");
    expect(sheet.className).toBe("k-new");
    expect(sheet.classList.contains("ip-scratch-body")).toBe(false);
    expect(sheet.style.position).toBe("absolute");
    expect(screen.getByText("A new screen")).toBeTruthy();
  });

  it("stays a new sheet once it has blocks", () => {
    render(<CanvasScratch items={[draft("a", [{ id: "b", label: "Form", x: 48, y: 48, w: 400, h: 96 }])]} zoom={1} onChange={vi.fn()} />);
    expect(screen.getByTestId("scratch-sheet").className).toBe("k-new");
    expect(screen.getAllByTestId("scratch-block")).toHaveLength(1);
  });

  it("takes the agent comet (.k-agent) only on the drafts an agent is writing", () => {
    render(<CanvasScratch items={[draft("a"), draft("b")]} zoom={1} onChange={vi.fn()} writing={["b"]} />);
    const [a, b] = screen.getAllByTestId("scratch-sheet");
    expect(a?.className).toBe("k-new");
    expect(b?.className).toBe("k-new k-agent");
  });

  it("draftSheetClass and the sheet's fill", () => {
    expect(draftSheetClass(false)).toBe("k-new");
    expect(draftSheetClass(true)).toBe("k-new k-agent");
    expect(DRAFT_SHEET_STYLE).toMatchObject({ position: "absolute", inset: 0 });
  });
});
