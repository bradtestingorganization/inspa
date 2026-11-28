/** The agent at work (Ink v8): the run strip above the dock, and the dock that fills while you write. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDockOpen } from "./dockOpen.js";
import { elapsedLabel, RunStrip } from "./RunStrip.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("RunStrip", () => {
  it("shows the live mark, the step, the time since it appeared, what waits and Cancel", () => {
    vi.useFakeTimers();
    const onCancel = vi.fn();
    render(<RunStrip step="Reading InvoiceTable.tsx" queued={2} onCancel={onCancel} />);
    const strip = screen.getByTestId("run-strip");
    expect(strip.querySelector(".ip-live")?.getAttribute("data-state")).toBe("busy");
    expect(screen.getByTestId("run-strip-step").textContent).toBe("Reading InvoiceTable.tsx");
    expect(screen.getByTestId("run-strip-step").className).toContain("ip-shimmer");
    expect(strip.textContent).toContain("0.0s");
    act(() => vi.advanceTimersByTime(1500));
    expect(strip.textContent).toMatch(/1\.[45]s/);
    expect(screen.getByTestId("run-strip-queued").textContent).toBe("2 queued");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    // Not a live region: the status line already announces each step.
    expect(strip.getAttribute("role")).toBeNull();
  });

  it("has no badge with nothing queued and no Cancel when the run can't be cancelled", () => {
    render(<RunStrip step="Starting…" />);
    expect(screen.queryByTestId("run-strip-queued")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("counts in tenths of a second", () => {
    expect(elapsedLabel(1000, 1000)).toBe("0.0s");
    expect(elapsedLabel(1000, 3260)).toBe("2.3s");
    expect(elapsedLabel(1000, 900)).toBe("0.0s");
  });
});

function Dock() {
  const ref = useRef<HTMLDivElement>(null);
  useDockOpen(ref);
  return (
    <>
      <div className="ip-dock" data-testid="dock" ref={ref}>
        <div className="ip-dockbar">
          <button type="button">Tool</button>
          <form className="ip-promptbar" onSubmit={(e) => e.preventDefault()}>
            <div className="ip-composer-card">
              <input className="ip-input" aria-label="Describe the change" placeholder="Describe the change…" />
              <button type="button">×3</button>
            </div>
          </form>
        </div>
      </div>
      <button type="button">Outside</button>
    </>
  );
}

describe("useDockOpen: the dock fills when you write (Ink v8)", () => {
  const dock = () => screen.getByTestId("dock");
  const field = () => screen.getByLabelText<HTMLInputElement>("Describe the change");

  it("opens when its field takes focus, stays while focus is anywhere in the dock, and folds when focus leaves", () => {
    render(<Dock />);
    expect(dock().hasAttribute("data-open")).toBe(false);
    // A button in the dock never opens it: it would move under the pointer.
    act(() => screen.getByRole("button", { name: "Tool" }).focus());
    expect(dock().hasAttribute("data-open")).toBe(false);
    act(() => field().focus());
    expect(dock().hasAttribute("data-open")).toBe(true);
    act(() => screen.getByRole("button", { name: "×3" }).focus());
    expect(dock().hasAttribute("data-open")).toBe(true);
    act(() => screen.getByRole("button", { name: "Outside" }).focus());
    expect(dock().hasAttribute("data-open")).toBe(false);
  });

  it("a press inside the dock keeps it open even if the button takes no focus; a press outside folds it", () => {
    render(<Dock />);
    act(() => field().focus());
    const x3 = screen.getByRole("button", { name: "×3" });
    fireEvent.pointerDown(x3);
    act(() => field().blur());
    expect(dock().hasAttribute("data-open")).toBe(true);
    fireEvent.pointerUp(x3);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }));
    expect(dock().hasAttribute("data-open")).toBe(false);
  });

  it("sending and Esc fold it back", () => {
    render(<Dock />);
    act(() => field().focus());
    fireEvent.submit(field().form!);
    expect(dock().hasAttribute("data-open")).toBe(false);
    act(() => field().blur());
    act(() => field().focus());
    expect(dock().hasAttribute("data-open")).toBe(true);
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(dock().hasAttribute("data-open")).toBe(false);
  });
});
