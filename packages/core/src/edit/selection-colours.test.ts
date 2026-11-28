import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  normalizeSelector,
  parseColour,
  parseSelectionColourSwap,
  replaceColourInValue,
  rewriteRuleColours,
  SelectionColourError,
  selectionColourPrompt,
  swapSelectionColour,
} from "../index.js";

const DEMO = fileURLToPath(new URL("../../../../examples/invoices/src/", import.meta.url));
const TABLE_CSS = "src/billing/InvoiceTable.css";

let dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  dirs = [];
});

/** A copy of the demo's `src/` in a temp project root. */
async function demoRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "inspa-colours-"));
  dirs.push(root);
  await cp(DEMO, join(root, "src"), { recursive: true, filter: (p) => !p.includes("node_modules") });
  return root;
}

describe("colour helpers", () => {
  it("normalises selectors the way the browser serialises them", () => {
    expect(normalizeSelector(".a>.b ,  .c   td")).toBe(normalizeSelector(".a > .b, .c td"));
    expect(normalizeSelector(".invoice-table th")).toBe(".invoice-table th");
  });

  it("parses hex, rgb and hsl to the same RGBA", () => {
    expect(parseColour("#5b6070")).toEqual([91, 96, 112, 1]);
    expect(parseColour("rgb(91, 96, 112)")).toEqual([91, 96, 112, 1]);
    expect(parseColour("rgb(91 96 112 / 50%)")).toEqual([91, 96, 112, 0.5]);
    expect(parseColour("#fff")).toEqual(parseColour("white"));
    expect(parseColour("hsl(0, 100%, 50%)")).toEqual([255, 0, 0, 1]);
    expect(parseColour("var(--x)")).toBeNull();
  });

  it("replaces a token only as a whole name inside var()", () => {
    expect(replaceColourInValue("1px solid var(--color-ink)", "--color-ink", "--color-accent")).toEqual({ value: "1px solid var(--color-accent)", n: 1 });
    expect(replaceColourInValue("var(--color-ink-muted)", "--color-ink", "--color-accent").n).toBe(0);
  });

  it("replaces a raw colour by value, not inside a var() fallback", () => {
    expect(replaceColourInValue("0 0 0 1px #5B6070", "rgb(91, 96, 112)", "--color-ink-muted").value).toBe("0 0 0 1px var(--color-ink-muted)");
    expect(replaceColourInValue("var(--x, #5b6070)", "#5b6070", "--y").n).toBe(0);
  });
});

describe("rewriteRuleColours on the demo's InvoiceTable.css", () => {
  it("token → token in one rule, leaving the other rule that uses the token alone", async () => {
    const css = await readFile(join(DEMO, "billing/InvoiceTable.css"), "utf8");
    const r = rewriteRuleColours(css, [".invoice-table th"], "--color-ink-muted", "--color-ink");
    expect(r.count).toBe(1);
    expect(r.code).toContain(".invoice-table th {\n  padding: var(--space-3) var(--space-5);\n  background: var(--color-surface-muted);\n  color: var(--color-ink);");
    // `.invoice-table__id` (not named) still uses the old token; nothing else changed.
    expect(r.code).toMatch(/\.invoice-table__id \{\n {2}color: var\(--color-ink-muted\);/);
    expect(r.code.length).toBe(css.length - "-muted".length);
  });

  it("does nothing for a rule that doesn't use the colour, and never rewrites custom properties", () => {
    const css = ":root {\n  --a: var(--color-ink);\n}\n.x { color: var(--color-ink); }\n@media (min-width: 40em) {\n  .x { border-color: var(--color-ink); }\n}\n";
    const r = rewriteRuleColours(css, [":root", ".x"], "--color-ink", "--color-accent");
    expect(r.count).toBe(2);
    expect(r.code).toContain("--a: var(--color-ink);");
    expect(r.code).toContain(".x { color: var(--color-accent); }");
    expect(r.code).toContain(".x { border-color: var(--color-accent); }");
  });
});

describe("swapSelectionColour", () => {
  it("token → token across the subtree's rules, with a diff, as one write per file", async () => {
    const root = await demoRoot();
    const res = await swapSelectionColour(root, {
      from: "--color-ink-muted",
      to: "--color-ink",
      rules: [
        { file: TABLE_CSS, selector: ".invoice-table th" },
        { file: join(root, TABLE_CSS) + "?direct", selector: ".invoice-table__id" },
      ],
    });
    expect(res.files).toEqual([TABLE_CSS]);
    expect(res.count).toBe(2);
    expect(res.rewritten.map((r) => r.selector).sort()).toEqual([".invoice-table th", ".invoice-table__id"]);
    const after = await readFile(join(root, TABLE_CSS), "utf8");
    expect(after).not.toContain("--color-ink-muted");
    expect(res.diffs[0]!.file).toBe(TABLE_CSS);
    expect(selectionColourPrompt({ from: "--color-ink-muted", to: "--color-ink" }, res)).toBe("Selection colours: --color-ink-muted → var(--color-ink) (2 uses in 2 rules)");
  });

  it("raw value → token (the overlay reports rgb(), the source has hex)", async () => {
    const root = await demoRoot();
    const file = join(root, TABLE_CSS);
    await writeFile(file, (await readFile(file, "utf8")).replace("border-top: 1px solid var(--color-border);", "border-top: 1px solid #E3E5EA;"));
    const res = await swapSelectionColour(root, { from: "rgb(227, 229, 234)", to: "--color-border", rules: [{ file: TABLE_CSS, selector: ".invoice-table td" }] });
    expect(res.count).toBe(1);
    expect(await readFile(file, "utf8")).toContain("border-top: 1px solid var(--color-border);");
  });

  it("shared-class case: a rule the caller leaves out (shared with elements outside) is not touched", async () => {
    const root = await demoRoot();
    // Selecting a pill: `.pill--paid` styles only it, but the designer skipped `.pill` (shared by every pill).
    const file = join(root, "src/components/StatusPill.css");
    await writeFile(file, (await readFile(file, "utf8")).replace(".pill {\n", ".pill {\n  color: var(--color-success);\n"));
    const res = await swapSelectionColour(root, { from: "--color-success", to: "--color-accent", rules: [{ file: "src/components/StatusPill.css", selector: ".pill--paid" }] });
    expect(res.count).toBe(1);
    const after = await readFile(file, "utf8");
    expect(after).toContain(".pill {\n  color: var(--color-success);");
    expect(after).toContain(".pill--paid {\n  background: var(--color-success-bg);\n  color: var(--color-accent);");
  });

  it("refuses bad requests and stale rules", async () => {
    const root = await demoRoot();
    const reason = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (e) {
        expect(e).toBeInstanceOf(SelectionColourError);
        return (e as SelectionColourError).reason;
      }
      return "none";
    };
    expect(() => parseSelectionColourSwap({ from: "--a", to: "#fff", rules: [{ file: "x", selector: "y" }] })).toThrow(/token name/);
    expect(() => parseSelectionColourSwap({ from: "--a", to: "--b", rules: [] })).toThrow(/rules/);
    expect(parseSelectionColourSwap({ from: " #fff ", to: "--b", rules: [{ file: "a.css", selector: ".a" }] }).from).toBe("#fff");
    expect(await reason(swapSelectionColour(root, { from: "--color-danger", to: "--color-ink", rules: [{ file: TABLE_CSS, selector: ".invoice-table th" }] }))).toBe("not-found");
    expect(await reason(swapSelectionColour(root, { from: "--color-ink", to: "--color-danger", rules: [{ file: "../outside.css", selector: ".a" }] }))).toBe("not-found");
  });
});
