import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDepthStore } from "./depth.js";
import { MAKE_IT_REAL_TITLE, MakeItReal } from "./MakeItReal.js";

function store(depth: "simple" | "pro") {
  const s = createDepthStore(undefined);
  s.set(depth);
  return s;
}

const handOff = <button type="button">Hand off</button>;

describe("MakeItReal", () => {
  afterEach(cleanup);

  it("in Simple shows Send to dev, not Hand off or Make it real, and opens the hand-off flow (#722)", () => {
    const onHandoff = vi.fn();
    render(
      <MakeItReal store={store("simple")} changeCount={2} onHandoff={onHandoff}>
        {handOff}
      </MakeItReal>,
    );
    expect(screen.queryByRole("button", { name: "Hand off" })).toBeNull();
    const btn = screen.getByTestId("make-it-real");
    expect(btn.textContent).toContain("Send to dev");
    expect(btn.textContent).not.toMatch(/make it real/i);
    expect(screen.getByLabelText("2 changes")).toBeTruthy();
    fireEvent.click(btn);
    expect(onHandoff).toHaveBeenCalledTimes(1);
  });

  it("speaks plainly: no file paths, branches or pull requests", () => {
    render(<MakeItReal store={store("simple")} onHandoff={() => {}} />);
    const btn = screen.getByTestId("make-it-real");
    expect(btn.getAttribute("title")).toBe(MAKE_IT_REAL_TITLE);
    expect(MAKE_IT_REAL_TITLE).not.toMatch(/branch|pull request|PR\b|\.tsx|\//);
    expect(MAKE_IT_REAL_TITLE).not.toMatch(/real thing|make it real/i);
  });

  it("is disabled with nothing to send or no hand-off here", () => {
    render(<MakeItReal store={store("simple")} onHandoff={() => {}} disabled testId="a" />);
    expect((screen.getByTestId("a") as HTMLButtonElement).disabled).toBe(true);
    render(<MakeItReal store={store("simple")} testId="b" />);
    expect((screen.getByTestId("b") as HTMLButtonElement).disabled).toBe(true);
  });

  it("in Pro renders today's Hand off and no Make it real", () => {
    render(
      <MakeItReal store={store("pro")} onHandoff={() => {}}>
        {handOff}
      </MakeItReal>,
    );
    expect(screen.getByRole("button", { name: "Hand off" })).toBeTruthy();
    expect(screen.queryByTestId("make-it-real")).toBeNull();
  });

  it("swaps at once when the depth changes", () => {
    const s = store("pro");
    render(
      <MakeItReal store={s} onHandoff={() => {}}>
        {handOff}
      </MakeItReal>,
    );
    act(() => s.set("simple"));
    expect(screen.getByTestId("make-it-real")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Hand off" })).toBeNull();
    act(() => s.set("pro"));
    expect(screen.queryByTestId("make-it-real")).toBeNull();
  });

  it("has no Ask a teammate without a Cloud link", () => {
    render(<MakeItReal store={store("simple")} onHandoff={() => {}} />);
    expect(screen.queryByTestId("make-it-real-ask")).toBeNull();
    expect(screen.queryByText("Ask a teammate")).toBeNull();
  });

  it("Ask a teammate copies the session link when Cloud is connected", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const link = "https://cloud.example/w/team/s/abc";
    render(<MakeItReal store={store("simple")} onHandoff={() => {}} askLink={link} />);
    const ask = screen.getByTestId("make-it-real-ask");
    expect(ask.textContent).toBe("Ask a teammate");
    fireEvent.click(ask);
    expect(writeText).toHaveBeenCalledWith(link);
    expect(ask.textContent).toBe("Link copied");
  });
});
