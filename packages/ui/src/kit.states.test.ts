// Kit control states (#1155): hover answers instantly (nothing transitions background or colour), and every kit
// control has hover, pressed, focus-visible and disabled rules from tokens, with hover and pressed skipping disabled.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cssFiles } from "./test/css.js";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f: string) => readFileSync(join(here, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

type Rule = { selector: string; body: string };

/** Flat rules (`selector { body }`), descending into @media/@supports blocks. */
function rules(css: string): Rule[] {
  const out: Rule[] = [];
  let i = 0;
  const walk = (end: number) => {
    while (i < end) {
      const open = css.indexOf("{", i);
      const close = css.indexOf("}", i);
      if (open < 0 || open > end || (close >= 0 && close < open)) {
        i = close < 0 ? end : close + 1;
        return;
      }
      const selector = css.slice(i, open).trim();
      i = open + 1;
      if (selector.startsWith("@")) {
        walk(end);
        continue;
      }
      const stop = css.indexOf("}", i);
      out.push({ selector, body: css.slice(i, stop) });
      i = stop + 1;
    }
  };
  walk(css.length);
  return out;
}

/** Properties a `transition` / `transition-property` declaration animates. */
function transitioned(body: string): string[] {
  const props: string[] = [];
  for (const m of body.matchAll(/(?:^|[;\s])transition(-property)?\s*:\s*([^;]+)/g)) {
    for (const part of m[2]!.split(/,(?![^(]*\))/)) {
      const first = part.trim().split(/\s+/)[0]!;
      if (first) props.push(first);
    }
  }
  return props;
}

const COLOUR_PROPS = /^(all|background|background-color|color)$/;

describe("no colour transitions (#1155)", () => {
  // Every packages/ui/src/*.css, found rather than listed: a new stylesheet is checked the day it is added.
  for (const file of cssFiles()) {
    it(`${file} never transitions background, background-color, color or all`, () => {
      const bad = rules(read(file)).flatMap((r) =>
        transitioned(r.body).filter((p) => COLOUR_PROPS.test(p)).map((p) => `${r.selector.replace(/\s+/g, " ")} → ${p}`),
      );
      expect(bad).toEqual([]);
    });
  }

  it("the check catches a colour transition", () => {
    const css = ".a { transition: background-color 1s, box-shadow 1s; }\n.b { transition-property: color; }\n.c { transition: all var(--dur-fast); }\n.d { transition: opacity 1s; }";
    const bad = rules(css).flatMap((r) => transitioned(r.body).filter((p) => COLOUR_PROPS.test(p)));
    expect(bad).toEqual(["background-color", "color", "all"]);
  });

  it("kit.css eases only border and box-shadow, with --dur-instant", () => {
    const kit = rules(read("kit.css"));
    const withTransition = kit.filter((r) => /transition\s*:/.test(r.body));
    expect(withTransition.length).toBeGreaterThan(0);
    for (const r of withTransition) {
      for (const p of transitioned(r.body)) expect(["border-color", "box-shadow"]).toContain(p);
      const value = r.body.match(/transition\s*:\s*([^;]+)/)![1]!;
      expect(value).not.toMatch(/--dur-(fast|base)/);
      expect(value).toMatch(/var\(--dur-instant\)/);
    }
  });
});

describe("every kit control has all its states (#1155)", () => {
  const kit = rules(read("kit.css"));
  const flat = (s: string) => s.replace(/\s+/g, " ");
  const has = (control: string, state: RegExp) => kit.some((r) => flat(r.selector).includes(control) && state.test(r.selector));

  const CONTROLS = [
    ".ip-toggle", // secondary
    ".ip-handoff", // primary
    ".ip-cancel", // ghost
    ".ip-icon-btn", // icon
    ".ip-link-btn", // link
    ".ip-seg .ip-toggle", // segmented
    ".ip-input", // input
    ".ip-insp-control select", // select
    'input[type="checkbox"]', // checkbox / switch
  ];

  for (const c of CONTROLS) {
    it(`${c} has hover, pressed, focus-visible and disabled rules`, () => {
      expect(has(c, /:hover/), "hover").toBe(true);
      expect(has(c, /:active|\[aria-pressed="true"\]/), "pressed").toBe(true);
      // Links and checkboxes take the shared :where(button, input[type="checkbox"], …) ring, checked below.
      if (c !== ".ip-link-btn" && c !== 'input[type="checkbox"]') expect(has(c, /:focus-visible/), "focus-visible").toBe(true);
      expect(has(c, /:is\(:disabled, \[aria-disabled="true"\]\)/), "disabled").toBe(true);
    });
  }

  it("links and checkboxes get the shared focus ring", () => {
    const ring = kit.find((r) => r.selector.startsWith(":where(button") && r.selector.includes(":focus-visible"));
    expect(ring?.selector).toMatch(/input\[type="checkbox"\]/);
    expect(ring?.selector).toMatch(/\bbutton\b/); // .ip-link-btn is a <button>
    expect(ring?.body).toMatch(/var\(--ip-focus-ring\)/);
  });

  it("disabled never reacts: every hover and :active rule excludes disabled and aria-disabled", () => {
    const reacting = kit.filter((r) => /:hover|:active/.test(r.selector));
    expect(reacting.length).toBeGreaterThan(8);
    const leaky = reacting
      .filter((r) => !r.selector.includes(':not(:disabled, [aria-disabled="true"]'))
      .map((r) => flat(r.selector));
    expect(leaky).toEqual([]);
  });

  it("state rules take colours from tokens only", () => {
    for (const r of kit.filter((r) => /:hover|:active|:focus-visible|disabled/.test(r.selector))) {
      expect(r.body).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    }
  });
});
