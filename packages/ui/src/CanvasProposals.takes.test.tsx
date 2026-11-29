/**
 * A screen draft's takes side by side (#138, MODE-Drafts): Take A, Take B, Take C, each rendered from its own
 * hidden page, with Pick; the picked one marked and the others kept at rest.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DraftTakes, draftTakesFor, takeRoute } from "./CanvasProposals.js";

afterEach(cleanup);

describe("DraftTakes (#138)", () => {
  it("shows three labelled takes side by side, each from its own page, with Pick on each", () => {
    render(<DraftTakes draft={{ slug: "welcome", takes: ["A", "B", "C"] }} appUrl="http://127.0.0.1:5173/" onPick={() => {}} />);
    const takes = screen.getAllByTestId("draft-take");
    expect(takes.map((t) => t.getAttribute("data-take"))).toEqual(["A", "B", "C"]);
    expect(takes.map((t) => within(t).getByText(/^Take [A-C]$/).textContent)).toEqual(["Take A", "Take B", "Take C"]);
    expect(takes.map((t) => t.querySelector("iframe")!.getAttribute("src"))).toEqual([
      "http://127.0.0.1:5173/__inspa/proto/welcome",
      "http://127.0.0.1:5173/__inspa/proto/welcome?take=B",
      "http://127.0.0.1:5173/__inspa/proto/welcome?take=C",
    ]);
    expect(screen.getAllByRole("button", { name: "Pick" })).toHaveLength(3);
  });

  it("Pick calls back with the draft and the letter; the picked one is marked and has no Pick, the others stay", async () => {
    const onPick = vi.fn(async () => {});
    const { rerender } = render(<DraftTakes draft={{ slug: "welcome", takes: ["A", "B", "C"] }} appUrl="http://x/" onPick={onPick} />);
    await act(async () => {
      fireEvent.click(within(screen.getByRole("region", { name: "Take B" })).getByRole("button", { name: "Pick" }));
    });
    expect(onPick).toHaveBeenCalledWith("welcome", "B");
    rerender(<DraftTakes draft={{ slug: "welcome", takes: ["A", "B", "C"], picked: "B" }} appUrl="http://x/" onPick={onPick} />);
    const b = screen.getByRole("region", { name: "Take B" });
    expect(b.hasAttribute("data-picked")).toBe(true);
    expect(within(b).getByText("Picked")).toBeTruthy();
    expect(within(b).queryByRole("button", { name: "Pick" })).toBeNull();
    for (const l of ["A", "C"]) {
      const t = screen.getByRole("region", { name: `Take ${l}` });
      expect(t.hasAttribute("data-picked")).toBe(false);
      expect(within(t).getByRole("button", { name: "Pick" })).toBeTruthy();
    }
  });

  it("one take shows on its own with no Pick (one result by default), and says so when the app isn't running", () => {
    render(<DraftTakes draft={{ slug: "welcome", takes: ["A"] }} appUrl={null} onPick={() => {}} />);
    expect(screen.getAllByTestId("draft-take")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Pick" })).toBeNull();
    expect(screen.getByText(/app isn't running/)).toBeTruthy();
    expect(takeRoute("welcome", "A")).toBe("/__inspa/proto/welcome");
    expect(takeRoute("welcome", "D")).toBe("/__inspa/proto/welcome?take=D");
  });
});

describe("draftTakesFor (#138)", () => {
  const list = [
    { slug: "welcome", takes: ["A", "B", "C"], picked: "B" },
    { slug: "billing", takes: ["A"] },
    { slug: "odd", takes: ["A", "b", "AB", "C", "C"], picked: "Z" },
  ];

  it("gives a screen draft's takes and pick for its hidden page, with or without a query", () => {
    expect(draftTakesFor("/__inspa/proto/welcome", list)).toEqual({ slug: "welcome", takes: ["A", "B", "C"], picked: "B" });
    expect(draftTakesFor("/__inspa/proto/welcome?take=B", list)).toEqual({ slug: "welcome", takes: ["A", "B", "C"], picked: "B" });
  });

  it("is null for one take (the plain frame), an app route, an unknown draft or no list yet", () => {
    expect(draftTakesFor("/__inspa/proto/billing", list)).toBeNull();
    expect(draftTakesFor("/invoices", list)).toBeNull();
    expect(draftTakesFor("/__inspa/proto/nope", list)).toBeNull();
    expect(draftTakesFor("/__inspa/proto/welcome", null)).toBeNull();
    expect(draftTakesFor(null, list)).toBeNull();
  });

  it("drops letters that aren't one A-Z and ignores a pick that isn't a take", () => {
    expect(draftTakesFor("/__inspa/proto/odd", list)).toEqual({ slug: "odd", takes: ["A", "C"] });
  });
});
