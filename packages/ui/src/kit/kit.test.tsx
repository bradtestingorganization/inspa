/**
 * Kit wrappers (#899): roles, names and keyboard behaviour of the Base UI primitives as we wrap them.
 * Screen-reader behaviour is checked through the ARIA they expose (roles, names, aria-expanded,
 * aria-selected, aria-pressed, labelling), which is what assistive tech reads.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  Avatars,
  Badge,
  Checkbox,
  ContextMenu,
  Dialog,
  initialsOf,
  Kbd,
  Menu,
  Popover,
  Progress,
  ScrollArea,
  Select,
  Switch,
  Tabs,
  ToggleGroup,
  Tooltip,
  TooltipProvider,
} from "./index.js";

afterEach(cleanup);

// jsdom has no PointerEvent; Base UI builds one to turn Enter / Space into a click. A MouseEvent with
// a pointerType is all it needs. Put back afterwards: the ui project shares one jsdom window (#401).
const hadPointerEvent = "PointerEvent" in window;
beforeAll(() => {
  if (hadPointerEvent) return;
  class PointerEventShim extends MouseEvent {
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? "";
    }
  }
  (window as unknown as { PointerEvent: unknown }).PointerEvent = PointerEventShim;
});
afterAll(() => {
  if (!hadPointerEvent) delete (window as unknown as { PointerEvent?: unknown }).PointerEvent;
});

const key = (el: Element, k: string) => {
  fireEvent.keyDown(el, { key: k });
  fireEvent.keyUp(el, { key: k });
};

describe("Menu", () => {
  const items = (dup = vi.fn(), del = vi.fn()) => [
    { label: "Duplicate", onSelect: dup, shortcut: "⌘D" },
    { separator: true as const },
    { label: "Disabled thing", onSelect: vi.fn(), disabled: true },
    { label: "Delete", onSelect: del, danger: true },
  ];

  it("opens from its trigger, exposes menu semantics and runs the chosen item", async () => {
    const dup = vi.fn();
    render(<Menu trigger={<button type="button">More</button>} items={items(dup)} aria-label="Screen actions" />);
    const trigger = screen.getByRole("button", { name: "More" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    const menu = await screen.findByRole("menu", { name: "Screen actions" });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const entries = screen.getAllByRole("menuitem");
    expect(entries.map((e) => e.textContent)).toEqual(["Duplicate⌘D", "Disabled thing", "Delete"]);
    expect(entries[1]!.getAttribute("aria-disabled")).toBe("true");
    expect(menu.querySelector('[role="separator"]')).not.toBeNull();
    fireEvent.click(entries[0]!);
    expect(dup).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("is keyboard-driven: ArrowDown opens on the first item, disabled items stay focusable but inert (WAI-ARIA), Enter selects, Escape closes and refocuses", async () => {
    const del = vi.fn();
    render(<Menu trigger={<button type="button">More</button>} items={items(vi.fn(), del)} />);
    const trigger = screen.getByRole("button", { name: "More" });
    trigger.focus();
    key(trigger, "ArrowDown");
    await screen.findByRole("menu");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Duplicate⌘D"));
    key(document.activeElement!, "ArrowDown");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Disabled thing"));
    expect(document.activeElement?.getAttribute("aria-disabled")).toBe("true");
    key(document.activeElement!, "ArrowDown");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Delete"));
    key(document.activeElement!, "Enter");
    await waitFor(() => expect(del).toHaveBeenCalled());

    // Reopen and dismiss with Escape: focus goes back to the trigger.
    fireEvent.click(trigger);
    const menu = await screen.findByRole("menu");
    key(menu, "Escape");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  // docs/polish.md "Menus, popovers": a second menu opened while one is open does not animate. The open Menu's modal
  // backdrop takes the press, so the kit hands it to the Menu whose trigger is under it (jsdom has no hit testing:
  // elementsFromPoint is stubbed to answer with the element at the press).
  describe("one press from an open Menu to the next", () => {
    const hadHitTest = "elementsFromPoint" in document;
    let under: Element[] = [];
    beforeAll(() => {
      (document as unknown as { elementsFromPoint: () => Element[] }).elementsFromPoint = () => under;
    });
    afterAll(() => {
      if (!hadHitTest) delete (document as unknown as { elementsFromPoint?: unknown }).elementsFromPoint;
    });
    afterEach(() => {
      under = [];
    });

    /**
     * A press on the open menu's backdrop, at a point where `target` sits underneath. Like a browser's hit test, each
     * event goes to what is there at that moment: the hand-off removes the first backdrop before the pointerup.
     */
    const pressOver = (target: Element | null) => {
      under = target ? [target] : [document.body];
      const top = () => document.querySelector('[role="presentation"][data-base-ui-inert]') ?? document.body;
      const at = { button: 0, clientX: 5, clientY: 5 };
      fireEvent.pointerDown(top(), { ...at, pointerType: "mouse" });
      fireEvent.mouseDown(top(), at);
      fireEvent.pointerUp(top(), { ...at, pointerType: "mouse" });
      fireEvent.mouseUp(top(), at);
    };

    /**
     * A press that reaches `target` itself: the trigger sits above the open menu's backdrop (the element bar's
     * triggers do), so the trigger gets the mousedown and opens its own menu.
     */
    const pressOn = (target: Element) => {
      under = [target];
      const at = { button: 0, clientX: 5, clientY: 5 };
      fireEvent.pointerDown(target, { ...at, pointerType: "mouse" });
      fireEvent.mouseDown(target, at);
      fireEvent.pointerUp(target, { ...at, pointerType: "mouse" });
      fireEvent.mouseUp(target, at);
      fireEvent.click(target, at);
    };

    const two = (disabledB = false) =>
      render(
        <>
          <Menu trigger={<button type="button">Weight</button>} items={[{ label: "Bold", onSelect: vi.fn() }]} aria-label="Weight" />
          <Menu trigger={<button type="button" disabled={disabledB}><span>Fill</span></button>} items={[{ label: "Blue", onSelect: vi.fn() }]} aria-label="Fill" />
        </>,
      );

    it("opens the Menu under the press at once, with no transition on either popup, and hands back the same way", async () => {
      two();
      const weight = screen.getByRole("button", { name: "Weight" });
      const fill = screen.getByRole("button", { name: "Fill" });
      fireEvent.click(weight);
      const first = await screen.findByRole("menu", { name: "Weight" });
      expect(first.hasAttribute("data-kit-instant")).toBe(false);

      // The press lands on the label inside the trigger, not the button itself.
      pressOver(fill.firstElementChild);
      const second = await screen.findByRole("menu", { name: "Fill" });
      expect(second.hasAttribute("data-kit-instant")).toBe(true);
      expect(fill.getAttribute("aria-expanded")).toBe("true");
      expect(weight.getAttribute("aria-expanded")).toBe("false");
      await waitFor(() => expect(screen.queryByRole("menu", { name: "Weight" })).toBeNull());

      pressOver(weight);
      expect((await screen.findByRole("menu", { name: "Weight" })).hasAttribute("data-kit-instant")).toBe(true);
      expect(fill.getAttribute("aria-expanded")).toBe("false");
    });

    it("a press that reaches the other trigger itself opens that Menu once (not open-then-shut), with no transition", async () => {
      two();
      const weight = screen.getByRole("button", { name: "Weight" });
      const fill = screen.getByRole("button", { name: "Fill" });
      fireEvent.click(weight);
      await screen.findByRole("menu", { name: "Weight" });

      pressOn(fill);
      const second = await screen.findByRole("menu", { name: "Fill" });
      expect(second.hasAttribute("data-kit-instant")).toBe(true);
      await waitFor(() => expect(screen.queryByRole("menu", { name: "Weight" })).toBeNull());
      // Still open once the press has ended: the hand-off did not open it for the trigger's own press to toggle shut.
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.getByRole("menu", { name: "Fill" })).toBeTruthy();
      expect(fill.getAttribute("aria-expanded")).toBe("true");
      expect(weight.getAttribute("aria-expanded")).toBe("false");

      // And back the same way, still instant.
      pressOn(weight);
      expect((await screen.findByRole("menu", { name: "Weight" })).hasAttribute("data-kit-instant")).toBe(true);
      await waitFor(() => expect(screen.queryByRole("menu", { name: "Fill" })).toBeNull());
      expect(weight.getAttribute("aria-expanded")).toBe("true");
    });

    it("a press anywhere else just closes it, and the next open animates again", async () => {
      two();
      const weight = screen.getByRole("button", { name: "Weight" });
      fireEvent.click(weight);
      await screen.findByRole("menu", { name: "Weight" });
      pressOver(null);
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      expect(screen.getByRole("button", { name: "Fill" }).getAttribute("aria-expanded")).toBe("false");

      fireEvent.click(weight);
      expect((await screen.findByRole("menu", { name: "Weight" })).hasAttribute("data-kit-instant")).toBe(false);
    });

    it("a disabled trigger under the press is not opened", async () => {
      two(true);
      fireEvent.click(screen.getByRole("button", { name: "Weight" }));
      await screen.findByRole("menu", { name: "Weight" });
      pressOver(screen.getByRole("button", { name: "Fill" }));
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    });
  });
});

describe("ContextMenu", () => {
  it("opens on right-click over its area with the same menu semantics", async () => {
    const copy = vi.fn();
    render(
      <ContextMenu items={[{ label: "Copy styles", onSelect: copy }]} aria-label="Layer actions">
        <span>Layer row</span>
      </ContextMenu>,
    );
    fireEvent.contextMenu(screen.getByText("Layer row"), { clientX: 10, clientY: 10, button: 2 });
    await screen.findByRole("menu", { name: "Layer actions" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy styles" }));
    expect(copy).toHaveBeenCalledTimes(1);
  });
});

describe("Popover", () => {
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Popover trigger={<button type="button">Details</button>} open={open} onOpenChange={setOpen} title="Screen details">
          <input aria-label="Name" />
        </Popover>
        <button type="button">Elsewhere</button>
      </>
    );
  }

  it("toggles from its trigger, is named by its title, moves focus in and back out on Escape", async () => {
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Details" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Screen details" });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Name" })));
    key(document.activeElement!, "Escape");
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("closes on a click outside", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    await screen.findByRole("dialog", { name: "Screen details" });
    const outside = screen.getByRole("button", { name: "Elsewhere" });
    fireEvent.pointerDown(outside);
    fireEvent.mouseDown(outside);
    fireEvent.pointerUp(outside);
    fireEvent.click(outside);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("Tooltip", () => {
  it("shows on keyboard focus and describes its trigger", async () => {
    render(
      <TooltipProvider delay={0}>
        <Tooltip content="Undo the last edit" delay={0}>
          <button type="button">Undo</button>
        </Tooltip>
      </TooltipProvider>,
    );
    const trigger = screen.getByRole("button", { name: "Undo" });
    act(() => trigger.focus());
    fireEvent.focus(trigger);
    const tip = await screen.findByText("Undo the last edit");
    expect(tip.closest(".ip-kit-tooltip")).not.toBeNull();
    key(trigger, "Escape");
    await waitFor(() => expect(screen.queryByText("Undo the last edit")).toBeNull());
  });
});

describe("Select", () => {
  const OPTIONS = [
    { value: "/", label: "Home" },
    { value: "/invoices", label: "Invoices" },
    { value: "/settings", label: "Settings", disabled: true },
    { value: "/billing", label: "Billing" },
  ] as const;
  type Route = (typeof OPTIONS)[number]["value"];

  function Harness({ onChange }: { onChange: (v: Route) => void }) {
    const [v, setV] = useState<Route>("/");
    return (
      <Select<Route>
        aria-label="Page"
        value={v}
        options={OPTIONS}
        onValueChange={(next) => {
          setV(next);
          onChange(next);
        }}
      />
    );
  }

  it("is a named combobox showing the current label; choosing an option updates it", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const trigger = screen.getByRole("combobox", { name: "Page" });
    expect(trigger.textContent).toContain("Home");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    const list = await screen.findByRole("listbox");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const opts = screen.getAllByRole("option");
    expect(opts.map((o) => o.textContent?.replace("✓", ""))).toEqual(["Home", "Invoices", "Settings", "Billing"]);
    expect(opts[0]!.getAttribute("aria-selected")).toBe("true");
    expect(opts[2]!.getAttribute("aria-disabled")).toBe("true");
    fireEvent.pointerDown(opts[1]!, { pointerType: "mouse" });
    fireEvent.click(opts[1]!);
    expect(onChange).toHaveBeenCalledWith("/invoices");
    await waitFor(() => expect(list.isConnected).toBe(false));
    expect(screen.getByRole("combobox", { name: "Page" }).textContent).toContain("Invoices");
  });

  it("works from the keyboard: ArrowDown opens, arrows move past disabled options, Enter picks, Escape cancels", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const trigger = screen.getByRole("combobox", { name: "Page" });
    trigger.focus();
    key(trigger, "ArrowDown");
    await screen.findByRole("listbox");
    await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("option"));
    // Move to Invoices, then through the disabled (focusable, aria-disabled) Settings to Billing.
    const moveTo = async (label: string) => {
      key(document.activeElement!, "ArrowDown");
      await waitFor(() => expect(document.activeElement?.textContent?.replace("✓", "")).toBe(label));
    };
    if (document.activeElement?.textContent?.replace("✓", "") === "Home") await moveTo("Invoices");
    await moveTo("Settings");
    expect(document.activeElement?.getAttribute("aria-disabled")).toBe("true");
    await moveTo("Billing");
    key(document.activeElement!, "Enter");
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("/billing"));
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());

    // Escape closes without changing the value.
    onChange.mockClear();
    fireEvent.click(trigger);
    const list = await screen.findByRole("listbox");
    key(list, "Escape");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger.textContent).toContain("Billing");
  });
});

describe("Dialog", () => {
  function Harness({ onClose = () => {} }: { onClose?: () => void }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
        <Dialog
          open={open}
          onOpenChange={(o) => {
            setOpen(o);
            if (!o) onClose();
          }}
          title="Rename screen"
          description="Names show on the canvas and in flows."
          data-testid="kit-dialog"
        >
          <input aria-label="Screen name" />
          <button type="button" onClick={() => setOpen(false)}>
            Done
          </button>
        </Dialog>
      </>
    );
  }

  it("is a modal dialog named and described by its title and text, with focus inside", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    const dialog = await screen.findByRole("dialog", { name: "Rename screen" });
    // Modal: everything outside the popup is made inert, so it can't be reached by Tab or a screen reader.
    expect(screen.getByRole("button", { name: "Open", hidden: true }).closest("[data-base-ui-inert], [inert], [aria-hidden='true']")).not.toBeNull();
    expect(dialog.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(dialog.getAttribute("aria-describedby")!)?.textContent).toBe("Names show on the canvas and in flows.");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  });

  it("closes on Escape and returns focus to the opener", async () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const opener = screen.getByRole("button", { name: "Open" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Rename screen" });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    key(document.activeElement!, "Escape");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onClose).toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});

describe("Tabs", () => {
  it("is a named tablist; arrows move between tabs and the active one shows its panel", async () => {
    function Harness() {
      const [v, setV] = useState<"layers" | "pages" | "tokens">("layers");
      return (
        <Tabs
          aria-label="Left panel"
          value={v}
          onValueChange={setV}
          tabs={[
            { value: "layers", label: "Layers", content: <p>Layer tree</p> },
            { value: "pages", label: "Pages", content: <p>Page list</p> },
            { value: "tokens", label: "Tokens", content: <p>Token list</p> },
          ]}
        />
      );
    }
    render(<Harness />);
    screen.getByRole("tablist", { name: "Left panel" });
    const [layers, pages] = screen.getAllByRole("tab");
    expect(layers!.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").textContent).toBe("Layer tree");
    act(() => layers!.focus());
    key(layers!, "ArrowRight");
    await waitFor(() => expect(document.activeElement).toBe(pages));
    // Activates on focus (Base UI's default for a controlled tablist) or on Enter.
    key(pages!, "Enter");
    fireEvent.click(pages!);
    await waitFor(() => expect(pages!.getAttribute("aria-selected")).toBe("true"));
    expect(screen.getByRole("tabpanel").textContent).toBe("Page list");
    key(pages!, "End");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Tokens"));
  });
});

describe("ToggleGroup", () => {
  it("is a named group of pressed-state buttons; arrows move focus, Space presses, and it never goes empty", async () => {
    const onChange = vi.fn();
    function Harness() {
      const [v, setV] = useState<"design" | "code">("design");
      return (
        <ToggleGroup
          aria-label="Mode"
          value={v}
          onValueChange={(n) => {
            setV(n);
            onChange(n);
          }}
          options={[
            { value: "design", label: "Design" },
            { value: "code", label: "Code" },
          ]}
        />
      );
    }
    render(<Harness />);
    screen.getByRole("group", { name: "Mode" });
    const design = screen.getByRole("button", { name: "Design" });
    const code = screen.getByRole("button", { name: "Code" });
    expect(design.getAttribute("aria-pressed")).toBe("true");
    expect(code.getAttribute("aria-pressed")).toBe("false");
    act(() => design.focus());
    key(design, "ArrowRight");
    await waitFor(() => expect(document.activeElement).toBe(code));
    fireEvent.click(code);
    expect(onChange).toHaveBeenLastCalledWith("code");
    expect(code.getAttribute("aria-pressed")).toBe("true");
    // Pressing the pressed option again keeps it.
    onChange.mockClear();
    fireEvent.click(code);
    expect(onChange).not.toHaveBeenCalled();
    expect(code.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("Switch", () => {
  it("is a named role=switch; a click and Space toggle it and aria-checked follows", () => {
    const onChange = vi.fn();
    function Harness() {
      const [on, setOn] = useState(true);
      return (
        <Switch
          label="Ask before big changes"
          checked={on}
          onCheckedChange={(next) => {
            setOn(next);
            onChange(next);
          }}
        />
      );
    }
    render(<Harness />);
    const sw = screen.getByRole("switch", { name: "Ask before big changes" });
    expect(sw.className).toBe("ip-kit-switch");
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(sw.hasAttribute("data-checked")).toBe(true);
    expect(sw.getAttribute("tabindex")).toBe("0");
    fireEvent.click(sw);
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(sw.querySelector(".ip-kit-switch-thumb")?.hasAttribute("data-unchecked")).toBe(true);
    act(() => sw.focus());
    key(sw, " ");
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });

  it("the label is part of the hit target: clicking it toggles once", () => {
    const onChange = vi.fn();
    render(<Switch label="Dark" onCheckedChange={onChange} />);
    fireEvent.click(screen.getByText("Dark"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole("switch", { name: "Dark" }).getAttribute("aria-checked")).toBe("true");
  });

  it("without a label it takes an aria-label and the className", () => {
    render(<Switch aria-label="Snap to grid" defaultChecked className="x" />);
    const sw = screen.getByRole("switch", { name: "Snap to grid" });
    expect(sw.className).toBe("ip-kit-switch x");
    expect(sw.closest("label")).toBeNull();
  });

  it("disabled never toggles, by click, label or Space, and marks the row disabled", () => {
    const onChange = vi.fn();
    render(<Switch label="Dark" disabled onCheckedChange={onChange} />);
    const sw = screen.getByRole("switch", { name: "Dark" });
    expect(sw.getAttribute("aria-disabled")).toBe("true");
    expect(sw.hasAttribute("data-disabled")).toBe(true);
    expect(sw.closest(".ip-kit-toggle-row")?.hasAttribute("data-disabled")).toBe(true);
    fireEvent.click(sw);
    fireEvent.click(screen.getByText("Dark"));
    key(sw, " ");
    expect(onChange).not.toHaveBeenCalled();
    expect(sw.getAttribute("aria-checked")).toBe("false");
  });
});

describe("Checkbox", () => {
  it("is a named role=checkbox; a click and Space toggle it, and the mark shows only when checked", () => {
    const onChange = vi.fn();
    render(<Checkbox label="Light" onCheckedChange={onChange} />);
    const box = screen.getByRole("checkbox", { name: "Light" });
    expect(box.className).toBe("ip-kit-check");
    expect(box.getAttribute("aria-checked")).toBe("false");
    expect(box.querySelector(".ip-kit-check-mark")).toBeNull();
    fireEvent.click(box);
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(box.getAttribute("aria-checked")).toBe("true");
    expect(box.querySelector(".ip-kit-check-mark svg")?.getAttribute("aria-hidden")).toBe("true");
    act(() => box.focus());
    key(box, " ");
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(box.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByText("Light"));
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(box.getAttribute("aria-checked")).toBe("true");
  });

  it("indeterminate reads as mixed, shows the dash, and a click reports checked", () => {
    const onChange = vi.fn();
    render(<Checkbox aria-label="All screens" indeterminate onCheckedChange={onChange} />);
    const box = screen.getByRole("checkbox", { name: "All screens" });
    expect(box.getAttribute("aria-checked")).toBe("mixed");
    expect(box.hasAttribute("data-indeterminate")).toBe(true);
    expect(box.querySelector(".ip-kit-check-mark path")?.getAttribute("d")).toBe("M4.5 8h7");
    fireEvent.click(box);
    expect(onChange).toHaveBeenLastCalledWith(true);
  });

  it("disabled never toggles", () => {
    const onChange = vi.fn();
    render(<Checkbox label="Light" disabled defaultChecked onCheckedChange={onChange} />);
    const box = screen.getByRole("checkbox", { name: "Light" });
    expect(box.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(box);
    fireEvent.click(screen.getByText("Light"));
    key(box, " ");
    expect(onChange).not.toHaveBeenCalled();
    expect(box.getAttribute("aria-checked")).toBe("true");
  });
});

describe("ScrollArea", () => {
  it("renders its content in a named, scrollable region", () => {
    render(
      <ScrollArea aria-label="Layers" style={{ height: 100 }}>
        <p>Row</p>
      </ScrollArea>,
    );
    const region = screen.getByRole("region", { name: "Layers" });
    expect(region.textContent).toBe("Row");
    expect(region.closest(".ip-kit-scroll")).not.toBeNull();
  });
});

describe("Badge (#132)", () => {
  it("is a word on its variant's fill, with the live dot when asked", () => {
    render(
      <>
        <Badge variant="ok" dot>
          Merged
        </Badge>
        <Badge variant="note">{3} comments</Badge>
        <Badge>Draft</Badge>
      </>,
    );
    const merged = screen.getByText("Merged");
    expect(merged.className).toBe("ip-kit-badge ip-kit-badge--ok");
    expect(merged.querySelector(".ip-kit-dot")?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByText("3 comments").className).toBe("ip-kit-badge ip-kit-badge--note");
    expect(screen.getByText("Draft").className).toBe("ip-kit-badge ip-kit-badge--neutral");
  });

  it("throws without text: status is never a colour alone", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => render(<Badge variant="danger">{""}</Badge>)).toThrow(/needs a word/);
      expect(() =>
        render(
          <Badge variant="ok" dot>
            {"  "}
          </Badge>,
        ),
      ).toThrow(/needs a word/);
      expect(() =>
        render(
          <Badge variant="warn">
            <svg aria-hidden="true" />
          </Badge>,
        ),
      ).toThrow(/needs a word/);
    } finally {
      quiet.mockRestore();
    }
  });

  it("finds the word inside elements", () => {
    render(
      <Badge variant="sel">
        <span>In review</span>
      </Badge>,
    );
    expect(screen.getByText("In review").parentElement?.className).toBe("ip-kit-badge ip-kit-badge--sel");
  });
});

describe("Kbd (#132)", () => {
  it("is a <kbd> with the kit class", () => {
    render(<Kbd>⌘K</Kbd>);
    const k = screen.getByText("⌘K");
    expect(k.tagName).toBe("KBD");
    expect(k.className).toBe("ip-kit-kbd");
  });
});

describe("Avatars (#132)", () => {
  const people = [{ name: "Maya Chen" }, { name: "Dev Patel" }, { name: "Bo Hughes", color: 4 as const }];

  it("renders initials on the person colours in order, named for screen readers, and the live count", () => {
    render(<Avatars people={people} live />);
    const group = screen.getByRole("group", { name: "Maya Chen, Dev Patel, Bo Hughes" });
    const avatars = screen.getAllByRole("img");
    expect(avatars.map((a) => a.getAttribute("aria-label"))).toEqual(["Maya Chen", "Dev Patel", "Bo Hughes"]);
    expect(avatars.map((a) => a.textContent)).toEqual(["MC", "DP", "BH"]);
    expect(avatars.map((a) => a.getAttribute("data-person"))).toEqual(["1", "2", "4"]);
    expect(avatars.every((a) => group.contains(a))).toBe(true);
    const here = screen.getByText("3 here now");
    expect(here.className).toBe("ip-kit-live");
    expect(here.querySelector(".ip-kit-dot")).not.toBeNull();
  });

  it("wraps colours after four, folds the rest into +N, and has no live label unless asked", () => {
    const six = ["Ann Lee", "Ben Ito", "Cy Moss", "Di Park", "Ed Ruiz", "Flo Ng"].map((name) => ({ name }));
    render(<Avatars people={six} max={5} />);
    const imgs = screen.getAllByRole("img");
    expect(imgs.slice(0, 5).map((a) => a.getAttribute("data-person"))).toEqual(["1", "2", "3", "4", "1"]);
    expect(imgs[5]!.getAttribute("aria-label")).toBe("1 more");
    expect(imgs[5]!.textContent).toBe("+1");
    expect(screen.queryByText(/here now/)).toBeNull();
  });

  it("takes two letters from a name", () => {
    expect(initialsOf("Maya Chen")).toBe("MC");
    expect(initialsOf("Maya van der Berg")).toBe("MB");
    expect(initialsOf("maya")).toBe("MA");
    expect(initialsOf("  ")).toBe("");
  });
});

describe("Progress (#132)", () => {
  it("is a progressbar with aria-valuenow, named by its caption; the bar scales instead of sizing", () => {
    const { rerender } = render(<Progress value={2} max={3} caption="Writing option 2 of 3 · InvoiceDetail.tsx" />);
    const bar = screen.getByRole("progressbar", { name: "Writing option 2 of 3 · InvoiceDetail.tsx" });
    expect(bar.getAttribute("aria-valuenow")).toBe("2");
    expect(bar.getAttribute("aria-valuemax")).toBe("3");
    const fill = bar.querySelector<HTMLElement>(".ip-kit-progress-bar")!;
    expect(fill.style.width).toBe("100%");
    expect(Number(fill.style.getPropertyValue("--ip-kit-progress"))).toBeCloseTo(2 / 3);
    rerender(<Progress value={3} max={3} caption="Writing option 3 of 3 · InvoiceDetail.tsx" />);
    expect(bar.getAttribute("aria-valuenow")).toBe("3");
    expect(fill.style.getPropertyValue("--ip-kit-progress")).toBe("1");
    expect(bar.hasAttribute("data-complete")).toBe(true);
  });

  it("is indeterminate with value null: no aria-valuenow, no scale", () => {
    render(<Progress value={null} aria-label="Starting the dev server" />);
    const bar = screen.getByRole("progressbar", { name: "Starting the dev server" });
    expect(bar.hasAttribute("aria-valuenow")).toBe(false);
    expect(bar.hasAttribute("data-indeterminate")).toBe(true);
    expect(bar.querySelector<HTMLElement>(".ip-kit-progress-bar")!.style.getPropertyValue("--ip-kit-progress")).toBe("");
  });
});
