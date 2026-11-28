/**
 * Kit Tooltip `shortcut` and IconButton (#294): the tooltip shows its label then the key as a kit Kbd, on hover and on
 * keyboard focus; the trigger carries `aria-keyshortcuts`; IconButton is named by its label, is at least 24 px square
 * in every size, and passes axe in light and dark (master doc, Design system › Components › Menus and tooltips).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it } from "vitest";
import { rootTokens } from "../test/css.js";
import { IconButton, Tooltip, TooltipProvider } from "./index.js";

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.theme;
});

/** axe in jsdom (no layout, so colour-contrast is the token tests' job); portalled popups sit outside landmarks. */
async function violations(node: Element = document.body) {
  const result = await axe.run(node, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(", ")})`);
}

const Plus = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <path d="M8 3v10M3 8h10" />
  </svg>
);

function focus(el: HTMLElement) {
  act(() => el.focus());
  fireEvent.focus(el);
}

function hover(el: HTMLElement) {
  fireEvent.pointerEnter(el, { pointerType: "mouse" });
  fireEvent.mouseEnter(el);
  fireEvent.mouseMove(el);
}

/** The open tooltip's chip: the label text, then one kbd holding the key. */
async function shownTip(label: string) {
  const chip = (await screen.findByText(label, { selector: ".ip-kit-tooltip" })) as HTMLElement;
  return { chip, text: chip.firstChild?.textContent, kbd: chip.querySelector("kbd.ip-kit-kbd") };
}

describe("Tooltip shortcut", () => {
  function Harness() {
    return (
      <TooltipProvider delay={0}>
        <Tooltip content="Focus screen" shortcut="F" delay={0}>
          <button type="button">Focus</button>
        </Tooltip>
      </TooltipProvider>
    );
  }

  it("shows the label and then the key as a kit Kbd on keyboard focus", async () => {
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Focus" });
    focus(trigger);
    const tip = await shownTip("Focus screen");
    expect(tip.text).toBe("Focus screen");
    expect(tip.kbd?.textContent).toBe("F");
    expect(tip.chip.lastElementChild).toBe(tip.kbd);
  });

  it("shows the same on hover", async () => {
    render(<Harness />);
    hover(screen.getByRole("button", { name: "Focus" }));
    const tip = await shownTip("Focus screen");
    expect(tip.kbd?.textContent).toBe("F");
  });

  it("puts aria-keyshortcuts on the trigger, spelled for assistive tech", () => {
    render(
      <TooltipProvider delay={0}>
        <Tooltip content="Comment" shortcut="C">
          <button type="button">C</button>
        </Tooltip>
        <Tooltip content="Ask the agent" shortcut="⌘K">
          <button type="button">Ask</button>
        </Tooltip>
        <Tooltip content="Ask for 3 options" shortcut="⇧↵">
          <button type="button">Options</button>
        </Tooltip>
        <Tooltip content="Zoom in" shortcut="+">
          <button type="button">In</button>
        </Tooltip>
        <Tooltip content="Zoom out" shortcut="−">
          <button type="button">Out</button>
        </Tooltip>
        <Tooltip content="Bigger text" shortcut="⌘+">
          <button type="button">Bigger</button>
        </Tooltip>
        <Tooltip content="Zoom to fit" shortcut="⇧1">
          <button type="button">Fit</button>
        </Tooltip>
        <Tooltip content="Command palette" shortcut="Control+Shift+P">
          <button type="button">Palette</button>
        </Tooltip>
        <Tooltip content="Undo the last edit">
          <button type="button">Undo</button>
        </Tooltip>
      </TooltipProvider>,
    );
    const ks = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-keyshortcuts");
    expect(ks("C")).toBe("C");
    expect(ks("Ask")).toBe("Meta+K");
    expect(ks("Options")).toBe("Shift+Enter");
    expect(ks("In")).toBe("Plus");
    expect(ks("Out")).toBe("-");
    expect(ks("Bigger")).toBe("Meta+Plus");
    expect(ks("Fit")).toBe("Shift+1");
    expect(ks("Palette")).toBe("Control+Shift+P");
    expect(ks("Undo")).toBeNull();
  });

  it("without a shortcut, shows only the label", async () => {
    render(
      <TooltipProvider delay={0}>
        <Tooltip content="Undo the last edit" delay={0}>
          <button type="button">Undo</button>
        </Tooltip>
      </TooltipProvider>,
    );
    focus(screen.getByRole("button", { name: "Undo" }));
    const tip = await shownTip("Undo the last edit");
    expect(tip.kbd).toBeNull();
  });
});

describe("IconButton", () => {
  function Toolbar() {
    return (
      <main>
        <TooltipProvider delay={0}>
          <IconButton label="Add" shortcut="A" icon={<Plus />} delay={0} />
          <IconButton label="Zoom in" icon={<Plus />} size="sm" />
          <IconButton label="Hand off" shortcut="⌘↵" icon={<Plus />} variant="primary" size="lg" />
        </TooltipProvider>
      </main>
    );
  }

  it("is the kit icon Button, named by its label, with aria-keyshortcuts", () => {
    render(<Toolbar />);
    const add = screen.getByRole("button", { name: "Add" });
    expect(add.getAttribute("type")).toBe("button");
    expect(add.className).toBe("ip-kit-btn ip-kit-btn--secondary ip-kit-btn--icon");
    expect(add.getAttribute("aria-keyshortcuts")).toBe("A");
    expect(add.querySelector("svg")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Zoom in" }).className).toBe("ip-kit-btn ip-kit-btn--secondary ip-kit-btn--sm ip-kit-btn--icon");
    expect(screen.getByRole("button", { name: "Zoom in" }).hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(screen.getByRole("button", { name: "Hand off" }).getAttribute("aria-keyshortcuts")).toBe("Meta+Enter");
  });

  it("shows its label and key in the tooltip on focus and on hover", async () => {
    render(<Toolbar />);
    const add = screen.getByRole("button", { name: "Add" });
    focus(add);
    let tip = await shownTip("Add");
    expect(tip.kbd?.textContent).toBe("A");
    act(() => add.blur());
    fireEvent.blur(add);
    fireEvent.keyDown(add, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("Add", { selector: ".ip-kit-tooltip" })).toBeNull());
    hover(add);
    tip = await shownTip("Add");
    expect(tip.kbd?.textContent).toBe("A");
  });

  it("runs onClick and can be disabled", () => {
    let clicks = 0;
    render(
      <>
        <IconButton label="Add" icon={<Plus />} onClick={() => clicks++} />
        <IconButton label="Remove" icon={<Plus />} disabled />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(clicks).toBe(1);
    expect((screen.getByRole("button", { name: "Remove" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("requires a label in its type, and the label is always the name", () => {
    // @ts-expect-error: label is required.
    const el = <IconButton icon={<Plus />} />;
    expect(el).toBeTruthy();
    // JSX lets any aria-* through the type, so a stray aria-label is overridden by the label at run time.
    const stray = { "aria-label": "Plus" } as Record<string, string>;
    render(<IconButton label="Add" icon={<Plus />} {...stray} />);
    expect(screen.getByRole("button").getAttribute("aria-label")).toBe("Add");
  });

  it("is at least 24 px square in every size (--control, --control-sm, --control-lg)", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "..", "kit.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (selector: string) => {
      const flat = (s: string) => s.replace(/\s+/g, " ").trim();
      const m = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((r) => flat(r[1]!) === selector);
      if (!m) throw new Error(`no rule ${selector} in kit.css`);
      return (prop: string) => m[2]!.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`))?.[1]?.trim();
    };
    const tokens = rootTokens("light");
    const px = (v: string | undefined) => parseFloat(tokens.get(v!.replace(/^var\((--[\w-]+)\)$/, "$1"))!);
    const sizes = [
      [rule(".ip-kit-btn")("height"), rule(".ip-kit-btn--icon")("width")],
      [rule(".ip-kit-btn--sm")("height"), rule(".ip-kit-btn--icon.ip-kit-btn--sm")("width")],
      [rule(".ip-kit-btn--lg")("height"), rule(".ip-kit-btn--icon.ip-kit-btn--lg")("width")],
    ].map(([h, w]) => [px(h), px(w)]);
    expect(sizes).toEqual([
      [30, 30],
      [24, 24],
      [38, 38],
    ]);
    for (const [h, w] of sizes) expect(Math.min(h!, w!)).toBeGreaterThanOrEqual(24);
  });

  for (const theme of ["light", "dark"] as const) {
    it(`passes axe with its tooltip shown, in ${theme}`, async () => {
      document.documentElement.dataset.theme = theme;
      render(<Toolbar />);
      expect(await violations()).toEqual([]);
      focus(screen.getByRole("button", { name: "Add" }));
      await shownTip("Add");
      expect(await violations()).toEqual([]);
    });
  }
});
