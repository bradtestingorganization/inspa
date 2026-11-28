import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DockAsk, type DockAskProps } from "./DockAsk.js";
import type { OmnibarChip } from "./palette/omnibar.js";

afterEach(cleanup);

const CHIPS: OmnibarChip[] = [
  { level: "session", label: "Invoice polish" },
  { level: "screen", label: "/invoices" },
  { level: "element", label: "<Button>", detail: "InvoicesPage.tsx:33" },
];

function setup(over: Partial<DockAskProps> = {}) {
  const props: DockAskProps = {
    chips: CHIPS,
    text: "",
    recent: ["Make it bigger", "Quieter, like a label", "Make it bigger"],
    blocked: () => null,
    onAsk: vi.fn(),
    onTicket: vi.fn(),
    onFill: vi.fn(),
    ...over,
  };
  const view = render(
    <div className="ip-dock" data-testid="the-dock">
      <DockAsk {...props} />
    </div>,
  );
  const dock = screen.getByTestId("the-dock");
  const open = (on: boolean) => act(() => (on ? dock.setAttribute("data-open", "") : dock.removeAttribute("data-open")));
  const rerender = (next: Partial<DockAskProps>) =>
    view.rerender(
      <div className="ip-dock" data-testid="the-dock">
        <DockAsk {...props} {...next} />
      </div>,
    );
  return { props, open, rerender, tray: () => screen.getByTestId("dock-ask") };
}

describe("The dock's Ask tray", () => {
  it("shows only while the dock is open (its field has focus)", async () => {
    const { open, tray } = setup();
    expect(tray().hidden).toBe(true);
    expect(within(tray()).queryByTestId("dock-ask-agent")).toBeNull();
    open(true);
    await act(async () => {});
    expect(tray().hidden).toBe(false);
    expect(within(tray()).getByTestId("dock-ask-agent")).toBeTruthy();
    open(false);
    await act(async () => {});
    expect(tray().hidden).toBe(true);
  });

  it("with nothing typed: asks for text first and lists the recent prompts, which fill the composer", async () => {
    const { open, props, tray } = setup();
    open(true);
    await act(async () => {});
    const ask = within(tray()).getByTestId("dock-ask-agent");
    expect(ask.textContent).toContain("Ask the agent about this element");
    expect(ask.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(ask);
    expect(props.onAsk).not.toHaveBeenCalled();
    // Recent, deduplicated, newest first.
    const rows = within(tray()).getAllByRole("button").filter((b) => b.dataset.row === "prompt");
    expect(rows.map((r) => r.textContent)).toEqual(["Make it biggerPrompt", "Quieter, like a labelPrompt"]);
    fireEvent.click(rows[1]!);
    expect(props.onFill).toHaveBeenCalledWith("Quieter, like a label");
  });

  it("with text: Ask, 3 options and Ticket act on the selection", async () => {
    const { open, props, tray } = setup({ text: "make it red" });
    open(true);
    await act(async () => {});
    expect(within(tray()).getByTestId("dock-ask-agent").textContent).toContain('Ask the agent: "make it red"');
    expect(within(tray()).queryAllByRole("button").some((b) => b.dataset.row === "prompt")).toBe(false);
    fireEvent.click(within(tray()).getByTestId("dock-ask-agent"));
    expect(props.onAsk).toHaveBeenLastCalledWith("element", 1);
    fireEvent.click(within(tray()).getByTestId("dock-ask-options"));
    expect(props.onAsk).toHaveBeenLastCalledWith("element", 3);
    fireEvent.click(within(tray()).getByTestId("dock-ask-ticket"));
    expect(props.onTicket).toHaveBeenCalledWith("element");
  });

  it("a wider chip asks about the screen instead, until the tray opens again", async () => {
    const { open, props, tray } = setup({ text: "denser" });
    open(true);
    await act(async () => {});
    const chips = within(within(tray()).getByTestId("dock-ask-chips")).getAllByRole("button");
    expect(chips.map((c) => c.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"]);
    fireEvent.click(chips[1]!);
    expect(tray().dataset.level).toBe("screen");
    expect(within(tray()).getByText("Acts on this screen")).toBeTruthy();
    fireEvent.click(within(tray()).getByTestId("dock-ask-agent"));
    expect(props.onAsk).toHaveBeenLastCalledWith("screen", 1);
    open(false);
    await act(async () => {});
    open(true);
    await act(async () => {});
    expect(tray().dataset.level).toBe("element");
  });

  it("says why a row can't run, and does not run it", async () => {
    const { open, props, tray } = setup({ text: "make it red", blocked: (_l, n) => (n > 1 ? "Options need one selected element" : null) });
    open(true);
    await act(async () => {});
    const options = within(tray()).getByTestId("dock-ask-options");
    expect(options.getAttribute("aria-disabled")).toBe("true");
    expect(options.textContent).toContain("Options need one selected element");
    fireEvent.click(options);
    expect(props.onAsk).not.toHaveBeenCalled();
  });
});
