import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ElementBar, type ElementBarProps } from "./ElementBar.js";
import { PROTOCOL_VERSION, type Selection } from "./protocol.js";

afterEach(cleanup);

const TOKENS = [
  { name: "--space-1", value: "4px", file: "src/tokens.css" },
  { name: "--space-2", value: "8px", file: "src/tokens.css" },
  { name: "--space-3", value: "12px", file: "src/tokens.css" },
  { name: "--radius-md", value: "8px", file: "src/tokens.css" },
  { name: "--color-ink", value: "#0e0f12", file: "src/tokens.css" },
  { name: "--color-danger", value: "#b42318", file: "src/tokens.css" },
  { name: "--font-size-md", value: "14px", file: "src/tokens.css" },
  { name: "--font-size-lg", value: "18px", file: "src/tokens.css" },
];
const loadTokens = async () => ({ tokens: TOKENS });

function sel(over: Partial<Selection> = {}): Selection {
  return {
    src: "src/Card.tsx:6:7",
    source: { file: "src/Card.tsx", line: 6, column: 7 },
    component: "Card",
    tag: "h2",
    props: {},
    rect: { x: 40, y: 120, width: 200, height: 30 },
    label: "<h2> src/Card.tsx:6",
    text: "Invoices",
    ...over,
  };
}

const TEXT_STYLE = { display: "block", "font-size": "14px", "font-weight": "400", color: "rgb(14, 15, 18)", "text-align": "start", padding: "0px", "border-radius": "0px" };

function renderBar(over: Partial<ElementBarProps> = {}) {
  const props: ElementBarProps = { selection: sel(), computed: TEXT_STYLE, zoom: 100, loadTokens, onPick: vi.fn(), ...over };
  const r = render(<ElementBar {...props} />);
  return { ...r, props };
}

const bar = () => screen.queryByTestId("element-bar");

describe("ElementBar", () => {
  it("a text element: select parent, the chip naming it, then edit text, size, weight, colour, alignment and ⋯, as icons", async () => {
    const onEditText = vi.fn();
    renderBar({ onEditText, onCommand: vi.fn(), onSelectParent: vi.fn() });
    const b = bar()!;
    expect(b.getAttribute("role")).toBe("toolbar");
    expect(b.getAttribute("data-kind")).toBe("text");
    expect(b.querySelector(".ip-ebar-chip")!.textContent).toBe("h2");
    for (const id of ["ebar-select-parent", "ebar-edit-text", "ebar-font-size", "ebar-weight", "ebar-color", "ebar-align-left", "ebar-more"]) expect(screen.getByTestId(id), id).toBeTruthy();
    expect(screen.queryByTestId("ebar-padding")).toBeNull();
    // No Ask: the composer is the place to ask.
    expect(screen.queryByTestId("ebar-ask")).toBeNull();
    expect(screen.queryByRole("button", { name: /Ask/ })).toBeNull();
    // Select parent leads, then the chip.
    expect(b.firstElementChild!.getAttribute("data-testid")).toBe("ebar-select-parent");
    // Icons instead of words: the stepper shows its icon and the value; the name is its group label and tooltip.
    await waitFor(() => expect(screen.getByTestId("ebar-font-size").textContent).toBe("md"));
    expect(screen.getByTestId("ebar-font-size").getAttribute("aria-label")).toBe("Size");
    expect(screen.getByTestId("ebar-font-size").querySelector(".ip-ebar-value svg")!.getAttribute("data-icon")).toBe("font-size");
    expect(screen.getByTestId("ebar-weight").textContent).toBe("400");
    expect(screen.getByTestId("ebar-weight").getAttribute("aria-label")).toBe("Weight: Regular");
    expect(screen.getByTestId("ebar-weight").getAttribute("title")).toBe("Weight: Regular");
    expect(screen.getByTestId("ebar-color").querySelector("svg")!.getAttribute("data-icon")).toBe("text-colour");
    expect(screen.getByTestId("ebar-font-size").querySelector(".ip-ebar-value")!.getAttribute("title")).toBe("Size: font-size-md");
    expect(screen.getByTestId("ebar-align-left").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("ebar-edit-text"));
    expect(onEditText).toHaveBeenCalledTimes(1);
  });

  it("a size click hands the Design tab's token step to onPick (applied at once by App)", async () => {
    const { props } = renderBar();
    await waitFor(() => expect((screen.getByTestId("ebar-font-size-more") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("ebar-font-size-more"));
    expect(props.onPick).toHaveBeenCalledWith({ prop: "font-size", value: "var(--font-size-lg)", token: "--font-size-lg" });
    // The end of the scale: nothing to step to.
    cleanup();
    renderBar({ computed: { ...TEXT_STYLE, "font-size": "18px" } });
    await waitFor(() => expect((screen.getByTestId("ebar-font-size-less") as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByTestId("ebar-font-size-more") as HTMLButtonElement).disabled).toBe(true);
  });

  it("alignment, weight and colour each pick one change", async () => {
    const { props } = renderBar();
    fireEvent.click(screen.getByTestId("ebar-align-center"));
    expect(props.onPick).toHaveBeenLastCalledWith({ prop: "text-align", value: "center" });
    fireEvent.click(screen.getByTestId("ebar-weight"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Bold" }));
    expect(props.onPick).toHaveBeenLastCalledWith({ prop: "font-weight", value: "700" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("ebar-color").getAttribute("aria-label")).toBe("Text colour: color-ink"));
    fireEvent.click(screen.getByTestId("ebar-color"));
    fireEvent.click(await screen.findByRole("menuitem", { name: /color-danger/ }));
    expect(props.onPick).toHaveBeenLastCalledWith({ prop: "color", value: "var(--color-danger)", token: "--color-danger" });
  });

  it("a flex container: padding, gap, radius, fill and direction", async () => {
    const { props } = renderBar({
      selection: sel({ tag: "section", text: "Invoices Due Paid" }),
      computed: { display: "flex", "flex-direction": "row", padding: "8px", gap: "8px", "border-radius": "0px", "background-color": "rgba(0, 0, 0, 0)" },
    });
    expect(bar()!.getAttribute("data-kind")).toBe("container");
    for (const id of ["ebar-padding", "ebar-gap", "ebar-radius", "ebar-background-color", "ebar-direction-row", "ebar-direction-column"]) expect(screen.getByTestId(id), id).toBeTruthy();
    expect(screen.queryByTestId("ebar-font-size")).toBeNull();
    await waitFor(() => expect((screen.getByTestId("ebar-padding-more") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("ebar-padding-more"));
    expect(props.onPick).toHaveBeenLastCalledWith({ prop: "padding", value: "var(--space-3)", token: "--space-3" });
    fireEvent.click(screen.getByTestId("ebar-gap-less"));
    expect(props.onPick).toHaveBeenLastCalledWith({ prop: "gap", value: "var(--space-1)", token: "--space-1" });
    fireEvent.click(screen.getByTestId("ebar-direction-column"));
    expect(props.onPick).toHaveBeenLastCalledWith({ prop: "flex-direction", value: "column" });
  });

  it("an image: Replace image opens the image picker; fit and radius", () => {
    const onReplaceImage = vi.fn();
    const { props } = renderBar({ selection: sel({ tag: "img", text: "" }), computed: { display: "block", "border-radius": "0px" }, onReplaceImage });
    expect(bar()!.getAttribute("data-kind")).toBe("image");
    expect(screen.getByRole("button", { name: "Replace image" })).toBe(screen.getByTestId("ebar-replace-image"));
    expect(screen.getByTestId("ebar-replace-image").textContent).toBe("");
    fireEvent.click(screen.getByTestId("ebar-replace-image"));
    expect(onReplaceImage).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Fit: cover" })).toBe(screen.getByTestId("ebar-fit-cover"));
    fireEvent.click(screen.getByTestId("ebar-fit-contain"));
    expect(props.onPick).toHaveBeenLastCalledWith({ prop: "object-fit", value: "contain" });
    expect(screen.getByTestId("ebar-radius")).toBeTruthy();
  });

  it("a component instance: its props as quick picks (the Instance props write), go to and edit component", async () => {
    const onSet = vi.fn(async () => true);
    const onGoToComponent = vi.fn();
    const toggle = vi.fn();
    renderBar({
      selection: sel({ tag: "button", component: "Button", usage: "src/App.tsx:9:9", src: "src/ui/Button.tsx:2:40", source: { file: "src/ui/Button.tsx", line: 2, column: 40 }, text: "Pay" }),
      computed: { display: "inline-flex" },
      props: {
        loadDetail: async () => ({
          name: "Button",
          file: "src/ui/Button.tsx",
          props: [
            { name: "variant", type: '"primary" | "secondary"', values: ["primary", "secondary"], default: "primary" },
            { name: "disabled", type: "boolean", default: "false" },
            { name: "onClick", type: "() => void" },
          ],
          callSites: [],
        }) as never,
        readProps: async () => ({ tag: "Button", props: [{ name: "variant", kind: "string", value: "primary" }], spreads: [], src: "src/App.tsx:9:9" }) as never,
        onSet,
      },
      onGoToComponent,
      editComponent: { on: false, toggle },
    });
    expect(bar()!.getAttribute("data-kind")).toBe("component");
    expect(bar()!.querySelector(".ip-ebar-chip")!.textContent).toBe("<Button>");
    const variant = await screen.findByTestId("ebar-prop-variant");
    expect(variant.textContent).toContain("primary");
    fireEvent.click(variant);
    fireEvent.click(await screen.findByRole("menuitem", { name: "secondary" }));
    expect(onSet).toHaveBeenCalledWith("variant", { kind: "string", value: "secondary" }, "primary");
    fireEvent.click(screen.getByTestId("ebar-prop-disabled"));
    expect(onSet).toHaveBeenLastCalledWith("disabled", { kind: "boolean", value: true }, null);
    expect(screen.queryByTestId("ebar-prop-onClick")).toBeNull();
    fireEvent.click(screen.getByTestId("ebar-go-to-component"));
    expect(onGoToComponent).toHaveBeenCalledWith({ name: "Button", file: "src/ui/Button.tsx" });
    expect(screen.getByRole("button", { name: "Edit component" })).toBe(screen.getByTestId("ebar-edit-component"));
    expect(screen.getByTestId("ebar-edit-component").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByTestId("ebar-edit-component"));
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("Select parent (with its shortcut in the tooltip) and the ⋯ menu's Duplicate, Lock, Make component and Delete", async () => {
    const onCommand = vi.fn();
    const onMakeComponent = vi.fn();
    const onSelectParent = vi.fn();
    renderBar({ onCommand, onMakeComponent, onSelectParent, locked: true });
    const up = screen.getByRole("button", { name: "Select parent" });
    expect(up.getAttribute("title")).toMatch(/^Select parent \((⇧↩|Shift\+Enter)\)$/);
    fireEvent.click(up);
    expect(onSelectParent).toHaveBeenCalledTimes(1);
    const open = async (name: string | RegExp) => {
      fireEvent.click(screen.getByTestId("ebar-more"));
      fireEvent.click(await screen.findByRole("menuitem", { name }));
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    };
    await open(/Duplicate/);
    expect(onCommand).toHaveBeenLastCalledWith("duplicate");
    await open(/Unlock/);
    expect(onCommand).toHaveBeenLastCalledWith("lock");
    await open(/Make component/);
    expect(onMakeComponent).toHaveBeenCalledTimes(1);
    await open(/Delete/);
    expect(onCommand).toHaveBeenLastCalledWith("delete");
  });

  it("hides when told, on Esc until the selection changes, and while the composer has focus", () => {
    const { rerender, props } = renderBar({ hidden: true });
    expect(bar()).toBeNull();
    rerender(<ElementBar {...props} hidden={false} />);
    expect(bar()).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(bar()).toBeNull();
    rerender(<ElementBar {...props} hidden={false} selection={sel({ src: "src/Card.tsx:9:3" })} />);
    expect(bar()).not.toBeNull();
    cleanup();

    const composer = createRef<HTMLInputElement>();
    render(
      <>
        <input ref={composer} aria-label="Describe the change" />
        <ElementBar {...props} hidden={false} composer={composer} />
      </>,
    );
    expect(bar()).not.toBeNull();
    act(() => composer.current!.focus());
    expect(bar()).toBeNull();
    act(() => composer.current!.blur());
    expect(bar()).not.toBeNull();
  });

  it("sits above the element at the frame's zoom, and follows the box the overlay reports", async () => {
    const frame = { postMessage: vi.fn() } as unknown as Window;
    renderBar({ zoom: 50, sessionWindow: () => frame, sessionOrigin: "http://localhost:5173" });
    // 120 × 0.5 = 60, minus the strip kept for the overlay's selection chip (28 × 0.5), the 8px gap and the 32px bar.
    expect(bar()!.style.top).toBe("6px");
    expect(bar()!.style.left).toBe("20px");
    await waitFor(() => expect(frame.postMessage).toHaveBeenCalledWith({ type: "inspa:get-view", version: PROTOCOL_VERSION }, "http://localhost:5173"));
    const view = (selected: { x: number; y: number; width: number; height: number }) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: { type: "inspa:view", version: PROTOCOL_VERSION, url: "http://localhost:5173/", scrollX: 0, scrollY: 0, selected },
            origin: "http://localhost:5173",
            source: frame as unknown as MessageEventSource,
          }),
        );
      });
    view({ x: 100, y: 400, width: 200, height: 30 });
    await waitFor(() => expect(bar()!.style.top).toBe("146px"));
    expect(bar()!.style.left).toBe("50px");
    expect(bar()!.hasAttribute("data-away")).toBe(false);
    // Once the overlay answers, it is asked again while the bar shows.
    const asked = (frame.postMessage as ReturnType<typeof vi.fn>).mock.calls.length;
    await waitFor(() => expect((frame.postMessage as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(asked));
    // The element moves (the page scrolls): the bar steps away until it settles, then sits by the new box.
    view({ x: 100, y: 300, width: 200, height: 30 });
    expect(bar()!.hasAttribute("data-away")).toBe(true);
    await waitFor(() => expect(bar()!.hasAttribute("data-away")).toBe(false));
    expect(bar()!.style.top).toBe("96px");
  });
});
