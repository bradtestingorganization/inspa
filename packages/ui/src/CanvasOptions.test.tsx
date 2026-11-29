/** Options are frames (Ink v8, B9): a screen's options above it, generating or live, with Pick. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boardFrames, CanvasOptions, diffSummary, optionLayout, PHONE_WIDTH } from "./CanvasOptions.js";
import type { Screen } from "./canvasModel.js";

afterEach(cleanup);

const S: Screen = { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 };

describe("CanvasOptions", () => {
  it("lays the options out above the screen, at most half its size, side by side", () => {
    const l = optionLayout(S, 3);
    expect(l.y + l.h).toBeLessThan(S.y);
    expect(l.scale).toBeLessThanOrEqual(0.5);
    expect(3 * l.w + 2 * 48).toBeLessThanOrEqual(S.w + 0.5);
  });

  it("shows a generating option as the skeleton and a ready one live, with Pick keeping that option", () => {
    const onPick = vi.fn();
    render(
      <CanvasOptions
        screen={S}
        options={[
          { letter: "A", name: "Denser", url: "http://localhost:5180/" },
          { letter: "B", name: "Pill", url: null },
        ]}
        live
        chrome={1}
        onPick={onPick}
      />,
    );
    const [a, b] = screen.getAllByTestId("canvas-option");
    expect(a!.dataset.state).toBe("ready");
    // The option's dev server, on the screen's page (not the app's start page).
    expect(a!.querySelector("iframe")?.getAttribute("src")).toBe("http://localhost:5180/invoices");
    expect(b!.dataset.state).toBe("generating");
    expect(b!.querySelector(".ip-gen")).toBeTruthy();
    expect(b!.textContent).toContain("Generating");
    fireEvent.click(screen.getByRole("button", { name: "Pick A" }));
    expect(onPick).toHaveBeenCalledWith(S, "A");
  });

  it("is the Ink VariantTile: letter and short name above, the diff summary and Pick below; generating is not real yet", () => {
    const onDiscard = vi.fn();
    const { rerender } = render(
      <CanvasOptions
        screen={S}
        options={[
          { letter: "A", name: "Warm", url: null },
          { letter: "B", name: "Cool", url: null },
        ]}
        live
        chrome={1}
        focused
        onPick={() => {}}
        onDiscard={onDiscard}
      />,
    );
    const [a] = screen.getAllByTestId("canvas-option");
    expect(a!.querySelector(".ip-option-body")!.classList.contains("ip-spark")).toBe(true);
    expect(a!.querySelector(".ip-option-dither")).toBeTruthy();
    expect(a!.querySelector("[data-testid=canvas-option-pick]")).toBeNull();
    // The focused screen's row stays bright above it (the rest of the canvas rests under the editor).
    expect(a!.hasAttribute("data-focused")).toBe(true);
    // Nothing to discard until every option is there.
    expect(screen.queryByTestId("canvas-options-discard")).toBeNull();

    rerender(
      <CanvasOptions
        screen={S}
        options={[
          { letter: "A", name: "Warm", url: "http://localhost:5180/", summary: "+3 −1 · 1 file" },
          { letter: "B", name: "Cool", url: "http://localhost:5181/", error: "vite exited" },
        ]}
        live
        chrome={1}
        focused
        onPick={() => {}}
        onDiscard={onDiscard}
      />,
    );
    const [ready, failed] = screen.getAllByTestId("canvas-option");
    // The same frame, now live: no remount of the row.
    expect(ready).toBe(a);
    expect(ready!.querySelector(".ip-option-name")!.textContent).toBe("Warm");
    expect(ready!.querySelector("[data-testid=canvas-option-summary]")!.textContent).toBe("+3 −1 · 1 file");
    expect(ready!.querySelector("[data-testid=canvas-option-pick]")!.textContent).toBe("Pick A");
    expect(failed!.dataset.state).toBe("failed");
    expect(failed!.querySelector("[role=alert]")!.textContent).toBe("vite exited");
    expect(failed!.querySelector("[data-testid=canvas-option-pick]")).toBeNull();
    fireEvent.click(screen.getByTestId("canvas-options-discard"));
    expect(onDiscard).toHaveBeenCalledWith(S);
  });

  it("diffSummary: +added −removed · files", () => {
    expect(diffSummary([{ added: 2, removed: 1 }, { added: 1, removed: 0 }], 2)).toBe("+3 −1 · 2 files");
    expect(diffSummary(undefined, 1)).toBe("+0 −0 · 1 file");
  });

  it("opens each option on the route it is given (the screen's page with its data state)", () => {
    render(<CanvasOptions screen={S} route="/invoices?state=empty" options={[{ letter: "A", name: "Denser", url: "http://localhost:5180/" }]} live chrome={1} onPick={() => {}} />);
    expect(screen.getByTitle("Option A").getAttribute("src")).toBe("http://localhost:5180/invoices?state=empty");
  });
});

describe("the Options tab's Phone view (#148)", () => {
  it("draws each option's page at the phone width, at the row's scale", () => {
    const opts = [
      { letter: "A", name: "Warm", url: "http://localhost:5180/" },
      { letter: "B", name: "Cool", url: "http://localhost:5181/" },
    ];
    const { rerender } = render(<CanvasOptions screen={S} options={opts} live chrome={1} onPick={() => {}} />);
    const side = optionLayout(S, 2);
    expect(screen.getByTitle("Option A").style.width).toBe("1280px");
    expect(screen.getAllByTestId("canvas-option")[0]!.dataset.view).toBe("side");
    rerender(<CanvasOptions screen={S} options={opts} live chrome={1} phone onPick={() => {}} />);
    const [a, b] = screen.getAllByTestId("canvas-option");
    expect(a!.dataset.view).toBe("phone");
    expect(screen.getByTitle("Option A").style.width).toBe(`${PHONE_WIDTH}px`);
    expect(screen.getByTitle("Option A").style.transform).toBe(`scale(${side.scale})`);
    expect(a!.style.width).toBe(`${PHONE_WIDTH * side.scale}px`);
    // Narrower frames, side by side from the same left edge.
    expect(parseFloat(b!.style.left)).toBeLessThan(side.x + side.w + 48);
  });
});

describe("boardFrames", () => {
  it("is the frames of a pending or ready board, and none for a plan or no options", () => {
    expect(boardFrames({ kind: "none" })).toBeNull();
    expect(boardFrames({ kind: "pending", branches: ["inspa/x-a", "inspa/x-b"], names: ["Warm"] })).toEqual([
      { letter: "A", name: "Warm", url: null },
      { letter: "B", name: "inspa/x-b", url: null },
    ]);
    const ready = boardFrames({
      kind: "ready",
      prompt: "x",
      highlight: null,
      variants: [
        { id: "x-a", letter: "a", branch: "inspa/x-a", url: "http://localhost:5180/", headline: "Denser", diffs: [], changedFiles: ["a.tsx"] },
        { id: "x-b", branch: "inspa/x-b", url: "http://localhost:5181/", state: "failed" },
      ],
    });
    expect(ready).toEqual([
      { letter: "A", name: "Denser", url: "http://localhost:5180/", summary: "+0 −0 · 1 file" },
      { letter: "B", name: "inspa/x-b", url: "http://localhost:5181/", summary: "+0 −0 · 0 files", error: "This option failed to start." },
    ]);
  });
});
