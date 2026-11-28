/** Try the loop (Ink v8): ticks persist per browser, the list folds to the next step, and it can be closed. */
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Tour, TOUR_DEMO_MS, TOUR_STEPS, TourDemo, useTour } from "./Tour.js";

afterEach(() => localStorage.clear());

function Harness() {
  const t = useTour();
  return (
    <>
      <button type="button" onClick={() => t.tick("select")}>do select</button>
      <Tour state={t.state} setState={t.setState} />
    </>
  );
}

describe("Try the loop", () => {
  it("shows the next step, ticks steps that happened, and remembers them", () => {
    const first = render(<Harness />);
    expect(screen.getByTestId("tour-select").dataset.state).toBe("next");
    fireEvent.click(screen.getByText("do select"));
    expect(screen.getByTestId("tour").textContent).toContain("1/6");
    expect(screen.getByTestId("tour-prompt").dataset.state).toBe("next");
    first.unmount();
    render(<Harness />);
    expect(screen.getByTestId("tour").textContent).toContain("1/6");
    fireEvent.click(screen.getByRole("button", { name: "Show every step" }));
    expect(screen.getByTestId("tour-select").dataset.state).toBe("done");
    fireEvent.click(screen.getByRole("button", { name: "Close the tour" }));
    expect(screen.queryByTestId("tour")).toBeNull();
  });

  it("a tick is idempotent", () => {
    const { result } = renderHook(() => useTour());
    act(() => {
      result.current.tick("note");
      result.current.tick("note");
    });
    expect(result.current.state.done).toEqual(["note"]);
  });
});

describe("Watch the tour", () => {
  it("lights up each step where it happens, moves on by itself, steps with the arrows, and Esc stops", () => {
    vi.useFakeTimers();
    try {
      const tools = document.createElement("div");
      tools.setAttribute("data-testid", "tools");
      tools.getBoundingClientRect = () => ({ left: 10, top: 10, width: 100, height: 30, right: 110, bottom: 40, x: 10, y: 10, toJSON: () => ({}) }) as DOMRect;
      document.body.appendChild(tools);
      const onClose = vi.fn();
      render(<TourDemo onClose={onClose} />);
      const demo = () => screen.getByTestId("tour-demo");
      expect(demo().dataset.step).toBe("select");
      expect(screen.getByText(TOUR_STEPS[0].text)).toBeTruthy();
      act(() => vi.advanceTimersByTime(TOUR_DEMO_MS));
      expect(demo().dataset.step).toBe("prompt");
      fireEvent.keyDown(window, { key: "ArrowRight" });
      fireEvent.keyDown(window, { key: "ArrowRight" });
      expect(demo().dataset.step).toBe("design");
      expect(demo().querySelector(".ip-tourdemo-ring")).not.toBeNull(); // the tools are on the page
      fireEvent.keyDown(window, { key: "ArrowLeft" });
      expect(demo().dataset.step).toBe("options");
      expect(demo().querySelector(".ip-tourdemo-dim")).not.toBeNull(); // no options control here: the caption stands alone
      fireEvent.keyDown(window, { key: "Escape" });
      expect(onClose).toHaveBeenCalled();
      tools.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the checklist's play button starts it", () => {
    const onWatch = vi.fn();
    const t = renderHook(() => useTour());
    render(<Tour state={t.result.current.state} setState={t.result.current.setState} onWatch={onWatch} />);
    fireEvent.click(screen.getByRole("button", { name: "Watch the tour" }));
    expect(onWatch).toHaveBeenCalled();
  });
});
