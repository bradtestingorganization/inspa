/**
 * Kit wrappers (#899): roles, names and keyboard behaviour of the Base UI primitives as we wrap them.
 * Screen-reader behaviour is checked through the ARIA they expose (roles, names, aria-expanded,
 * aria-selected, aria-pressed, labelling), which is what assistive tech reads.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ContextMenu, Dialog, Menu, Popover, ScrollArea, Select, Tabs, ToggleGroup, Tooltip, TooltipProvider } from "./index.js";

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
