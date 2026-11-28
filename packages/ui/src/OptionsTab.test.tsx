/** The right panel's Options tab (#148): rows by state, and Pick / More like this / Discard as the tiles do them. */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OptionFrame } from "./CanvasOptions.js";
import { OptionsTab, optionState } from "./OptionsTab.js";
import { rightTabs, shownRightTab } from "./shell/RightPanel.js";

afterEach(cleanup);

const writing: OptionFrame[] = [
  { letter: "A", name: "Accent total", url: null },
  { letter: "B", name: "Total as headline", url: null },
  { letter: "C", name: "Tinted card", url: null },
];
const ready: OptionFrame[] = [
  { letter: "A", name: "Accent total", url: "http://localhost:5180/", summary: "+3 −1 · 1 file" },
  { letter: "B", name: "Total as headline", url: "http://localhost:5181/", summary: "+5 −2 · 1 file" },
  { letter: "C", name: "Tinted card", url: "http://localhost:5182/", error: "vite exited" },
];

const row = (letter: string) => screen.getAllByTestId("options-tab-row").find((r) => r.dataset.letter === letter)!;

describe("OptionsTab", () => {
  it("heads with the target and the prompt, and draws one row per option by state", () => {
    const { rerender } = render(
      <OptionsTab target="<InvoiceSummary>" prompt="Make the totals stand out" options={writing} onPick={() => {}} onDiscard={() => {}} />,
    );
    expect(screen.getByTestId("options-tab-head").textContent).toBe("<InvoiceSummary>“Make the totals stand out” · 3 options");
    expect(screen.getAllByTestId("options-tab-row").map((r) => r.dataset.state)).toEqual(["writing", "writing", "writing"]);
    expect(row("A").textContent).toContain("Writing…");
    expect(row("A").querySelector('.ip-live[data-state="busy"]')).toBeTruthy();
    // Nothing to pick, ask more of, or discard while the options are being written.
    expect(screen.queryAllByTestId("options-tab-row-pick")).toHaveLength(0);
    expect((screen.getByTestId("options-tab-pick") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("options-tab-discard") as HTMLButtonElement).disabled).toBe(true);

    rerender(<OptionsTab target="<InvoiceSummary>" prompt="Make the totals stand out" options={ready} onPick={() => {}} onDiscard={() => {}} />);
    expect(screen.getAllByTestId("options-tab-row").map((r) => r.dataset.state)).toEqual(["ready", "ready", "failed"]);
    expect(within(row("A")).getByTestId("options-tab-state").textContent).toBe("Ready · +3 −1 · 1 file");
    expect(within(row("C")).getByTestId("options-tab-state").textContent).toBe("Failed: vite exited");
    expect(within(row("B")).getByRole("button", { name: "Pick B" })).toBeTruthy();
    expect(within(row("C")).queryByRole("button", { name: "Pick C" })).toBeNull();
  });

  it("Pick X on a row and in the Pick section, More like this and Discard all call the handlers the tiles use", () => {
    const onPick = vi.fn();
    const onMore = vi.fn();
    const onDiscard = vi.fn();
    render(<OptionsTab target={null} prompt={null} options={ready} onPick={onPick} onMore={onMore} onDiscard={onDiscard} />);
    expect(screen.getByTestId("options-tab-head").textContent).toBe("This screen3 options");
    fireEvent.click(within(row("B")).getByRole("button", { name: "Pick B" }));
    expect(onPick).toHaveBeenLastCalledWith("B");

    // The Pick section acts on the chosen row: the first ready one, until another is chosen.
    expect(screen.getByTestId("options-tab-pick").textContent).toBe("Pick A");
    fireEvent.click(within(row("B")).getByRole("button", { name: /Total as headline/ }));
    expect(screen.getByTestId("options-tab-pick").textContent).toBe("Pick B");
    fireEvent.click(screen.getByTestId("options-tab-pick"));
    expect(onPick).toHaveBeenLastCalledWith("B");
    fireEvent.click(screen.getByRole("button", { name: "Ask for 3 more like B" }));
    expect(onMore).toHaveBeenCalledWith("B");
    // A failed option can't be chosen.
    expect((within(row("C")).getByRole("button", { name: /Tinted card/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Discard all options" }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  it("waits while a Pick or More like this runs, and says why one failed", () => {
    const onPick = vi.fn();
    render(<OptionsTab target={null} prompt="x" options={ready} busy note="Couldn't keep option B: gone" onPick={onPick} onMore={() => {}} onDiscard={() => {}} />);
    for (const b of [...screen.getAllByTestId("options-tab-row-pick"), screen.getByTestId("options-tab-pick"), screen.getByTestId("options-tab-more"), screen.getByTestId("options-tab-discard")])
      expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe("Couldn't keep option B: gone");
  });

  it("offers the View only when given, and no More like this when the server can't", () => {
    const onView = vi.fn();
    const { rerender } = render(<OptionsTab target={null} prompt={null} options={ready} onPick={() => {}} onDiscard={() => {}} />);
    expect(screen.queryByRole("group", { name: "Options view" })).toBeNull();
    expect(screen.queryByTestId("options-tab-more")).toBeNull();
    rerender(<OptionsTab target={null} prompt={null} options={ready} view="side" onView={onView} onPick={() => {}} onDiscard={() => {}} />);
    expect(screen.getByRole("button", { name: "Side by side" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Phone" }));
    expect(onView).toHaveBeenCalledWith("phone");
  });

  it("draws no votes without Cloud, and says what picking does", () => {
    render(<OptionsTab target={null} prompt={null} options={ready} onPick={() => {}} onDiscard={() => {}} />);
    const text = screen.getByTestId("options-tab").textContent ?? "";
    expect(text).not.toMatch(/\d+ votes?/);
    expect(text).toContain("Each option is a real branch. Picking merges it into this session as one step and deletes the others.");
  });

  it("reads an option frame's state as the canvas draws it", () => {
    expect(optionState({ letter: "A", name: "a", url: null })).toBe("writing");
    expect(optionState({ letter: "A", name: "a", url: "http://x/" })).toBe("ready");
    expect(optionState({ letter: "A", name: "a", url: "http://x/", error: "no" })).toBe("failed");
  });
});

describe("the right panel's Options tab", () => {
  it("is shown only while there is an option set (else Design), and the thread is Changes", () => {
    expect(shownRightTab("options", true)).toBe("options");
    expect(shownRightTab("options", false)).toBe("inspector");
    expect(shownRightTab("prompt", true)).toBe("history");
    expect(shownRightTab("review", false)).toBe("review");
  });

  it("sits between Design and Changes, before Run when both are there", () => {
    expect(rightTabs(false, true).map((t) => t.label)).toEqual(["Design", "Options", "Changes", "Review"]);
    expect(rightTabs(true, true).map((t) => t.label)).toEqual(["Design", "Options", "Run", "Changes", "Review"]);
    expect(shownRightTab("run", true, false)).toBe("inspector");
    expect(shownRightTab("run", false, true)).toBe("run");
  });
});
