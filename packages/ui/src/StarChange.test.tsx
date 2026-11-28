/** Starred changes (#1378): Star on a History row asks for a one-line reason; the star and the reason show on the row. */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseSession, type SessionInfo } from "./api.js";
import { HistoryPanel } from "./History.js";
import { StarForm } from "./StarChange.js";

afterEach(cleanup);

const session: SessionInfo = {
  id: "s1",
  name: "Billing polish",
  cur: 2,
  steps: [
    { n: 0, kind: "manual", summary: "Session start", at: "" },
    { n: 1, kind: "prompt", prompt: "Bolder header", star: "The header the team agreed on", at: "" },
    { n: 2, kind: "prompt", prompt: "Relabel pay", at: "" },
  ],
};

function panel(onStar?: (n: number, reason: string | null) => void) {
  render(<HistoryPanel session={session} busy={false} note={null} onGoto={vi.fn()} onDrop={vi.fn()} {...(onStar ? { onStar } : {})} />);
}

describe("starring a change in History", () => {
  it("a starred change carries a star with its reason; the start and plain changes don't", () => {
    panel(vi.fn());
    const mark = screen.getByTestId("history-star-1");
    expect(mark.getAttribute("title")).toBe("Starred: The header the team agreed on");
    expect(mark.textContent).toBe("Starred: The header the team agreed on");
    expect(screen.queryByTestId("history-star-2")).toBeNull();
    expect(screen.queryByTestId("history-star-toggle-0")).toBeNull();
  });

  it("Star opens a one-line reason field in the row and saves it trimmed to one line", () => {
    const onStar = vi.fn();
    panel(onStar);
    fireEvent.click(screen.getByTestId("history-star-toggle-2"));
    expect(onStar).not.toHaveBeenCalled();
    const form = screen.getByTestId("history-star-form-2");
    const input = within(form).getByRole("textbox", { name: "Why change 2 matters" });
    const save = within(form).getByRole("button", { name: "Star change" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "  The label\n we shipped " } });
    fireEvent.click(save);
    expect(onStar).toHaveBeenCalledWith(2, "The label we shipped");
    expect(screen.queryByTestId("history-star-form-2")).toBeNull();
  });

  it("Cancel and Escape leave without starring", () => {
    const onStar = vi.fn();
    panel(onStar);
    fireEvent.click(screen.getByTestId("history-star-toggle-2"));
    fireEvent.click(within(screen.getByTestId("history-star-form-2")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("history-star-form-2")).toBeNull();
    fireEvent.click(screen.getByTestId("history-star-toggle-2"));
    fireEvent.keyDown(within(screen.getByTestId("history-star-form-2")).getByRole("textbox"), { key: "Escape" });
    expect(screen.queryByTestId("history-star-form-2")).toBeNull();
    expect(onStar).not.toHaveBeenCalled();
  });

  it("Remove star takes it off at once", () => {
    const onStar = vi.fn();
    panel(onStar);
    const toggle = screen.getByTestId("history-star-toggle-1");
    expect(toggle.textContent).toBe("Remove star");
    fireEvent.click(toggle);
    expect(onStar).toHaveBeenCalledWith(1, null);
  });

  it("there is no Star without onStar", () => {
    panel();
    expect(screen.queryByTestId("history-star-toggle-2")).toBeNull();
    // A star that is already there still shows.
    expect(screen.getByTestId("history-star-1")).toBeTruthy();
  });

  it("StarForm starts from the reason it is given", () => {
    const onSave = vi.fn();
    render(<StarForm n={3} reason="Keep" onSave={onSave} onCancel={vi.fn()} />);
    fireEvent.submit(screen.getByTestId("history-star-form-3"));
    expect(onSave).toHaveBeenCalledWith("Keep");
  });

  it("parseSession keeps a step's star", () => {
    const s = parseSession({ id: "s", cur: 1, steps: [{ n: 0, kind: "manual" }, { n: 1, kind: "prompt", star: "why" }, { n: 2, kind: "prompt", star: 3 }] });
    expect(s!.steps[1]!.star).toBe("why");
    expect(s!.steps[2]).not.toHaveProperty("star");
  });
});
