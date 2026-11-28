// Ghost text buttons (#1235, ui-revamp §2.1): `.ip-link-btn` and `.ip-insp-suggest` are no longer blue
// underlined text links but ghost buttons: neutral text, transparent at rest, --ip-hover on hover,
// a deeper fill on :active (Ink, #1324: no bevels), dimmed when disabled, and the kit's focus ring.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cssFiles } from "./test/css.js";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f: string) => readFileSync(join(here, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const kit = read("kit.css");

/** Every top-level rule as [selector, body], selectors whitespace-normalised. */
function rules(css: string): Array<[string, string]> {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1]!.replace(/\s+/g, " ").trim(), m[2]!]);
}
const kitRules = rules(kit);
const GHOST = ".ip-link-btn, .ip-insp-suggest";
const find = (pred: (sel: string) => boolean) => kitRules.filter(([sel]) => pred(sel));

describe("ghost text buttons (#1235)", () => {
  it("rests as a transparent, neutral ghost button with the small control height", () => {
    const [base] = find((s) => s === GHOST);
    expect(base, "the .ip-link-btn rule in kit.css").toBeDefined();
    const body = base![1];
    expect(body).toMatch(/color:\s*var\(--ip-text\)/);
    expect(body).not.toMatch(/--ip-accent/);
    expect(body).toMatch(/background:\s*transparent/);
    expect(body).toMatch(/border-radius:\s*var\(--ip-radius-sm\)/);
    expect(body).toMatch(/min-height:\s*var\(--ip-control-sm\)/);
    expect(body).toMatch(/text-decoration:\s*none/);
    const [muted] = find((s) => s === ".ip-insp-suggest");
    expect(muted![1]).toMatch(/color:\s*var\(--ip-muted\)/);
  });

  it("hovers with --ip-hover and no underline, and not when disabled", () => {
    const hovers = find((s) => s.startsWith(`:is(${GHOST})`) && s.includes(":hover"));
    expect(hovers.length).toBeGreaterThan(0);
    for (const [sel, body] of hovers) {
      expect(sel).toContain(':not(:disabled, [aria-disabled="true"])');
      expect(body).not.toMatch(/text-decoration:\s*underline/);
    }
    expect(hovers.some(([, b]) => /background:\s*var\(--ip-hover\)/.test(b))).toBe(true);
    // No rule anywhere underlines them any more: every packages/ui/src/*.css, found rather than listed.
    for (const [sel, body] of cssFiles().flatMap((f) => rules(read(f)))) {
      if (/ip-link-btn|ip-insp-suggest/.test(sel)) expect(body, sel).not.toMatch(/text-decoration:\s*underline/);
    }
  });

  it("joins the kit's pressed fill, disabled dimming and focus ring lists", () => {
    const has = (re: RegExp, body: RegExp) =>
      kitRules.some(([s, b]) => re.test(s) && s.includes(".ip-link-btn") && s.includes(".ip-insp-suggest") && body.test(b));
    expect(has(/:active/, /var\(--ip-fill-hover\)/)).toBe(true);
    expect(kit).not.toMatch(/--ip-bevel/); // Ink: no bevels anywhere in the kit
    expect(has(/:disabled/, /opacity:\s*0\.45/)).toBe(true);
    expect(has(/:disabled/, /box-shadow:\s*none/)).toBe(true);
    expect(has(/:focus-visible:focus-visible/, /var\(--ip-focus-ring\)/)).toBe(true);
  });

  it("stays on the two classes: real <a href> links are untouched", () => {
    for (const [sel] of find((s) => s.includes(".ip-link-btn"))) expect(sel).not.toMatch(/(^|[\s,(])a(\[|[\s,:)]|$)/);
  });
});
