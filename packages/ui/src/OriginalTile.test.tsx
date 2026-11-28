import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Board, BoardPending } from "./Board.js";
import { createVariantsClient, type VariantInfo } from "./variantsApi.js";

afterEach(cleanup);

// #336: the board keeps the original (the live app at the designer's route) next to the options.
const ORIGINAL = "http://localhost:5173/invoices";
const three: VariantInfo[] = ["a", "b", "c"].map((l, i) => ({
  id: `dense-pill-${l}`,
  letter: l,
  branch: `inspa/dense-pill-${l}`,
  url: `http://localhost:${5201 + i}/`,
}));
const client = () => createVariantsClient("", vi.fn(async () => new Response("{}")) as unknown as typeof fetch);
const tiles = () => Array.from(document.querySelectorAll(".ip-board-grid > .ip-tile"));
const dialog = () => screen.getByRole("dialog");

describe("Original tile while the options are generated (#336)", () => {
  it("comes first, live at the designer's route, before any option tile", () => {
    render(<BoardPending branches={["inspa/x-a", "inspa/x-b", "inspa/x-c"]} originalUrl={ORIGINAL} />);
    const all = tiles();
    expect(all).toHaveLength(4);
    expect(all[0]!.getAttribute("data-testid")).toBe("variant-original");
    expect(all.slice(1).map((t) => t.getAttribute("data-testid"))).toEqual(["pending-a", "pending-b", "pending-c"]);
    const frame = screen.getByTitle("Original preview") as HTMLIFrameElement;
    expect(frame.getAttribute("src")).toBe(ORIGINAL);
    // Same desktop viewport as the options' previews.
    expect(frame.style.width).toBe("1280px");
    const tile = screen.getByTestId("variant-original");
    expect(screen.getByTestId("state-original").textContent).toBe("Loading");
    fireEvent.load(frame);
    expect(tile.getAttribute("data-state")).toBe("ready");
    expect(screen.getByTestId("state-original").textContent).toBe("Live");
    // Nothing to pick or open yet.
    expect(within(tile).queryByRole("button")).toBeNull();
    expect(screen.getByLabelText("Variants").getAttribute("data-count")).toBe("4");
  });

  it("isn't shown without the app's URL", () => {
    render(<BoardPending branches={["inspa/x-a"]} originalUrl={null} />);
    expect(screen.queryByTestId("variant-original")).toBeNull();
  });
});

describe("Original tile on the board (#336)", () => {
  const renderBoard = () => render(<Board variants={three} client={client()} originalUrl={ORIGINAL} />);

  it("is first and can't be picked", () => {
    renderBoard();
    expect(tiles()[0]!.getAttribute("data-testid")).toBe("variant-original");
    const tile = screen.getByTestId("variant-original");
    expect(within(tile).queryByRole("button", { name: /pick|hand off/i })).toBeNull();
    expect(within(tile).getByTestId("original-note").textContent).toMatch(/can't be picked/);
    expect(screen.getAllByTestId(/^pick-/)).toHaveLength(3);
  });

  it("Open shows the first option full screen with the Original next to it", () => {
    renderBoard();
    fireEvent.click(screen.getByRole("button", { name: "Open Original full screen" }));
    expect(dialog().getAttribute("data-variant")).toBe("dense-pill-a");
    expect((within(dialog()).getByTitle("Original full screen") as HTMLIFrameElement).getAttribute("src")).toBe(ORIGINAL);
    expect(within(dialog()).getByText("Original (your app)")).toBeTruthy();
    expect(within(dialog()).getByRole("button", { name: "Compare with original" }).getAttribute("aria-pressed")).toBe("true");
    // Back on the board, a plain Open is the option alone again.
    fireEvent.click(within(dialog()).getByRole("button", { name: "Back to board" }));
    fireEvent.click(screen.getByRole("button", { name: "Open B full screen" }));
    expect(within(dialog()).queryByTitle("Original full screen")).toBeNull();
  });

  it("ticked with one option: that option full screen with the Original", () => {
    renderBoard();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Original" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select B" }));
    expect(screen.getByText("1 selected + Original")).toBeTruthy();
    fireEvent.click(screen.getByTestId("view-selected"));
    expect(dialog().getAttribute("data-variant")).toBe("dense-pill-b");
    expect(within(dialog()).getByTitle("Original full screen")).toBeTruthy();
  });

  it("ticked with several options: side by side with an Original pane", () => {
    renderBoard();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Original" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select A" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select C" }));
    fireEvent.click(screen.getByTestId("view-selected"));
    const pane = screen.getByTestId("compare-pane-original");
    expect(within(pane).getByText("Original")).toBeTruthy();
    expect(screen.getByTestId("variant-compare").querySelector(".ip-cmp-stage")!.getAttribute("data-count")).toBe("3");
    // Clear unticks the Original too.
    fireEvent.click(within(dialog()).getByRole("button", { name: "Back to board" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect((screen.getByRole("checkbox", { name: "Select Original" }) as HTMLInputElement).checked).toBe(false);
  });

  it("can't be opened when no option is usable", () => {
    render(
      <Board variants={three.map((v) => ({ ...v, state: "failed" as const, error: "boom" }))} client={client()} originalUrl={ORIGINAL} />,
    );
    expect(screen.getByTestId("variant-original")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open Original full screen" })).toBeNull();
  });
});
