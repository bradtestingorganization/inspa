import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SwapPlan, SwapRequest } from "./api.js";
import { swapCommand } from "./commands.js";
import type { CatalogComponent } from "./components.js";
import { SwapPicker } from "./SwapPicker.js";

afterEach(cleanup);

const comp = (name: string, shared = true, uses = 1): CatalogComponent => ({
  name,
  file: `src/components/${name}.tsx`,
  line: 1,
  folder: "src/components",
  shared,
  props: [],
  extends: [],
  uses,
});
const CATALOG = [comp("Button"), comp("Card"), comp("PageHeader", false, 2), comp("Once", false, 1)];

const PLAN: SwapPlan = {
  file: "src/billing/InvoicesPage.tsx",
  target: "src/billing/InvoicesPage.tsx:33:13",
  src: "src/billing/InvoicesPage.tsx:33:13",
  fromTag: "Button",
  toTag: "Card",
  kept: [],
  dropped: ["variant"],
  missing: [],
  children: true,
  childrenHidden: false,
};

function setup(target: { src: string; tag: string; component?: string } = { src: PLAN.target, tag: "button", component: "Button" }) {
  const planSwap = vi.fn(() => Promise.resolve(PLAN));
  const swap = vi.fn((req: SwapRequest) => Promise.resolve({ file: PLAN.file, src: PLAN.src, files: [PLAN.file], message: "Swapped <Button> → <Card> (dropped variant)", step: 2, plan: { ...PLAN, target: req.target } }));
  const onApplied = vi.fn();
  render(<SwapPicker target={target} catalog={CATALOG} planSwap={planSwap} swap={swap} route={() => ({ route: "/" })} onApplied={onApplied} onClose={() => {}} />);
  return { planSwap, swap, onApplied };
}

describe("SwapPicker (#405)", () => {
  it("lists Library components with the current one disabled, previews dropped props, then swaps as one request", async () => {
    const { planSwap, swap, onApplied } = setup();
    const choices = screen.getAllByTestId("swap-choice");
    expect(choices.map((c) => c.textContent)).toEqual(["<Button>current", "<Card>src/components/Card.tsx", "<PageHeader>src/components/PageHeader.tsx"]);
    expect((choices[0] as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(choices[1]!);
    await waitFor(() => expect(screen.getByTestId("swap-dropped").textContent).toContain("Drops: variant"));
    expect(planSwap).toHaveBeenCalledWith(PLAN.target, { name: "Card", file: "src/components/Card.tsx" });
    expect(screen.getByTestId("swap-kept").textContent).toBe("Keeps: children");
    fireEvent.click(screen.getByTestId("swap-apply"));
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
    expect(swap).toHaveBeenCalledWith({ target: PLAN.target, component: { name: "Card", file: "src/components/Card.tsx" }, route: "/" });
  });

  it("a plain element can be swapped to any component", () => {
    setup({ src: "src/App.tsx:4:5", tag: "div" });
    expect(screen.getAllByTestId("swap-choice").every((c) => !(c as HTMLButtonElement).disabled)).toBe(true);
  });

  it("the ⌘K command follows the selection", () => {
    expect(swapCommand({ enabled: false, open: () => {} }).disabled).toBe(true);
    expect(swapCommand({ enabled: true, open: () => {} })).toMatchObject({ id: "swap-component", title: "Swap component", disabled: false });
  });
});
