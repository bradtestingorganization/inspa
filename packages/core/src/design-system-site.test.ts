import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { componentSlug, houseRulesAsDoDont, readDesignSystemSite, renderDesignSystemSite, tokenGroup, writeDesignSystemSite } from "./design-system-site.js";
import { setTokenValueInCss } from "./edit/token-value.js";
import { readBuiltEnv, scanSnapshot } from "./pages/scan.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const LEDGERLY = path.resolve(here, "../../../examples/ledgerly");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmp(): string {
  const d = mkdtempSync(path.join(os.tmpdir(), "inspa-ds-site-"));
  dirs.push(d);
  return d;
}

describe("tokenGroup", () => {
  it.each([
    ["--color-accent", "#2563eb", "color"],
    ["--brand", "oklch(0.6 0.2 250)", "color"],
    ["--text-lg", "1.125rem", "type"],
    ["--font-sans", "Inter, sans-serif", "type"],
    ["--spacing-4", "16px", "spacing"],
    ["--radius-md", "8px", "radius"],
    ["--shadow-sm", "0 1px 2px rgb(0 0 0 / 0.1)", "shadow"],
    ["--z-modal", "50", "other"],
  ])("%s → %s", (name, value, group) => {
    expect(tokenGroup({ name, resolved: { base: value } })).toBe(group);
  });
});

describe("houseRulesAsDoDont", () => {
  it("splits list items into do and don't and skips headings", () => {
    const rules = houseRulesAsDoDont({
      text: "# Rules\n\n- Buttons are always <Button>\n- Never use raw hex colours\n- Don't nest cards\n- Allow `2px` for optical nudges",
    });
    expect(rules).toEqual([
      { kind: "do", text: "Buttons are always <Button>" },
      { kind: "dont", text: "Never use raw hex colours" },
      { kind: "dont", text: "Don't nest cards" },
      { kind: "do", text: "Allow `2px` for optical nudges" },
    ]);
  });
  it("is empty without rules", () => expect(houseRulesAsDoDont(undefined)).toEqual([]));
});

describe("componentSlug", () => {
  it("uses the name, or the file and name when two components share it", () => {
    expect(componentSlug({ name: "Button", file: "src/Button.tsx" }, false)).toBe("Button");
    expect(componentSlug({ name: "Button", file: "src/ui/Button.tsx" }, true)).toBe("src-ui-Button-Button");
  });
});

describe("renderDesignSystemSite", () => {
  const input = {
    title: "Acme",
    tokens: [
      {
        name: "--color-bg",
        format: "css" as const,
        file: "src/tokens.css",
        values: { base: "#fff", dark: "#000" },
        aliases: { base: [], dark: [] },
        resolved: { base: "#fff", dark: "#000" },
        definitions: [],
      },
      {
        name: "--radius-md",
        format: "css" as const,
        file: "src/tokens.css",
        values: { base: "8px" },
        aliases: { base: [] },
        resolved: { base: "8px" },
        definitions: [],
      },
      {
        name: "--evil",
        format: "css" as const,
        file: "src/tokens.css",
        values: { base: '"><script>x</script>' },
        aliases: { base: [] },
        resolved: { base: '"><script>x</script>' },
        definitions: [],
      },
    ],
    components: [
      {
        name: "Badge",
        file: "src/Badge.tsx",
        exportName: "Badge",
        props: [{ name: "tone", type: "string", required: true, values: ["ok", "late"] }],
        variants: [
          { label: "tone: ok", props: { tone: "ok" } },
          { label: "tone: late", props: { tone: "late" } },
        ],
        usedOn: [{ route: "/invoices", count: 3 }],
      },
    ],
    rules: { file: "inspa/rules.md", text: "- Never use raw hex", truncated: false, allow: [] },
  };

  it("writes an overview, a token page, a rules page and one page per component", () => {
    const files = renderDesignSystemSite(input);
    expect(files.map((f) => f.path)).toEqual(["index.html", "tokens.html", "rules.html", "components/Badge.html"]);
    const byPath = Object.fromEntries(files.map((f) => [f.path, f.content]));
    expect(byPath["index.html"]).toContain('href="components/Badge.html"');
    expect(byPath["index.html"]).toContain("<code>/invoices</code>");
    // swatches per mode
    expect(byPath["tokens.html"]).toContain('data-token="--color-bg" data-mode="base"');
    expect(byPath["tokens.html"]).toContain('data-token="--color-bg" data-mode="dark"');
    expect(byPath["tokens.html"]).toContain('<h2 id="radius">Radii</h2>');
    expect(byPath["components/Badge.html"]).toContain('data-variant="tone: late"');
    expect(byPath["components/Badge.html"]).toContain('data-route="/invoices"');
    expect(byPath["rules.html"]).toContain('<li class="dont">Never use raw hex</li>');
  });

  it("escapes every value and never puts an unsafe value in a style", () => {
    const html = renderDesignSystemSite(input)
      .map((f) => f.content)
      .join("\n");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("is deterministic", () => {
    expect(renderDesignSystemSite(input)).toEqual(renderDesignSystemSite(input));
  });
});

describe("on Ledgerly", () => {
  it("lists its tokens, every component and the screens each is used on", () => {
    const site = readDesignSystemSite(LEDGERLY, "Ledgerly");
    expect(site.tokens.length).toBeGreaterThan(0);
    expect(site.components.length).toBeGreaterThan(0);
    const out = tmp();
    const written = writeDesignSystemSite(LEDGERLY, out, "Ledgerly");
    const index = readFileSync(path.join(out, "index.html"), "utf8");
    const tokens = readFileSync(path.join(out, "tokens.html"), "utf8");
    for (const t of site.tokens) expect(tokens).toContain(`data-token="${t.name}"`);
    for (const c of site.components) expect(index).toContain(`>${c.name}</a>`);
    expect(written.filter((p) => p.startsWith("components/"))).toHaveLength(site.components.length);
    const used = site.components.find((c) => c.usedOn.length > 0);
    expect(used, "some Ledgerly component is used on a screen").toBeDefined();
    expect(index).toContain(`<code>${used!.usedOn[0]!.route}</code>`);
  });

  it("regenerates with a changed token value", () => {
    const copy = tmp();
    cpSync(LEDGERLY, copy, { recursive: true, filter: (src) => !src.includes("node_modules") });
    const before = readDesignSystemSite(copy, "Ledgerly");
    const token = before.tokens.find((t) => tokenGroup(t) === "color" && !before.tokens.some((o) => o !== t && o.resolved.base === "#123456"))!;
    expect(token).toBeDefined();
    const file = path.join(copy, token.file);
    writeFileSync(file, setTokenValueInCss(readFileSync(file, "utf8"), token.name, "#123456"));
    const out = tmp();
    writeDesignSystemSite(copy, out, "Ledgerly");
    expect(readFileSync(path.join(out, "tokens.html"), "utf8")).toMatch(new RegExp(`data-token="${token.name}" data-mode="base">[^]*?#123456`));
  });

  it("passes the snapshot credential scan", () => {
    const files = renderDesignSystemSite(readDesignSystemSite(LEDGERLY, "Ledgerly")).map((f) => ({ path: f.path, data: f.content }));
    expect(scanSnapshot(files, readBuiltEnv(LEDGERLY))).toEqual([]);
  });
});
