/**
 * Kit on the inspa design system (#22): Button and Field behave and are labelled, every kit component passes axe,
 * and kit.css / motion.css carry the master doc's component values (Design system › Components) and
 * docs/polish.md's motion: 30 px controls, radii 3/5/8/12, sh-1/2/3, the --sel focus ring, hover 0 ms, menus 80 ms.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Avatars, Badge, Button, Checkbox, Field, Kbd, Menu, Progress, Switch, Tabs, Tooltip, TooltipProvider } from "./index.js";

afterEach(cleanup);

/**
 * axe in jsdom: no layout or computed colours there, so colour-contrast is left to the token tests. Open popups are
 * portalled to <body>, outside any landmark by design, so the page-level `region` rule is off for them.
 */
async function violations(node: Element = document.body) {
  const result = await axe.run(node, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(", ")})`);
}

describe("Button", () => {
  it("is a type=button with the variant and size classes, and runs onClick", () => {
    const onClick = vi.fn();
    render(
      <Button variant="primary" size="lg" onClick={onClick}>
        Hand off
      </Button>,
    );
    const b = screen.getByRole("button", { name: "Hand off" });
    expect(b.getAttribute("type")).toBe("button");
    expect(b.className).toBe("ip-kit-btn ip-kit-btn--primary ip-kit-btn--lg");
    fireEvent.click(b);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("defaults to the secondary 30 px button; icon buttons are square and named by aria-label", () => {
    render(
      <>
        <Button>Share</Button>
        <Button icon aria-label="Add screen">
          <svg aria-hidden="true" viewBox="0 0 16 16" />
        </Button>
      </>,
    );
    expect(screen.getByRole("button", { name: "Share" }).className).toBe("ip-kit-btn ip-kit-btn--secondary");
    expect(screen.getByRole("button", { name: "Add screen" }).className).toBe("ip-kit-btn ip-kit-btn--secondary ip-kit-btn--icon");
  });

  it("disabled never acts; focusableWhenDisabled keeps it in the tab order as aria-disabled", () => {
    const onClick = vi.fn();
    render(
      <>
        <Button disabled onClick={onClick}>
          Discard
        </Button>
        <Button disabled focusableWhenDisabled onClick={onClick}>
          Apply
        </Button>
      </>,
    );
    const discard = screen.getByRole("button", { name: "Discard" });
    expect((discard as HTMLButtonElement).disabled).toBe(true);
    const apply = screen.getByRole("button", { name: "Apply" });
    expect(apply.getAttribute("aria-disabled")).toBe("true");
    act(() => apply.focus());
    expect(document.activeElement).toBe(apply);
    fireEvent.click(discard);
    fireEvent.click(apply);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("passes axe in every variant", async () => {
    const { container } = render(
      <div>
        <Button variant="primary">Hand off</Button>
        <Button>Share</Button>
        <Button variant="ghost">Cancel</Button>
        <Button variant="danger">Discard</Button>
        <Button size="sm">Undo</Button>
        <Button icon aria-label="Add">
          <svg aria-hidden="true" viewBox="0 0 16 16" />
        </Button>
        <Button disabled>Off</Button>
      </div>,
    );
    expect(await violations(container)).toEqual([]);
  });
});

describe("Field", () => {
  it("labels its input, reads the description with it and passes the value through", () => {
    function Harness() {
      const [v, setV] = useState("Invoices");
      return <Field label="Screen name" description="Shown on the canvas" value={v} onChange={(e) => setV(e.target.value)} />;
    }
    render(<Harness />);
    const input = screen.getByRole("textbox", { name: "Screen name" }) as HTMLInputElement;
    expect(input.className).toBe("ip-kit-input");
    expect(input.value).toBe("Invoices");
    const described = input.getAttribute("aria-describedby") ?? "";
    expect(described.split(" ").map((id) => document.getElementById(id)?.textContent)).toContain("Shown on the canvas");
    fireEvent.change(input, { target: { value: "Billing" } });
    expect(input.value).toBe("Billing");
  });

  it("an error marks the input invalid and is read with it", () => {
    render(<Field label="Width" error="Use a number or a token" defaultValue="wide" />);
    const input = screen.getByRole("textbox", { name: "Width" });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.hasAttribute("data-invalid")).toBe(true);
    const err = screen.getByText("Use a number or a token");
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain(err.id);
  });

  it("small fields take the 24 px class; disabled fields are disabled", () => {
    render(<Field label="Gap" size="sm" disabled defaultValue="space-2" />);
    const input = screen.getByRole("textbox", { name: "Gap" }) as HTMLInputElement;
    expect(input.className).toBe("ip-kit-input ip-kit-input--sm");
    expect(input.disabled).toBe(true);
  });

  it("passes axe, with and without an error", async () => {
    const { container } = render(
      <div>
        <Field label="Screen name" description="Shown on the canvas" defaultValue="Invoices" />
        <Field label="Width" error="Use a number or a token" defaultValue="wide" />
      </div>,
    );
    expect(await violations(container)).toEqual([]);
  });
});

describe("axe on the other kit components", () => {
  it("Tabs", async () => {
    const { container } = render(
      <Tabs
        aria-label="Inspector"
        value="design"
        onValueChange={() => {}}
        tabs={[
          { value: "design", label: "Design", content: <p>Design panel</p> },
          { value: "changes", label: "Changes", content: <p>Changes panel</p> },
        ]}
      />,
    );
    expect(await violations(container)).toEqual([]);
  });

  it("an open Menu", async () => {
    render(
      <main>
        <Menu
          trigger={<button type="button">More</button>}
          items={[
            { label: "Make component", onSelect: () => {} },
            { separator: true },
            { label: "Lock from agent", shortcut: "L", onSelect: () => {} },
          ]}
        />
      </main>,
    );
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    await screen.findByRole("menu");
    expect(await violations()).toEqual([]);
  });

  it("Switch and Checkbox, labelled, bare, checked, mixed and disabled", async () => {
    const { container } = render(
      <div>
        <Switch label="Ask before big changes" defaultChecked />
        <Switch aria-label="Dark" />
        <Switch label="Off" disabled />
        <Checkbox label="Light" defaultChecked />
        <Checkbox aria-label="All screens" indeterminate />
        <Checkbox label="Locked" disabled />
      </div>,
    );
    expect(await violations(container)).toEqual([]);
  });

  it("a shown Tooltip", async () => {
    render(
      <main>
        <TooltipProvider delay={0}>
          <Tooltip content="Focus screen" delay={0}>
            <button type="button" aria-label="Focus">
              F
            </button>
          </Tooltip>
        </TooltipProvider>
      </main>,
    );
    const trigger = screen.getByRole("button", { name: "Focus" });
    act(() => trigger.focus());
    fireEvent.focus(trigger);
    await screen.findByText("Focus screen");
    expect(await violations()).toEqual([]);
  });

  it("Badge, Kbd, Avatars and Progress (#132)", async () => {
    const { container } = render(
      <div>
        <Badge variant="ok" dot>
          Merged
        </Badge>
        <Badge variant="sel">In review</Badge>
        <Badge variant="warn">Off-system</Badge>
        <Badge variant="danger">Failed</Badge>
        <Badge variant="note">3 comments</Badge>
        <Badge variant="scratch">Scratch</Badge>
        <Kbd>⌘K</Kbd>
        <Avatars people={[{ name: "Maya Chen" }, { name: "Dev Patel" }, { name: "Bo Hughes" }, { name: "Ann Lee" }, { name: "Ed Ruiz" }]} max={3} live />
        <Progress value={62} caption="Writing option 2 of 3 · InvoiceDetail.tsx" />
        <Progress value={null} aria-label="Starting the dev server" />
      </div>,
    );
    expect(await violations(container)).toEqual([]);
  });
});

// ---- The stylesheet carries the master doc's values. ----

const here = dirname(fileURLToPath(import.meta.url));
const css = (f: string) => readFileSync(join(here, "..", f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
/** The declarations of every rule whose selector list is exactly `selector` (whitespace-normalised). */
function body(file: string, selector: string): string {
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const out: string[] = [];
  for (const m of css(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (flat(m[1]!) === selector) out.push(m[2]!);
  if (!out.length) throw new Error(`no rule ${selector} in ${file}`);
  return out.join(";");
}
const decl = (b: string, prop: string) => b.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`))?.[1]?.trim();
/** The two-tone ring; its outer ring is --ip-accent, which is var(--sel) (tokens.accents.test pins the shape). */
const RING = "var(--ip-focus-ring)";

describe("kit.css follows the design-system components (#22)", () => {
  it("controls are 30 px (24 small, 38 large) at the 3 px radius", () => {
    for (const s of [".ip-kit-btn", ".ip-kit-input", ".ip-kit-select"]) {
      expect(decl(body("kit.css", s), "height"), s).toBe("var(--control)");
      expect(decl(body("kit.css", s), "border-radius"), s).toBe("var(--r-1)");
    }
    expect(decl(body("kit.css", ".ip-kit-btn--sm"), "height")).toBe("var(--control-sm)");
    expect(decl(body("kit.css", ".ip-kit-btn--lg"), "height")).toBe("var(--control-lg)");
    expect(decl(body("kit.css", ".ip-kit-input--sm"), "height")).toBe("var(--control-sm)");
  });

  it("primary is ink, never the selection blue", () => {
    const b = body("kit.css", ".ip-kit-btn--primary");
    expect(decl(b, "background")).toBe("var(--ink)");
    expect(decl(b, "color")).toBe("var(--on-ink)");
  });

  it("radii: tabs 5, menus 8, dialogs 12; shadows: tab chip sh-1, menus sh-2, dialogs sh-3", () => {
    expect(decl(body("kit.css", ".ip-kit-tablist"), "border-radius")).toBe("var(--r-2)");
    expect(decl(body("kit.css", ".ip-kit-tooltip"), "border-radius")).toBe("var(--r-2)");
    expect(decl(body("kit.css", ".ip-kit-popup"), "border-radius")).toBe("var(--r-3)");
    expect(decl(body("kit.css", ".ip-kit-popup"), "box-shadow")).toBe("var(--sh-2)");
    expect(decl(body("kit.css", ".ip-kit-dialog"), "border-radius")).toBe("var(--r-4)");
    expect(decl(body("kit.css", ".ip-kit-dialog"), "box-shadow")).toBe("var(--sh-3)");
    expect(decl(body("kit.css", ".ip-kit-tab[data-active]"), "box-shadow")).toBe("var(--sh-1)");
    expect(decl(body("kit.css", ".ip-kit-menu"), "padding")).toBe("var(--pad-popover)");
    expect(decl(body("kit.css", ".ip-kit-menu-item"), "height")).toBe("var(--row)");
  });

  it("focus rings are the two-tone ring in --sel", () => {
    for (const s of [".ip-kit-btn:focus-visible:focus-visible", ".ip-kit-select:focus-visible:focus-visible", ".ip-kit-tab:focus-visible:focus-visible", ".ip-kit-seg-item:focus-visible:focus-visible"]) {
      expect(decl(body("kit.css", s), "box-shadow"), s).toBe(RING);
    }
    expect(decl(body("kit.css", ".ip-kit-input:focus-visible, .ip-kit-input:focus"), "box-shadow")).toBe(RING);
    expect(decl(body("kit.css", ".ip-kit-menu-item:focus-visible"), "box-shadow")).toBe("var(--ip-focus-ring-inset)");
    expect(decl(css("tokens.css"), "--ip-accent")).toBe("var(--sel)");
  });

  it("switch and checkbox: --fill-on at rest, ink when on (never blue), paper thumb, 16 px controls, 24 px hit target (#131)", () => {
    const both = body("kit.css", ".ip-kit-switch, .ip-kit-check");
    expect(decl(both, "background")).toBe("var(--fill-on)");
    expect(decl(both, "height")).toBe("var(--ip-icon)");
    expect(decl(body("kit.css", ".ip-kit-switch"), "width")).toBe("28px");
    expect(decl(body("kit.css", ".ip-kit-switch"), "border-radius")).toBe("var(--r-pill)");
    expect(decl(body("kit.css", ".ip-kit-check"), "width")).toBe("var(--ip-icon)");
    expect(decl(body("kit.css", ".ip-kit-check"), "border-radius")).toBe("var(--r-1)");
    expect(decl(body("kit.css", ".ip-kit-check"), "color")).toBe("var(--on-ink)");
    expect(decl(body("kit.css", ".ip-kit-switch[data-checked], .ip-kit-check:is([data-checked], [data-indeterminate])"), "background-color")).toBe("var(--ink)");
    const thumb = body("kit.css", ".ip-kit-switch-thumb");
    expect(decl(thumb, "background")).toBe("var(--paper)");
    expect(decl(thumb, "box-shadow")).toBe("var(--sh-1)");
    // 16 px control + 4 px each side = 24 px (docs/polish.md, POL-Feel: hit targets at least 24 px).
    expect(decl(body("kit.css", ".ip-kit-switch::before, .ip-kit-check::before"), "inset")).toBe("-4px");
    const row = body("kit.css", ".ip-kit-toggle-row");
    expect([decl(row, "font-size"), decl(row, "line-height"), decl(row, "min-height")]).toEqual(["var(--ip-fs-md)", "var(--lh-ui)", "var(--control-sm)"]);
    expect(decl(body("kit.css", ".ip-kit-switch[data-disabled], .ip-kit-check[data-disabled]"), "opacity")).toBe("0.6");
    expect(decl(body("kit.css", ".ip-kit-switch:focus-visible:focus-visible, .ip-kit-check:focus-visible:focus-visible"), "box-shadow")).toBe(RING);
    const toggles = [...css("kit.css").matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /ip-kit-(switch|check|toggle)/.test(m[1]!));
    expect(toggles.filter((m) => /var\(--(sel|ip-accent)/.test(m[2]!)).map((m) => m[1]!.trim())).toEqual([]);
  });

  it("hover is 0 ms: no kit control rule transitions anything", () => {
    const kitRules = [...css("kit.css").matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.includes(".ip-kit-"));
    expect(kitRules.length).toBeGreaterThan(30);
    expect(kitRules.filter((m) => /transition/.test(m[2]!)).map((m) => m[1]!.trim())).toEqual([]);
  });

  it("menus scale in from the trigger corner in 80 ms ease-out, out in 60 ms, and not at all inside a group", () => {
    const popup = body("motion.css", ".ip-kit-popup");
    expect(decl(popup, "transition")).toBe("opacity var(--dur-1) var(--ease-out), transform var(--dur-1) var(--ease-out)");
    expect(decl(body("motion.css", ".ip-kit-popup:is([data-starting-style], [data-ending-style])"), "transform")).toBe("scale(0.97)");
    expect(decl(body("motion.css", ".ip-kit-popup[data-ending-style]"), "transition-duration")).toBe("calc(var(--dur-1) * 0.75)");
    expect(decl(body("kit.css", ".ip-kit-popup"), "transform-origin")).toBe("var(--transform-origin)");
    expect(decl(body("motion.css", ":is(.ip-kit-popup, .ip-kit-tooltip)[data-instant]"), "transition")).toBe("none");
    // a press from an open kit Menu straight onto another Menu's trigger (kit/Menu.tsx) opens it without animation
    expect(decl(body("motion.css", ".ip-kit-popup[data-kit-instant]"), "transition")).toBe("none");
  });
});

describe("kit.css: badges, keys, people and progress (#132, Chips, badges, people; Toasts and progress)", () => {
  it("badges are a soft fill with the signal's text colour, 3 px radius as the doc draws them", () => {
    // #219: ok, warn and note words take their --*-text (contrast on the soft fill); their dots keep the signal.
    const pairs: Record<string, [string, string]> = {
      ok: ["var(--ok-text)", "var(--ok-soft)"],
      sel: ["var(--sel-text)", "var(--sel-soft)"],
      warn: ["var(--warn-text)", "var(--warn-soft)"],
      danger: ["var(--danger)", "var(--danger-soft)"],
      note: ["var(--note-text)", "var(--note-soft)"],
    };
    for (const v of ["ok", "warn", "note"]) expect(decl(body("kit.css", `.ip-kit-badge--${v} > .ip-kit-dot`), "background"), v).toBe(`var(--${v})`);
    for (const [v, [color, bg]] of Object.entries(pairs)) {
      const b = body("kit.css", `.ip-kit-badge--${v}`);
      expect(decl(b, "color"), v).toBe(color);
      expect(decl(b, "background"), v).toBe(bg);
    }
    const base = body("kit.css", ".ip-kit-badge");
    expect(decl(base, "border-radius")).toBe("var(--r-1)");
    expect(decl(base, "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(body("kit.css", ".ip-kit-badge--scratch"), "background")).toMatch(/^repeating-linear-gradient\(135deg, var\(--fill\)/);
  });

  it("pills only for avatars, the live dot, the scroll thumb and the switch track (#131)", () => {
    const pills = [...css("kit.css").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => m[1]!.includes(".ip-kit-") && /border-radius\s*:\s*var\(--r-pill\)/.test(m[2]!))
      .map((m) => m[1]!.trim());
    expect(pills.sort()).toEqual([".ip-kit-av", ".ip-kit-dot", ".ip-kit-scroll-thumb", ".ip-kit-switch"]);
  });

  it("Kbd is Mono on the fill at 3 px; avatars use the person colours in order; the live label is --live-text", () => {
    const k = body("kit.css", ".ip-kit-kbd");
    expect(decl(k, "font-family")).toBe("var(--mono)");
    expect(decl(k, "background")).toBe("var(--fill)");
    expect(decl(k, "border-radius")).toBe("var(--r-1)");
    expect(decl(body("kit.css", ".ip-kit-av"), "--ip-kit-person")).toBe("var(--person-1)");
    expect(decl(body("kit.css", ".ip-kit-av"), "--ip-kit-on-person")).toBe("var(--on-person-1)");
    expect(decl(body("kit.css", ".ip-kit-av"), "color")).toBe("var(--ip-kit-on-person)");
    for (const n of [2, 3, 4]) {
      const av = body("kit.css", `.ip-kit-av[data-person="${n}"]`);
      expect(decl(av, "--ip-kit-person")).toBe(`var(--person-${n})`);
      expect(decl(av, "--ip-kit-on-person")).toBe(`var(--on-person-${n})`);
    }
    // #219: the word is --live-text, the dot stays --live.
    expect(decl(body("kit.css", ".ip-kit-live"), "color")).toBe("var(--live-text)");
    expect(decl(body("kit.css", ".ip-kit-live > .ip-kit-dot"), "background")).toBe("var(--live)");
  });

  it("progress is ink on the pressed fill, grown by transform; indeterminate sweeps by transform only", () => {
    expect(decl(body("kit.css", ".ip-kit-progress-track"), "background")).toBe("var(--fill-on)");
    const bar = body("kit.css", ".ip-kit-progress-bar");
    expect(decl(bar, "background")).toBe("var(--ink)");
    expect(decl(bar, "transform")).toBe("scaleX(var(--ip-kit-progress, 0))");
    expect(decl(bar, "width")).toBeUndefined();
    expect(decl(body("motion.css", ".ip-kit-progress-bar"), "transition")).toBe("transform var(--dur-3) var(--ease-out)");
    const sweep = body("motion.css", ".ip-kit-progress[data-indeterminate] .ip-kit-progress-bar");
    expect(decl(sweep, "animation")).toMatch(/^ip-kit-progress-sweep .* infinite$/);
    const frames = css("motion.css").match(/@keyframes ip-kit-progress-sweep\s*\{([\s\S]*?\})\s*\}/)?.[1] ?? "";
    expect([...frames.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1])).toEqual(["transform", "transform"]);
    // Reduced motion: the rule outside motion.css's no-preference block keeps it still.
    expect(decl(body("kit.css", ".ip-kit-progress[data-indeterminate] .ip-kit-progress-bar"), "transform")).toBe("none");
  });

  it("--live and --note have dark values (the master doc's DS-Dark)", () => {
    const dark = css("tokens.css").match(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(decl(dark, "--live")).toBe("#34d399");
    expect(decl(dark, "--note")).toBe("#fb923c");
    expect(decl(dark, "--note-soft")).toBe("rgba(251, 146, 60, 0.14)");
  });
});
