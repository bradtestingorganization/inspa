// Surfaces (#462, #313): @inspa/kit/surfaces.css draws the v2 editor's popover (SF-2), banners (SF-6), toasts (SF-4),
// tooltip (SF-5), confirm (SF-7), drop overlay (SF-8) and the share-link popover (FR-17) with the master doc's sizes
// (project/editor2.css "banners, toasts, menus", project/inspa.css i-toast / i-tip / i-dialog; E12 Surfaces, E15
// Trust), on the inspa tokens only, with text at 4.5:1 in light, the OS dark block and .e-dark. Only the popover,
// toast, tooltip and confirm move, on the motion tokens (docs/polish.md), and only without reduced motion. Parses the
// stylesheet: vitest stubs CSS imports.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { block, colour, contrast, dark, decl, eDark, eNeutral, kit, light, over, read, ruleOf, rules, tokenProblems, tokens } from "./css";

const css = read("surfaces.css");
const rule = ruleOf(css);
const THEMES = { light, dark, ".e-dark": eDark, ".e-neutral": eNeutral };

describe("@inspa/kit surfaces (#462)", () => {
  it("is a public export of the kit, shipped with it", () => {
    const pkg = JSON.parse(readFileSync(join(kit, "package.json"), "utf8")) as { exports: Record<string, string>; files: string[] };
    expect(pkg.exports["./surfaces.css"]).toBe("./surfaces.css");
    expect(pkg.files).toContain("surfaces.css");
  });

  it("popover (SF-2): 14 px radius, 14 px padding, sh-3, a 10 px column of 13 / 18 px ink-2 on the floating ground", () => {
    const p = rule(".v-pop");
    expect(decl(p, "box-sizing")).toBe("border-box");
    expect(decl(p, "display")).toBe("flex");
    expect(decl(p, "flex-direction")).toBe("column");
    expect(decl(p, "gap")).toBe("10px");
    expect(decl(p, "padding")).toBe("var(--pad-panel)");
    expect(tokens).toMatch(/--pad-panel:\s*14px;/);
    expect(decl(p, "border-radius")).toBe("var(--r-4)");
    expect(tokens).toMatch(/--r-4:\s*14px;/);
    expect(decl(p, "box-shadow")).toBe("var(--sh-3)");
    expect(decl(p, "color")).toBe("var(--ink-2)");
    expect(decl(p, "font")).toBe("var(--fw-regular) var(--fs-ui) / var(--lh-ui) var(--sans)");
    expect(tokens).toMatch(/--lh-ui:\s*18px;/);
    // --float is paper in light (the doc's ground) and one step lighter in dark (#367).
    expect(decl(p, "background")).toBe("var(--float)");
    expect(light).toMatch(/--float:\s*#ffffff;/);
    const t = rule(".v-pop .t");
    expect(decl(t, "color")).toBe("var(--ink)");
    expect(decl(t, "font-size")).toBe("var(--fs-ui)");
    expect(tokens).toMatch(/--fs-ui:\s*13px;/);
    expect(decl(t, "font-weight")).toBe("var(--fw-semibold)");
  });

  it("banner (SF-6): a 34 px pill, 14 px in on the left and 6 px before its buttons, 12 px semibold, sh-2; buttons are 24 px pills", () => {
    const b = rule(".v-banner");
    expect(decl(b, "display")).toBe("inline-flex");
    expect(decl(b, "align-items")).toBe("center");
    expect(decl(b, "gap")).toBe("10px");
    expect(decl(b, "height")).toBe("34px");
    expect(decl(b, "box-sizing")).toBe("border-box");
    expect(decl(b, "padding")).toBe("0 6px 0 14px");
    expect(decl(rule(".v-banner:not(:has(> button))"), "padding-right")).toBe("14px");
    expect(decl(b, "border-radius")).toBe("var(--r-pill)");
    expect(decl(b, "box-shadow")).toBe("var(--sh-2)");
    expect(decl(b, "font")).toBe("var(--fw-semibold) var(--fs-small) / var(--lh-small) var(--sans)");
    expect(tokens).toMatch(/--fs-small:\s*12px;/);
    expect(decl(b, "white-space")).toBe("nowrap");
    const btn = rule(".v-banner > button");
    expect(decl(btn, "height")).toBe("24px");
    expect(decl(btn, "border-radius")).toBe("var(--r-pill)");
    expect(decl(btn, "border")).toBe("0");
    expect(decl(rule(".v-banner > button:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-banner > button:active"), "background")).toBe("var(--fill-on)");
    expect(decl(rule(".v-banner > button.p"), "background")).toBe("var(--ink)");
    expect(decl(rule(".v-banner > button.p"), "color")).toBe("var(--on-ink)");
    expect(decl(rule(".v-banner > button:focus-visible"), "box-shadow")).toBe("var(--focus-ring)");
  });

  it("banner kinds: live on the live green, err a danger ring on paper, quiet ink-2 on paper", () => {
    const live = rule(".v-banner--live");
    expect(decl(live, "background")).toBe("var(--live-text)");
    expect(decl(live, "color")).toBe("var(--on-ink)");
    const err = rule(".v-banner--err");
    expect(decl(err, "background")).toBe("var(--paper)");
    expect(decl(err, "color")).toBe("var(--danger)");
    expect(decl(err, "box-shadow")).toBe("var(--sh-2), inset 0 0 0 1.5px var(--danger)");
    const quiet = rule(".v-banner--quiet");
    expect(decl(quiet, "background")).toBe("var(--paper)");
    expect(decl(quiet, "color")).toBe("var(--ink-2)");
    expect(decl(rule(".v-banner--live > button"), "background")).toBe("color-mix(in srgb, var(--ink) 14%, transparent)");
    expect(decl(rule(".v-banner--live > button"), "color")).toBe("var(--on-ink)");
    expect(decl(rule(".v-banner--live > button:hover"), "background")).toBe("color-mix(in srgb, var(--ink) 22%, transparent)");
    expect(decl(rule(".v-banner--live > button:active"), "background")).toBe("color-mix(in srgb, var(--ink) 30%, transparent)");
  });

  it("text reads at 4.5:1 in light, the dark block and .e-dark: popover, every banner and every banner button", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const c = (t: string) => colour(theme, t);
      const liveBtn = (alpha: number) => over(c("--ink"), c("--live-text"), alpha);
      const ratios: Record<string, number> = {
        popBody: contrast(c("--ink-2"), c("--float")),
        popTitle: contrast(c("--ink"), c("--float")),
        live: contrast(c("--on-ink"), c("--live-text")),
        liveButton: contrast(c("--on-ink"), liveBtn(0.14)),
        liveButtonHover: contrast(c("--on-ink"), liveBtn(0.22)),
        liveButtonPress: contrast(c("--on-ink"), liveBtn(0.3)),
        err: contrast(c("--danger"), c("--paper")),
        quiet: contrast(c("--ink-2"), c("--paper")),
        button: contrast(c("--ink"), c("--fill")),
        buttonHover: contrast(c("--ink"), c("--fill-hover")),
        buttonPress: contrast(c("--ink"), c("--fill-on")),
        primary: contrast(c("--on-ink"), c("--ink")),
      };
      for (const [what, ratio] of Object.entries(ratios)) expect(ratio, `${name} ${what}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("uses only the inspa tokens: no literal colour anywhere", () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(\s*\d/);
    expect(css).not.toMatch(/(?<![-\w])(?:white|black)(?![-\w])/);
  });

  it("every token it reads is an inspa token, and every one that turns dark turns dark under .e-dark too", () => {
    // --transform-origin is Base UI's, set on the popup from its trigger.
    expect(tokenProblems(css, ["--transform-origin"])).toEqual([]);
  });

  it("banner primary (.p): hover and press step the ink, after .p so they are not tied away (QA on #481)", () => {
    expect(decl(rule(".v-banner > button.p:hover"), "background")).toBe("var(--ink-2)");
    expect(decl(rule(".v-banner > button.p:active"), "background")).toBe("var(--muted)");
    // Same specificity as .p, so they must come after it to win.
    const order = [...rules(css).keys()];
    expect(order.indexOf(".v-banner > button.p:hover")).toBeGreaterThan(order.indexOf(".v-banner > button.p"));
    expect(order.indexOf(".v-banner > button.p:active")).toBeGreaterThan(order.indexOf(".v-banner > button.p"));
  });

  it("toast (SF-4): 38 px, 14 px in and 8 px before its action, 9 px radius, 13 px on-ink on ink, sh-2; a 26 px action; three at most", () => {
    const t = rule(".v-toast");
    expect(decl(t, "box-sizing")).toBe("border-box");
    expect(decl(t, "display")).toBe("inline-flex");
    expect(decl(t, "align-items")).toBe("center");
    expect(decl(t, "gap")).toBe("10px");
    expect(decl(t, "height")).toBe("38px");
    expect(decl(t, "padding")).toBe("0 8px 0 14px");
    expect(decl(rule(".v-toast:not(:has(> button))"), "padding-right")).toBe("14px");
    expect(decl(t, "border-radius")).toBe("var(--r-3)");
    expect(tokens).toMatch(/--r-3:\s*9px;/);
    expect(decl(t, "background")).toBe("var(--ink)");
    expect(decl(t, "color")).toBe("var(--on-ink)");
    expect(decl(t, "box-shadow")).toBe("var(--sh-2)");
    expect(decl(t, "font")).toBe("var(--fw-regular) var(--fs-ui) / var(--lh-ui) var(--sans)");
    expect(decl(t, "white-space")).toBe("nowrap");
    const btn = rule(".v-toast > button");
    expect(decl(btn, "height")).toBe("var(--control-sm)");
    expect(tokens).toMatch(/--control-sm:\s*26px;/);
    expect(decl(btn, "padding")).toBe("0 8px");
    expect(decl(btn, "font-size")).toBe("var(--fs-small)");
    expect(decl(btn, "background")).toBe("color-mix(in srgb, var(--on-ink) 12%, transparent)");
    expect(decl(rule(".v-toast > button:hover"), "background")).toBe("color-mix(in srgb, var(--on-ink) 18%, transparent)");
    expect(decl(rule(".v-toast > button:active"), "background")).toBe("color-mix(in srgb, var(--on-ink) 24%, transparent)");
    const paper = rule(".v-toast--paper");
    expect(decl(paper, "background")).toBe("var(--float)");
    expect(decl(paper, "color")).toBe("var(--ink)");
    expect(decl(rule(".v-toast .dot"), "background")).toBe("var(--live)");
    const stack = rule(".v-toasts");
    expect(decl(stack, "flex-direction")).toBe("column");
    expect(decl(stack, "gap")).toBe("8px");
    expect(decl(rule(".v-toasts > .v-toast:nth-last-child(n + 4)"), "display")).toBe("none");
  });

  it("tooltip (SF-5): 26 px, 8 px in, 6 px radius, 12 px on-ink on ink; the key an 18 px mono kbd on a 14% on-ink tint", () => {
    const t = rule(".v-tip");
    expect(decl(t, "display")).toBe("inline-flex");
    expect(decl(t, "gap")).toBe("8px");
    expect(decl(t, "height")).toBe("26px");
    expect(decl(t, "padding")).toBe("0 8px");
    expect(decl(t, "border-radius")).toBe("var(--r-2)");
    expect(tokens).toMatch(/--r-2:\s*6px;/);
    expect(decl(t, "background")).toBe("var(--ink)");
    expect(decl(t, "color")).toBe("var(--on-ink)");
    expect(decl(t, "font")).toBe("var(--fw-regular) var(--fs-small) / 1 var(--sans)");
    expect(decl(t, "pointer-events")).toBe("none");
    const k = rule(".v-tip kbd");
    expect(decl(k, "height")).toBe("18px");
    expect(decl(k, "padding")).toBe("0 5px");
    expect(decl(k, "border-radius")).toBe("var(--r-1)");
    expect(decl(k, "background")).toBe("color-mix(in srgb, var(--on-ink) 14%, transparent)");
    expect(decl(k, "color")).toBe("var(--on-ink)");
    expect(decl(k, "font")).toBe("var(--fw-medium) var(--fs-label) / 1 var(--mono)");
  });

  it("confirm (SF-7): 420 px, 20 px padding, 14 px radius, sh-3, a 12 px column; 14 px question; 32 px buttons on the right", () => {
    const c = rule(".v-confirm");
    expect(decl(c, "width")).toBe("420px");
    expect(decl(c, "padding")).toBe("20px");
    expect(decl(c, "border-radius")).toBe("var(--r-4)");
    expect(decl(c, "box-shadow")).toBe("var(--sh-3)");
    expect(decl(c, "background")).toBe("var(--float)");
    expect(decl(c, "flex-direction")).toBe("column");
    expect(decl(c, "gap")).toBe("12px");
    expect(decl(c, "color")).toBe("var(--ink-2)");
    expect(decl(c, "font")).toBe("var(--fw-regular) var(--fs-ui) / var(--lh-ui) var(--sans)");
    expect(decl(rule(".v-confirm .t"), "font-size")).toBe("var(--fs-body)");
    expect(decl(rule(".v-confirm .t"), "color")).toBe("var(--ink)");
    expect(decl(rule(".v-confirm .a"), "justify-content")).toBe("flex-end");
    expect(decl(rule(".v-confirm .a"), "gap")).toBe("8px");
    const btn = rule(".v-toast > button, .v-confirm .a > button, .v-copy > button");
    expect(decl(btn, "height")).toBe("var(--control)");
    expect(tokens).toMatch(/--control:\s*32px;/);
    expect(decl(btn, "padding")).toBe("0 12px");
    expect(decl(btn, "border-radius")).toBe("var(--r-1)");
    expect(decl(btn, "background")).toBe("var(--fill)");
    expect(decl(rule(".v-toast > button:hover, .v-confirm .a > button:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-toast > button:active, .v-confirm .a > button:active"), "background")).toBe("var(--fill-on)");
    const danger = rule(".v-confirm .a > button.danger");
    expect(decl(danger, "background")).toBe("var(--danger-soft)");
    expect(decl(danger, "color")).toBe("var(--danger)");
    expect(decl(rule(".v-confirm .a > button.danger:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-confirm .a > button.danger:active"), "background")).toBe("var(--danger-soft)");
    expect(decl(rule(".v-confirm .a > button.p, .v-copy > button"), "background")).toBe("var(--ink)");
    expect(decl(rule(".v-confirm .a > button.p:hover, .v-copy > button:hover"), "background")).toBe("var(--ink-2)");
    expect(decl(rule(".v-confirm .a > button.p:active, .v-copy > button:active"), "background")).toBe("var(--muted)");
    expect(decl(rule(".v-toast > button:focus-visible, .v-confirm .a > button:focus-visible, .v-copy > button:focus-visible"), "box-shadow")).toBe(
      "var(--focus-ring)",
    );
  });

  it("drop (SF-8): a 9 px-cornered card with a 2 px sel ring on sel-soft over paper, 13 px semibold sel-text, a 20 px icon", () => {
    const d = rule(".v-drop");
    expect(decl(d, "border-radius")).toBe("var(--r-3)");
    expect(decl(d, "background")).toBe("linear-gradient(var(--sel-soft), var(--sel-soft)), var(--paper)");
    expect(decl(d, "box-shadow")).toBe("inset 0 0 0 2px var(--sel)");
    expect(decl(d, "color")).toBe("var(--sel-text)");
    expect(decl(d, "font")).toBe("var(--fw-semibold) var(--fs-ui) / var(--lh-ui) var(--sans)");
    expect(decl(d, "gap")).toBe("6px");
    expect(decl(d, "pointer-events")).toBe("none");
    expect(decl(rule(".v-drop svg"), "width")).toBe("20px");
    expect(decl(rule(".v-drop .d"), "font-weight")).toBe("var(--fw-medium)");
  });

  it("share link (FR-17): a 340 px popover; each kind a row with its name, cost and what it is; the notice; the copy row", () => {
    expect(decl(rule(".v-pop--share"), "width")).toBe("340px");
    const k = rule(".v-link-kind");
    expect(decl(k, "display")).toBe("grid");
    expect(decl(k, "grid-template-columns")).toBe("minmax(0, 1fr) auto");
    expect(decl(k, "padding")).toBe("8px");
    expect(decl(k, "border-radius")).toBe("var(--r-3)");
    expect(decl(k, "color")).toBe("var(--ink-2)");
    expect(decl(rule(".v-link-kind .n"), "color")).toBe("var(--ink)");
    expect(decl(rule(".v-link-kind .n"), "font-weight")).toBe("var(--fw-semibold)");
    expect(decl(rule(".v-link-kind .c"), "font")).toBe("var(--fw-medium) var(--fs-label) / var(--lh-label) var(--mono)");
    expect(decl(rule(".v-link-kind .d"), "grid-column")).toBe("1 / -1");
    expect(decl(rule(".v-link-kind:hover"), "background")).toBe("var(--fill-hover)");
    expect(decl(rule(".v-link-kind:active"), "background")).toBe("var(--fill-on)");
    const on = rule('.v-link-kind:is([aria-checked="true"], .v-link-kind--on)');
    expect(decl(on, "background")).toBe("var(--sel-soft)");
    expect(decl(on, "box-shadow")).toBe("inset 0 0 0 1px var(--sel)");
    expect(decl(rule(".v-link-kind:focus-visible"), "box-shadow")).toBe("var(--focus-ring-inset)");
    const n = rule(".v-notice");
    expect(decl(n, "background")).toBe("var(--warn-soft)");
    expect(decl(n, "color")).toBe("var(--warn-text)");
    expect(decl(n, "border-radius")).toBe("var(--r-2)");
    const u = rule(".v-copy .u");
    expect(decl(u, "height")).toBe("var(--control)");
    expect(decl(u, "background")).toBe("var(--fill)");
    expect(decl(u, "color")).toBe("var(--ink-2)");
    expect(decl(u, "font")).toBe("var(--fw-regular) var(--fs-label) / var(--control) var(--mono)");
    expect(decl(u, "text-overflow")).toBe("ellipsis");
  });

  it("toast, tooltip, confirm, drop and share text reads at 4.5:1 in light, the dark block and .e-dark, at rest and on hover and press", () => {
    for (const [name, theme] of Object.entries(THEMES)) {
      const c = (t: string) => colour(theme, t);
      const float = c("--float");
      const onInkTint = (alpha: number) => over(c("--on-ink"), c("--ink"), alpha);
      const ratios: Record<string, number> = {
        toast: contrast(c("--on-ink"), c("--ink")),
        toastAction: contrast(c("--on-ink"), onInkTint(0.12)),
        toastActionHover: contrast(c("--on-ink"), onInkTint(0.18)),
        toastActionPress: contrast(c("--on-ink"), onInkTint(0.24)),
        paperToast: contrast(c("--ink"), float),
        paperToastAction: contrast(c("--ink"), c("--fill")),
        tip: contrast(c("--on-ink"), c("--ink")),
        tipKey: contrast(c("--on-ink"), onInkTint(0.14)),
        confirmTitle: contrast(c("--ink"), float),
        confirmBody: contrast(c("--ink-2"), float),
        button: contrast(c("--ink"), c("--fill")),
        buttonHover: contrast(c("--ink"), c("--fill-hover")),
        buttonPress: contrast(c("--ink"), c("--fill-on")),
        primary: contrast(c("--on-ink"), c("--ink")),
        primaryHover: contrast(c("--on-ink"), c("--ink-2")),
        primaryPress: contrast(c("--on-ink"), c("--muted")),
        bannerPrimaryHover: contrast(c("--on-ink"), c("--ink-2")),
        bannerPrimaryPress: contrast(c("--on-ink"), c("--muted")),
        danger: contrast(c("--danger"), over(c("--danger-soft"), float)),
        dangerHover: contrast(c("--danger"), c("--fill-hover")),
        dangerPress: contrast(c("--danger"), over(c("--danger-soft"), float)),
        drop: contrast(c("--sel-text"), over(c("--sel-soft"), c("--paper"))),
        kindName: contrast(c("--ink"), float),
        kindText: contrast(c("--ink-2"), float),
        kindTextHover: contrast(c("--ink-2"), c("--fill-hover")),
        kindTextPress: contrast(c("--ink-2"), c("--fill-on")),
        kindNameOn: contrast(c("--ink"), over(c("--sel-soft"), float)),
        kindTextOn: contrast(c("--ink-2"), over(c("--sel-soft"), float)),
        notice: contrast(c("--warn-text"), over(c("--warn-soft"), float)),
        link: contrast(c("--ink-2"), c("--fill")),
      };
      for (const [what, ratio] of Object.entries(ratios)) expect(ratio, `${name} ${what}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("motion: popover 80 ms, toast rises 12 px in 220 ms, tooltip fades 80 ms (instant along a toolbar), confirm rises 8 px in 220 ms; out on the exit curve; only without reduced motion", () => {
    const pose = rule(".v-pop:is([data-starting-style], [data-ending-style])");
    expect(decl(pose, "opacity")).toBe("0");
    expect(decl(pose, "transform")).toBe("scale(0.97)");
    expect(decl(rule(".v-pop"), "transform-origin")).toBe("var(--transform-origin, top left)");
    expect(decl(rule(".v-toast:is([data-starting-style], [data-ending-style])"), "transform")).toBe("translateY(12px)");
    expect(decl(rule(".v-toast:is([data-starting-style], [data-ending-style])"), "opacity")).toBe("0");
    expect(decl(rule(".v-tip:is([data-starting-style], [data-ending-style])"), "opacity")).toBe("0");
    expect(decl(rule(".v-tip:is([data-starting-style], [data-ending-style])"), "transform")).toBeUndefined();
    expect(decl(rule(".v-confirm:is([data-starting-style], [data-ending-style])"), "transform")).toBe("translateY(8px)");
    expect(decl(rule(".v-confirm:is([data-starting-style], [data-ending-style])"), "opacity")).toBe("0");
    // Esc is never delayed: a closing surface takes no input.
    expect(decl(rule(":is(.v-pop, .v-toast, .v-tip, .v-confirm)[data-ending-style]"), "pointer-events")).toBe("none");
    const motion = block(css, "@media (prefers-reduced-motion: no-preference) {");
    const inner = ruleOf(motion);
    const both = (d: string, e: string) => `transform var(${d}) var(${e}), opacity var(${d}) var(${e})`;
    expect(decl(inner(".v-pop"), "transition")).toBe(both("--dur-1", "--ease-out"));
    expect(decl(inner(".v-pop[data-ending-style]"), "transition")).toBe(both("--dur-1", "--ease-exit"));
    expect(decl(inner(".v-toast"), "transition")).toBe(both("--dur-3", "--ease-out"));
    expect(decl(inner(".v-toast[data-ending-style]"), "transition")).toBe(both("--dur-2", "--ease-exit"));
    expect(decl(inner(".v-tip"), "transition")).toBe("opacity var(--dur-1) var(--ease-out)");
    expect(decl(inner(".v-tip[data-ending-style]"), "transition")).toBe("opacity var(--dur-1) var(--ease-exit)");
    expect(decl(inner(".v-tip[data-instant]"), "transition")).toBe("none");
    expect(decl(inner(".v-confirm"), "transition")).toBe(both("--dur-3", "--ease-out"));
    expect(decl(inner(".v-confirm[data-ending-style]"), "transition")).toBe(both("--dur-2", "--ease-exit"));
    expect(tokens).toMatch(/--dur-1:\s*80ms;/);
    expect(tokens).toMatch(/--dur-2:\s*140ms;/);
    expect(tokens).toMatch(/--dur-3:\s*220ms;/);
    // Every transition is inside that block and reads the motion tokens; only transform and opacity move (or nothing),
    // no keyframes; banners and the drop overlay never move.
    const outside = css.replace(`@media (prefers-reduced-motion: no-preference) {${motion}}`, "");
    expect(outside).not.toMatch(/\b(?:transition|animation)\s*:/);
    for (const t of motion.matchAll(/transition:\s*([^;]+);/g)) {
      if (t[1] === "none") continue;
      for (const part of t[1]!.split(",")) expect(part.trim()).toMatch(/^(transform|opacity) var\(--dur-\d\) var\(--ease-(out|exit)\)$/);
    }
    expect(motion).not.toMatch(/v-banner|v-drop/);
    expect(css).not.toMatch(/@keyframes/);
  });

  it("reduced motion: every duration it reads is 0 under prefers-reduced-motion: reduce", () => {
    const reduce = block(block(tokens, "@media (prefers-reduced-motion: reduce) {"), ":root {");
    for (const d of new Set([...css.matchAll(/var\((--dur-[\w-]+)\)/g)].map((m) => m[1]!))) {
      expect(reduce, d).toMatch(new RegExp(`${d}:\\s*0ms;`));
    }
  });
});
