// The omnibar's default option count reads the depth (#53): ×3 in Simple, one edit in Pro.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "./CommandPalette.js";
import { depthStore } from "./modes/index.js";
import { OmnibarBar } from "./OmnibarBar.js";
import { targetChips } from "./palette/omnibar.js";

afterEach(() => {
  cleanup();
  act(() => depthStore.set("pro"));
});

const chips = targetChips({ session: "Invoices" });

describe("the omnibar's default option count (#53)", () => {
  it("row 1 and Enter ask for one edit in Pro and for 3 options in Simple", () => {
    for (const [depth, title, options] of [
      ["pro", "Ask the agent", 1],
      ["simple", "3 options", 3],
    ] as const) {
      act(() => depthStore.set(depth));
      const onAsk = vi.fn();
      render(<CommandPalette commands={[]} onClose={vi.fn()} chips={chips} onAsk={onAsk} />);
      const input = screen.getByRole("combobox");
      fireEvent.change(input, { target: { value: "tighter rows" } });
      expect(screen.getAllByRole("option")[0]!.textContent).toContain(title);
      fireEvent.keyDown(input, { key: "Enter" });
      expect(onAsk).toHaveBeenCalledWith(expect.objectContaining({ text: "tighter rows", options }));
      cleanup();
    }
  });

  it("the resting bar's Enter asks for the depth's default; Shift+Enter is always options", () => {
    for (const [depth, options] of [
      ["pro", 1],
      ["simple", 3],
    ] as const) {
      act(() => depthStore.set(depth));
      const onAsk = vi.fn();
      render(<OmnibarBar chips={chips} bar={{ state: "rest" }} onOpen={vi.fn()} onCancel={vi.fn()} onDismiss={vi.fn()} onViewChanges={vi.fn()} onAsk={onAsk} />);
      const input = screen.getByTestId("omnibar-rest-input");
      fireEvent.change(input, { target: { value: "tighter rows" } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(onAsk).toHaveBeenLastCalledWith(expect.objectContaining({ options }));
      fireEvent.change(input, { target: { value: "tighter rows" } });
      fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
      expect(onAsk).toHaveBeenLastCalledWith(expect.objectContaining({ options: 3 }));
      cleanup();
    }
  });
});
