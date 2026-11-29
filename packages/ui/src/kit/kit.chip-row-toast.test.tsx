/**
 * Kit Chip, Row and Toast (#221) on the inspa design system: every variant and state renders and behaves, axe passes
 * on all three in light and dark, and kit.css carries the master doc's values (Design system › Components › Tabs and
 * rows; Chips, badges, people; Toasts and progress; Polish › Motion spec › Toasts).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rootTokens } from "../test/css.js";
import { Chip, followOmnibarLine, OMNIBAR_LINE_VAR, Row, Toast, ToastRegion, TOAST_DURATION } from "./index.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.theme;
});

/** axe in jsdom (no layout, so colour-contrast is the token tests' job). */
async function violations(node: Element = document.body) {
  const result = await axe.run(node, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(", ")})`);
}

function Specimen() {
  return (
    <main>
      <Chip>{"<StatusPill> StatusPill.tsx:7"}</Chip>
      <Chip variant="token">color.danger-soft</Chip>
      <div role="tree" aria-label="Layers">
        <Row role="treeitem" aria-selected={false} aria-current="page" icon="screen" label="Invoices" value="/invoices" current />
        <Row role="treeitem" aria-selected={false} icon="component" label="InvoiceTable" level={1} />
        <Row role="treeitem" aria-selected icon="component" label="StatusPill" value="3 uses" level={2} selected />
        <Row role="treeitem" aria-selected={false} icon="element" label="Pagination" level={2} />
      </div>
      <div className="ip-kit-menu" role="menu" aria-label="Element">
        <Row role="menuitem" label="Ask the agent" value="⌘K" />
        <Row role="menuitem" label="Make component" current />
      </div>
      <ToastRegion>
        <Toast action={{ label: "Undo", onAction: () => {} }}>Option B applied</Toast>
        <Toast tone="paper" live action={{ label: "Follow", onAction: () => {} }}>
          Maya joined the session
        </Toast>
      </ToastRegion>
    </main>
  );
}

describe("Chip (#221)", () => {
  it("is the component chip by default and the token chip on request, with the name as written", () => {
    render(
      <>
        <Chip>{"<StatusPill> StatusPill.tsx:7"}</Chip>
        <Chip variant="token" title="Token">
          color.danger-soft
        </Chip>
      </>,
    );
    expect(screen.getByText("<StatusPill> StatusPill.tsx:7").className).toBe("ip-kit-chip ip-kit-chip--component");
    const token = screen.getByText("color.danger-soft");
    expect(token.className).toBe("ip-kit-chip ip-kit-chip--token");
    expect(token.getAttribute("title")).toBe("Token");
  });
});

describe("Row (#221)", () => {
  it("renders icon, label and the dim trailing value; on, sel and the two nesting levels are classes", () => {
    render(
      <>
        <Row icon="screen" label="Invoices" value="/invoices" current />
        <Row icon="component" label="InvoiceTable" level={1} />
        <Row icon="component" label="StatusPill" value="3 uses" level={2} selected />
        <Row label="Plain" />
      </>,
    );
    const row = (name: string) => screen.getByText(name).parentElement!;
    expect(row("Invoices").className).toBe("ip-kit-row ip-kit-row--on");
    expect(row("InvoiceTable").className).toBe("ip-kit-row ip-kit-row--in");
    expect(row("StatusPill").className).toBe("ip-kit-row ip-kit-row--sel ip-kit-row--in2");
    expect(row("Plain").className).toBe("ip-kit-row");
    expect(screen.getByText("/invoices").className).toBe("ip-kit-row-value");
    expect(row("Plain").querySelector(".ip-kit-row-value, .ip-kit-row-icon")).toBeNull();
  });

  it("the icon names its kind: a square for a screen or element, the purple diamond for a component", () => {
    render(
      <>
        <Row icon="screen" label="Invoices" />
        <Row icon="element" label="Pagination" />
        <Row icon="component" label="StatusPill" />
      </>,
    );
    expect(screen.getByRole("img", { name: "Screen" }).className).toBe("ip-kit-row-icon ip-kit-row-icon--square");
    expect(screen.getByRole("img", { name: "Element" }).className).toBe("ip-kit-row-icon ip-kit-row-icon--square");
    expect(screen.getByRole("img", { name: "Component" }).className).toBe("ip-kit-row-icon ip-kit-row-icon--component");
  });

  it("passes role, aria and handlers through", () => {
    const onClick = vi.fn();
    render(<Row role="option" aria-selected label="Desktop" onClick={onClick} tabIndex={0} />);
    const opt = screen.getByRole("option", { name: "Desktop", selected: true });
    fireEvent.click(opt);
    expect(onClick).toHaveBeenCalledOnce();
  });
});

describe("Toast (#221)", () => {
  it("is a status with the message, ink by default; paper with the live dot; the action is a small kit button", () => {
    const onAction = vi.fn();
    render(
      <>
        <Toast action={{ label: "Undo", onAction }}>Option B applied</Toast>
        <Toast tone="paper" live>
          Maya joined the session
        </Toast>
      </>,
    );
    const [ink, paper] = screen.getAllByRole("status");
    expect(ink!.className).toBe("ip-kit-toast ip-kit-toast--ink");
    expect(ink!.textContent).toBe("Option B appliedUndo");
    expect(paper!.className).toBe("ip-kit-toast ip-kit-toast--paper");
    expect(paper!.querySelector(".ip-kit-dot.ip-kit-toast-live")?.getAttribute("aria-hidden")).toBe("true");
    const undo = screen.getByRole("button", { name: "Undo" });
    expect(undo.className).toBe("ip-kit-btn ip-kit-btn--secondary ip-kit-btn--sm");
    fireEvent.click(undo);
    expect(onAction).toHaveBeenCalledOnce();
  });

  it("copy is past tense with no full stop: a message ending in one throws, as does an empty one", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Toast>Option B applied.</Toast>)).toThrow(/no full stop/);
    expect(() => render(<Toast>{" "}</Toast>)).toThrow(/needs a message/);
    expect(() => render(<Toast>Saving…</Toast>)).not.toThrow();
  });

  it("the full stop check is development only: in a build, copy built from a name ending in '.' still renders", () => {
    vi.stubEnv("DEV", false);
    render(<Toast>Updated to v2.</Toast>);
    expect(screen.getByRole("status").textContent).toBe("Updated to v2.");
  });

  it("dismisses when its timer runs out, and after its action", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(<Toast onDismiss={onDismiss}>Option B applied</Toast>);
    act(() => void vi.advanceTimersByTime(TOAST_DURATION - 1));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledOnce();
    cleanup();

    const afterAction = vi.fn();
    render(
      <Toast onDismiss={afterAction} action={{ label: "Undo", onAction: () => {} }}>
        Option B applied
      </Toast>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(afterAction).toHaveBeenCalledOnce();
    act(() => void vi.advanceTimersByTime(TOAST_DURATION * 2));
    expect(afterAction).toHaveBeenCalledOnce();
  });

  it("pauses its timer while hovered or focused, and runs on from where it stopped", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      <Toast duration={4000} onDismiss={onDismiss} action={{ label: "Undo", onAction: () => {} }}>
        Option B applied
      </Toast>,
    );
    const toast = screen.getByRole("status");
    act(() => void vi.advanceTimersByTime(3000));
    fireEvent.pointerEnter(toast);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.pointerLeave(toast);
    act(() => void vi.advanceTimersByTime(999));
    expect(onDismiss).not.toHaveBeenCalled();

    // Focus inside pauses it too, until focus leaves the toast.
    act(() => screen.getByRole("button", { name: "Undo" }).focus());
    act(() => void vi.advanceTimersByTime(60_000));
    expect(onDismiss).not.toHaveBeenCalled();
    act(() => screen.getByRole("button", { name: "Undo" }).blur());
    act(() => void vi.advanceTimersByTime(1));
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("duration 0 stays until it is dismissed", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(
      <Toast duration={0} onDismiss={onDismiss}>
        Branch pushed
      </Toast>,
    );
    act(() => void vi.advanceTimersByTime(TOAST_DURATION * 10));
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("stacks in a ToastRegion", () => {
    render(
      <ToastRegion>
        <Toast>Option B applied</Toast>
      </ToastRegion>,
    );
    expect(screen.getByRole("status").parentElement!.className).toBe("ip-kit-toasts");
  });
});

/**
 * jsdom has no layout, so these give the home, the bar and the region layout offsets by hand: the home is 900 px tall
 * and the bar's offset parent; the bar's top is `barTop`. The real geometry (a wrapped tool group in Chromium with the
 * built CSS) is e2e/kit-toast-region.spec.ts.
 */
function fakeLayout(barTop: () => number) {
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("ip-home") ? null : this.closest(".ip-home");
  });
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    return this.matches(".ip-dock, .ip-home > .ip-omnibar-rest") ? barTop() : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("ip-home") ? 900 : 0;
  });
}

describe("ToastRegion follows the omnibar's line (#221)", () => {
  it("sets the line on itself from the resting bar in its .ip-home, and follows the lift as the tool group wraps", async () => {
    let top = 836; // 900 - (lift 40 + 24): the bar's top at rest
    fakeLayout(() => top);
    const { container } = render(
      <div className="ip-home">
        <div className="ip-omnibar-rest" />
        <div className="ip-tools--home" />
        <ToastRegion>
          <Toast>Option B applied</Toast>
        </ToastRegion>
      </div>,
    );
    const region = container.querySelector<HTMLElement>(".ip-kit-toasts")!;
    expect(region.style.getPropertyValue(OMNIBAR_LINE_VAR)).toBe("64px");
    // OmnibarBar sets the lift inline on the bar when the tools wrap; the region re-measures before paint.
    top = 788;
    container.querySelector<HTMLElement>(".ip-omnibar-rest")!.style.setProperty("--ip-omnibar-lift", "88px");
    await Promise.resolve();
    expect(region.style.getPropertyValue(OMNIBAR_LINE_VAR)).toBe("112px");
  });

  it("in the home dock the line is the dock's top", () => {
    fakeLayout(() => 780);
    const { container } = render(
      <div className="ip-home">
        <div className="ip-dock ip-dock--home">
          <div className="ip-dockbar">
            <div className="ip-omnibar-rest" />
          </div>
        </div>
        <ToastRegion />
      </div>,
    );
    expect(container.querySelector<HTMLElement>(".ip-kit-toasts")!.style.getPropertyValue(OMNIBAR_LINE_VAR)).toBe("120px");
  });

  it("picks up a bar that mounts after the region when the next toast arrives, and drops the line on unmount", () => {
    fakeLayout(() => 836);
    function Home({ bar, toast }: { bar: boolean; toast: boolean }) {
      return (
        <div className="ip-home">
          {bar ? <div className="ip-omnibar-rest" /> : null}
          <ToastRegion>{toast ? <Toast>Branch pushed</Toast> : null}</ToastRegion>
        </div>
      );
    }
    const { container, rerender } = render(<Home bar={false} toast={false} />);
    const region = container.querySelector<HTMLElement>(".ip-kit-toasts")!;
    expect(region.style.getPropertyValue(OMNIBAR_LINE_VAR)).toBe("");
    rerender(<Home bar toast />);
    expect(region.style.getPropertyValue(OMNIBAR_LINE_VAR)).toBe("64px");
    const line = followOmnibarLine(region);
    line.stop();
    expect(region.style.getPropertyValue(OMNIBAR_LINE_VAR)).toBe("");
  });

  it("outside a .ip-home it sets nothing, and kit.css keeps the bar's resting line", () => {
    render(<ToastRegion />);
    expect(document.querySelector<HTMLElement>(".ip-kit-toasts")!.getAttribute("style")).toBeNull();
  });
});

describe("axe: Chip, Row and Toast in light and dark (#221)", () => {
  for (const theme of ["light", "dark"] as const) {
    it(`has no violations in ${theme}`, async () => {
      document.documentElement.dataset.theme = theme;
      const { container } = render(<Specimen />);
      expect(await violations(container)).toEqual([]);
    });
  }
});

// ---- kit.css carries the master doc's values (inspa.css .i-chip, .i-row, .i-sq, .i-dia, .i-menu .i-row, .i-toast). ----

const here = dirname(fileURLToPath(import.meta.url));
const css = (f: string) => readFileSync(join(here, "..", f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
function body(file: string, selector: string): string {
  const flat = (s: string) => s.replace(/\s+/g, " ").trim();
  const out: string[] = [];
  for (const m of css(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (flat(m[1]!) === selector) out.push(m[2]!);
  if (!out.length) throw new Error(`no rule ${selector} in ${file}`);
  return out.join(";");
}
const decl = (b: string, prop: string) => b.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`))?.[1]?.trim();
// tokens.css with the kit's inspa tokens in place of its import (#266), as the browser reads it.
const tokens = rootTokens("light");
const token = (name: string) => tokens.get(name);

describe("kit.css: chips, rows and toasts match the master doc (#221)", () => {
  it("the chip is Mono 11/500, 24 px, 0 8 px, 3 px; component is soft blue with the blue line, token the plain fill", () => {
    const c = body("kit.css", ".ip-kit-chip");
    expect(decl(c, "height")).toBe("var(--control-sm)");
    expect(token("--control-sm")).toBe("24px");
    expect(decl(c, "padding")).toBe("0 var(--space-8)");
    expect(decl(c, "border-radius")).toBe("var(--r-1)");
    expect(token("--r-1")).toBe("3px");
    expect([decl(c, "font-family"), decl(c, "font-size"), decl(c, "font-weight")]).toEqual(["var(--mono)", "var(--ip-fs-xs)", "var(--fw-medium)"]);
    const comp = body("kit.css", ".ip-kit-chip--component");
    expect([decl(comp, "color"), decl(comp, "background"), decl(comp, "box-shadow")]).toEqual(["var(--sel-text)", "var(--sel-soft)", "inset 0 0 0 1px var(--sel)"]);
    const tok = body("kit.css", ".ip-kit-chip--token");
    expect([decl(tok, "color"), decl(tok, "background"), decl(tok, "box-shadow")]).toEqual(["var(--ink-2)", "var(--fill)", "none"]);
  });

  it("the row is 28 px, 0 10 px, margin 0 6 px, 3 px, 12 px; on is the fill, sel the soft blue line; in/in2 are 26/42 px", () => {
    const r = body("kit.css", ".ip-kit-row");
    expect(decl(r, "height")).toBe("var(--row)");
    expect(token("--row")).toBe("28px");
    expect(decl(r, "--ip-kit-row-pad")).toBe("calc(var(--space-8) + var(--ip-space-2))"); // 10 px
    expect(decl(r, "padding")).toBe("0 var(--ip-kit-row-pad)");
    expect(decl(r, "margin")).toBe("0 var(--ip-space-6)");
    expect(decl(r, "border-radius")).toBe("var(--r-1)");
    expect(decl(r, "font-size")).toBe("var(--ip-fs-sm)");
    expect(decl(r, "color")).toBe("var(--ink)");
    const on = body("kit.css", ".ip-kit-row--on");
    expect([decl(on, "background"), decl(on, "font-weight")]).toEqual(["var(--fill)", "var(--fw-semibold)"]);
    const sel = body("kit.css", '.ip-kit-row--sel, .ip-kit-row--sel:not(:disabled, [aria-disabled="true"]):hover');
    expect([decl(sel, "background"), decl(sel, "box-shadow"), decl(sel, "font-weight")]).toEqual(["var(--sel-soft)", "inset 0 0 0 1px var(--sel)", "var(--fw-semibold)"]);
    expect(decl(body("kit.css", ".ip-kit-row--in"), "padding-left")).toBe("calc(var(--ip-kit-row-pad) + var(--space-16))"); // 26 px
    expect(decl(body("kit.css", ".ip-kit-row--in2"), "padding-left")).toBe("calc(var(--ip-kit-row-pad) + var(--space-32))"); // 42 px
    const v = body("kit.css", ".ip-kit-row-value");
    expect([decl(v, "margin-left"), decl(v, "color"), decl(v, "font-size")]).toEqual(["auto", "var(--muted)", "var(--ip-fs-xs)"]);
    expect(decl(body("kit.css", ".ip-kit-menu .ip-kit-row"), "margin")).toBe("0");
    expect(decl(body("kit.css", ".ip-kit-menu"), "padding")).toBe("var(--pad-popover)"); // the menu's 4 px inset
  });

  it("row hover changes the fill in the same frame; nothing on a row or chip transitions or animates", () => {
    expect(decl(body("kit.css", '.ip-kit-row:not(:disabled, [aria-disabled="true"]):hover'), "background")).toBe("var(--fill)");
    expect(decl(body("kit.css", '.ip-kit-row--on:not(:disabled, [aria-disabled="true"]):hover'), "background")).toBe("var(--fill-hover)");
    for (const f of ["kit.css", "motion.css"]) {
      for (const m of css(f).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (/\.ip-kit-(row|chip)/.test(m[1]!)) expect(m[2], `${f} ${m[1]!.trim()}`).not.toMatch(/(transition|animation)\s*:/);
      }
    }
  });

  it("the square is 9 px in --muted at 2 px; the diamond is 8 px, turned 45°, in --component", () => {
    expect(decl(body("kit.css", ".ip-kit-row-icon"), "border")).toBe("1.5px solid var(--muted)");
    const sq = body("kit.css", ".ip-kit-row-icon--square");
    expect([decl(sq, "width"), decl(sq, "height"), decl(sq, "border-radius")]).toEqual(["9px", "9px", "2px"]);
    const dia = body("kit.css", ".ip-kit-row-icon--component");
    expect([decl(dia, "width"), decl(dia, "height"), decl(dia, "border-color"), decl(dia, "transform")]).toEqual(["8px", "8px", "var(--component)", "rotate(45deg)"]);
  });

  it("the toast is 38 px, 0 8 0 14 px, 8 px radius, 13 px, sh-2; ink on ink, paper on paper; the live dot is --live", () => {
    const t = body("kit.css", ".ip-kit-toast");
    expect(decl(t, "height")).toBe("var(--control-lg)");
    expect(token("--control-lg")).toBe("38px");
    expect(decl(t, "padding")).toBe("0 var(--space-8) 0 calc(var(--space-12) + var(--ip-space-2))");
    expect(decl(t, "gap")).toBe("calc(var(--space-8) + var(--ip-space-2))");
    expect(decl(t, "border-radius")).toBe("var(--r-3)");
    expect(token("--r-3")).toBe("8px");
    expect(decl(t, "font-size")).toBe("var(--ip-fs-md)");
    expect(decl(t, "box-shadow")).toBe("var(--sh-2)");
    const ink = body("kit.css", ".ip-kit-toast--ink");
    expect([decl(ink, "color"), decl(ink, "background")]).toEqual(["var(--on-ink)", "var(--ink)"]);
    const paper = body("kit.css", ".ip-kit-toast--paper");
    // The paper toast floats, so it paints --float: --paper in light, one step up in dark (#297).
    expect([decl(paper, "color"), decl(paper, "background")]).toEqual(["var(--ink)", "var(--float)"]);
    expect(decl(body("kit.css", ".ip-kit-toast-live"), "color")).toBe("var(--live)");
    const btn = body("kit.css", ".ip-kit-toast--ink .ip-kit-btn");
    expect(decl(btn, "background")).toBe("color-mix(in srgb, var(--on-ink) var(--ip-kit-toast-action), transparent)");
    expect(decl(t, "--ip-kit-toast-action")).toBe("12%");
    expect(decl(body("kit.css", ':root[data-theme="dark"] .ip-kit-toast'), "--ip-kit-toast-action")).toBe("10%");
  });

  it("the toast region sits above the omnibar's resting line, on the toast layer", () => {
    const region = body("kit.css", ".ip-kit-toasts");
    // omnibar.css: the resting bar's bottom is lift + 16 + 8 and it is --ip-bar tall; the region starts 8 px above it.
    expect(css("omnibar.css")).toMatch(/bottom: calc\(var\(--ip-omnibar-lift, var\(--ip-bar\)\) \+ var\(--space-16\) \+ var\(--space-8\)\)/);
    // ToastRegion sets --ip-kit-toasts-line to the measured line; the fallback is the bar's resting line.
    expect(decl(region, "bottom")).toBe(
      "calc(var(--ip-kit-toasts-line, calc(var(--ip-omnibar-lift, var(--ip-bar)) + var(--space-24) + var(--ip-bar))) + var(--space-8))",
    );
    expect(decl(region, "z-index")).toBe("var(--ip-z-toast)");
    expect(decl(region, "pointer-events")).toBe("none");
    expect(decl(body("kit.css", ".ip-kit-toast"), "pointer-events")).toBe("auto");
  });
});
