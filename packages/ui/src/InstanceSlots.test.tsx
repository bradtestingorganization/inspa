import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type InstanceSlots as SlotsInfo, type SlotEditResponse, type SlotOp } from "./api.js";
import type { CatalogComponent } from "./components.js";
import { InstanceSlots } from "./InstanceSlots.js";
import { namedInType, slotAgentPrompt, slotFits, slotItemLabel, slotSummary } from "./slotsModel.js";

afterEach(cleanup);

const SITE = "src/App.tsx:5:5";
const comp = (name: string): CatalogComponent => ({ name, file: `src/components/${name}.tsx`, line: 1, folder: "src/components", shared: true, props: [], extends: [], uses: 1 });
const CATALOG = [comp("Card"), comp("Badge"), comp("StatusIcon"), comp("Button")];

const INFO: SlotsInfo = {
  tag: "Card",
  src: SITE,
  component: { name: "Card", file: "src/components/Card.tsx" },
  slots: [
    {
      name: "children",
      kind: "children",
      render: false,
      declared: true,
      type: "ReactNode",
      required: false,
      written: "jsx",
      editable: true,
      items: [
        { kind: "text", text: "Paid this month" },
        { kind: "element", tag: "Badge", src: "src/App.tsx:7:7", component: true },
      ],
    },
    { name: "icon", kind: "prop", render: false, declared: true, type: "ReactNode", required: false, written: "empty", editable: true, items: [] },
    { name: "title", kind: "prop", render: false, declared: true, type: "ReactNode", required: true, written: "text", editable: true, items: [{ kind: "text", text: "Invoices" }] },
    { name: "renderRow", kind: "prop", render: true, declared: true, type: "(r: Row) => ReactNode", required: false, written: "code", editable: false, items: [{ kind: "expression", text: "(r) => <Row r={r} />" }] },
  ],
};

const OK: SlotEditResponse = { file: "src/App.tsx", src: SITE, files: ["src/App.tsx"], message: "<Card> icon: filled with <StatusIcon>", step: 3, missing: [] };

function setup(over: { editSlot?: (req: { src: string; op: SlotOp }) => Promise<SlotEditResponse>; onAskAgent?: (p: string) => void } = {}) {
  const readSlots = vi.fn(() => Promise.resolve(INFO));
  const editSlot = vi.fn(over.editSlot ?? (() => Promise.resolve(OK)));
  const onApplied = vi.fn();
  const onSelect = vi.fn();
  const onHighlight = vi.fn();
  const onAskAgent = over.onAskAgent ?? vi.fn();
  render(
    <InstanceSlots
      site={SITE}
      component="Card"
      readSlots={readSlots}
      editSlot={editSlot}
      loadCatalog={() => Promise.resolve(CATALOG)}
      route={() => ({ route: "/" })}
      onApplied={onApplied}
      onSelect={onSelect}
      onHighlight={onHighlight}
      onAskAgent={onAskAgent}
    />,
  );
  return { readSlots, editSlot, onApplied, onSelect, onHighlight, onAskAgent };
}

describe("InstanceSlots", () => {
  it("lists each slot with its content: items in order, empty, text, code", async () => {
    setup();
    const children = await screen.findByTestId("slot-children");
    expect(within(children).getByText("2 items")).toBeTruthy();
    expect(within(children).getAllByTestId("slot-children-item").map((li) => li.querySelector(".ip-slot-item-label")!.textContent)).toEqual(["“Paid this month”", "<Badge>"]);
    expect(within(screen.getByTestId("slot-icon")).getByText("Empty")).toBeTruthy();
    expect(within(screen.getByTestId("slot-title")).getAllByText("“Invoices”").length).toBeGreaterThan(0);
    expect(within(screen.getByTestId("slot-renderRow")).getByText("Render function")).toBeTruthy();
    expect(screen.getByTestId("slot-renderRow").getAttribute("data-editable")).toBe("false");
  });

  it("fills an empty slot from the picker, filtered to the components that fit, as one edit", async () => {
    const { editSlot, onApplied } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "Fill icon" }));
    const picker = await screen.findByTestId("slot-picker");
    await waitFor(() => expect(within(picker).getAllByTestId("slot-choice").length).toBe(3));
    // `icon` → StatusIcon fits first; the instance's own <Card> is never offered.
    expect(within(picker).getByText("Fits")).toBeTruthy();
    expect(within(picker).getAllByTestId("slot-choice").map((b) => b.querySelector("code")!.textContent)).toEqual(["<StatusIcon>", "<Badge>", "<Button>"]);
    fireEvent.click(within(picker).getAllByTestId("slot-choice")[0]!);
    await waitFor(() => expect(onApplied).toHaveBeenCalledWith(OK));
    expect(editSlot).toHaveBeenCalledWith({ src: SITE, op: { op: "fill", slot: "icon", component: { name: "StatusIcon", file: "src/components/StatusIcon.tsx" } }, route: "/" });
    expect(screen.queryByTestId("slot-picker")).toBeNull();
  });

  it("adds to a filled slot, reorders, and selects and outlines an item on the canvas", async () => {
    const { editSlot, onSelect, onHighlight } = setup();
    const children = await screen.findByTestId("slot-children");
    fireEvent.click(within(children).getByRole("button", { name: "Move <Badge> up" }));
    await waitFor(() => expect(editSlot).toHaveBeenCalledWith({ src: SITE, op: { op: "move", slot: "children", index: 1, to: 0 }, route: "/" }));
    expect((within(children).getByRole("button", { name: "Move “Paid this month” up" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(within(children).getByText("<Badge>"));
    expect(onSelect).toHaveBeenCalledWith("src/App.tsx:7:7");
    fireEvent.mouseEnter(within(children).getAllByTestId("slot-children-item")[1]!);
    expect(onHighlight).toHaveBeenLastCalledWith("src/App.tsx:7:7");
    fireEvent.mouseLeave(children);
    expect(onHighlight).toHaveBeenLastCalledWith(null);

    fireEvent.click(within(children).getByRole("button", { name: "Add to children" }));
    const picker = await screen.findByTestId("slot-picker");
    await waitFor(() => expect(within(picker).getAllByTestId("slot-choice").length).toBe(3));
    fireEvent.click(within(picker).getByText("<Button>"));
    await waitFor(() => expect(editSlot).toHaveBeenLastCalledWith({ src: SITE, op: { op: "insert", slot: "children", component: { name: "Button", file: "src/components/Button.tsx" } }, route: "/" }));
  });

  it("edits a text item in place, and removes an item from its menu", async () => {
    const { editSlot } = setup();
    const children = await screen.findByTestId("slot-children");
    fireEvent.click(within(children).getByText("“Paid this month”"));
    const input = await screen.findByRole("textbox", { name: "Text for children" });
    fireEvent.change(input, { target: { value: "Paid today" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(editSlot).toHaveBeenCalledWith({ src: SITE, op: { op: "text", slot: "children", text: "Paid today", index: 0 }, route: "/" }));

    fireEvent.click(within(children).getByRole("button", { name: "<Badge> actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
    await waitFor(() => expect(editSlot).toHaveBeenLastCalledWith({ src: SITE, op: { op: "clear", slot: "children", index: 1 }, route: "/" }));
  });

  it("won't clear a required slot", async () => {
    setup();
    const title = await screen.findByTestId("slot-title");
    fireEvent.click(within(title).getByRole("button", { name: "title actions" }));
    const clear = await screen.findByRole("menuitem", { name: "Clear (required)" });
    expect(clear.getAttribute("aria-disabled")).toBe("true");
  });

  it("hands a render-function slot to the agent with a precise instruction, without writing", async () => {
    const { editSlot, onAskAgent } = setup();
    const row = await screen.findByTestId("slot-renderRow");
    fireEvent.click(within(row).getByRole("button", { name: "Fill renderRow" }));
    const picker = await screen.findByTestId("slot-picker");
    await waitFor(() => expect(within(picker).getAllByTestId("slot-choice").length).toBe(3));
    fireEvent.click(within(picker).getByText("<Badge>"));
    expect(editSlot).not.toHaveBeenCalled();
    expect(onAskAgent).toHaveBeenCalledWith(
      "Make the `renderRow` prop of the <Card> at src/App.tsx:5:5 render <Badge /> (import Badge from src/components/Badge.tsx if the file doesn't yet) instead of what it renders now. Keep it a render function with the same parameters. Give any required props sensible values. Change nothing else.",
    );
  });

  it("falls back to the agent when the server says the code isn't JSX it can rewrite, and shows other refusals", async () => {
    const onAskAgent = vi.fn();
    let reason = "code";
    setup({ editSlot: () => Promise.reject(new ApiError("not JSX", 422, reason)), onAskAgent });
    fireEvent.click(await screen.findByRole("button", { name: "Fill icon" }));
    const picker = await screen.findByTestId("slot-picker");
    await waitFor(() => expect(within(picker).getAllByTestId("slot-choice").length).toBe(3));
    fireEvent.click(within(picker).getByText("<Badge>"));
    await waitFor(() => expect(onAskAgent).toHaveBeenCalledTimes(1));
    expect(onAskAgent.mock.calls[0]![0]).toContain("the `icon` prop of the <Card> at src/App.tsx:5:5 render <Badge />");

    reason = "required";
    const title = screen.getByTestId("slot-title");
    fireEvent.click(within(title).getByText("“Invoices”", { selector: "button" }));
    const input = await screen.findByRole("textbox", { name: "Text for title" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect((await screen.findByRole("status")).textContent).toBe("not JSX");
    expect(onAskAgent).toHaveBeenCalledTimes(1);
  });
});

describe("slotsModel", () => {
  it("labels items and slots", () => {
    expect(slotItemLabel({ kind: "element", tag: "" })).toBe("<>…</>");
    expect(slotItemLabel({ kind: "expression", text: "total" })).toBe("{total}");
    expect(slotSummary(INFO.slots[2]!)).toBe("“Invoices”");
    expect(slotSummary({ ...INFO.slots[1]!, required: true })).toBe("Empty (required)");
  });

  it("finds the components a slot's type names, else ranks by the slot's name", () => {
    expect(namedInType("ReactElement<typeof StatusIcon> | null")).toEqual(["StatusIcon"]);
    expect(namedInType("React.ReactElement<ButtonProps>")).toEqual(["Button"]);
    expect(namedInType("ReactNode")).toEqual([]);
    expect(slotFits({ name: "action", type: "ReactElement<ButtonProps>" }, CATALOG, "Card")).toEqual({ fits: [CATALOG[3]], others: [] });
    expect(slotFits({ name: "children", type: "ReactNode" }, CATALOG, "Card").fits.map((c) => c.name)).toEqual(["Badge", "StatusIcon", "Button"]);
  });

  it("writes the agent's instruction for each change", () => {
    const slot = INFO.slots[0]!;
    const c = { name: "Badge", file: "src/components/Badge.tsx" };
    expect(slotAgentPrompt("Card", SITE, slot, { kind: "replace", index: 1, component: c })).toBe(
      "In the children of the <Card> at src/App.tsx:5:5, replace <Badge> with <Badge /> (import Badge from src/components/Badge.tsx if the file doesn't yet). Give any required props sensible values. Change nothing else.",
    );
    expect(slotAgentPrompt("Card", SITE, slot, { kind: "text", text: "Hi", index: 0 })).toBe('Make the children of the <Card> at src/App.tsx:5:5 say "Hi" in place of “Paid this month”. Change nothing else.');
  });
});
