import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { LIST_CAP, listComponents, listTokens, tools } from "./design-system.js";

const INVOICES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../examples/ledgerly");

function text(r: { content: Array<{ type: string; text?: string }> }): string {
  return r.content.map((c) => c.text ?? "").join("\n");
}

const tmps: string[] = [];
afterEach(() => {
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmpProject(): string {
  const d = mkdtempSync(path.join(tmpdir(), "inspa-mcp-ds-"));
  tmps.push(d);
  return d;
}

describe("design-system MCP tools", () => {
  it("exports both tools with object schemas", () => {
    expect(tools.map((t) => t.name)).toEqual(["list_tokens", "list_components"]);
    for (const t of tools) expect(t.inputSchema.type).toBe("object");
  });

  describe("list_tokens", () => {
    it("returns the invoices app's CSS custom properties with value and file", async () => {
      const r = await listTokens.run({}, { root: INVOICES });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toContain("--color-accent: #2b59ff  (src/tokens.css)");
      expect(text(r)).toContain("--space-1: 4px");
    });

    it("says a token's value in each mode and how many places use it", async () => {
      const root = tmpProject();
      writeFileSync(
        path.join(root, "tokens.css"),
        ":root {\n  --surface: #fff;\n  --panel: var(--surface);\n  --gap: 8px;\n}\n[data-theme=dark] {\n  --surface: #111;\n}\n",
      );
      writeFileSync(path.join(root, "app.css"), ".a {\n  background: var(--surface);\n}\n.b {\n  gap: var(--gap);\n}\n.c {\n  margin: var(--gap);\n}\n");
      const lines = text(await listTokens.run({}, { root })).split("\n");
      expect(lines).toContain("--surface: #fff  (tokens.css); dark: #111; 2 uses");
      // It has no dark value of its own, but what it points at does.
      expect(lines).toContain("--panel: var(--surface)  (tokens.css); dark: #111; 0 uses");
      expect(lines).toContain("--gap: 8px  (tokens.css); 2 uses");
      expect(text(await listTokens.run({ query: "#111" }, { root }))).toContain("--surface");
    });

    it("filters case-insensitively by name or value", async () => {
      const byName = text(await listTokens.run({ query: "SPACE" }, { root: INVOICES }));
      expect(byName).toContain("--space-1: 4px");
      expect(byName).not.toContain("--color-accent:");
      const byValue = text(await listTokens.run({ query: "#2B59FF" }, { root: INVOICES }));
      expect(byValue).toContain("--color-accent: #2b59ff");
      expect(byValue).not.toContain("--space-1");
    });

    it("says so when nothing matches", async () => {
      const r = await listTokens.run({ query: "zzz-no-such-token" }, { root: INVOICES });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toMatch(/No tokens match/);
    });

    it("caps at 200 with a narrow-with-query note", async () => {
      const root = tmpProject();
      const decls = Array.from({ length: 250 }, (_, i) => `  --t-${i}: ${i}px;`).join("\n");
      writeFileSync(path.join(root, "tokens.css"), `:root {\n${decls}\n}\n`);
      const out = text(await listTokens.run({}, { root }));
      expect(out).toContain("250 tokens");
      expect(out.split("\n").filter((l) => l.startsWith("--t-"))).toHaveLength(LIST_CAP);
      expect(out).toContain("50 more, narrow with query");
    });

    it("rejects a non-string query as an error result", async () => {
      const r = await listTokens.run({ query: 5 }, { root: INVOICES });
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(/query/);
    });

    it("reports a broken token file as an error result instead of throwing", async () => {
      const root = tmpProject();
      writeFileSync(path.join(root, "tokens.json"), "{ not json");
      const r = await listTokens.run({}, { root });
      expect(r.isError).toBe(true);
      expect(text(r)).toMatch(/Could not read tokens/);
    });
  });

  describe("list_components", () => {
    it("returns the invoices app's shared components with file paths and uses", async () => {
      const r = await listComponents.run({}, { root: INVOICES });
      expect(r.isError).toBeFalsy();
      const out = text(r);
      for (const [name, file] of [
        ["Button", "src/components/Button.tsx"],
        ["Card", "src/components/Card.tsx"],
        ["StateMessage", "src/components/StateMessage.tsx"],
        ["StatusPill", "src/components/StatusPill.tsx"],
      ]) {
        expect(out).toMatch(new RegExp(`^${name} {2}\\(${file}:\\d+, \\d+ uses\\)$`, "m"));
      }
      expect(out).toMatch(/^Button {2}\(src\/components\/Button\.tsx:\d+, [1-9]\d* uses\)$/m);
    });

    it("filters by query", async () => {
      const out = text(await listComponents.run({ query: "pill" }, { root: INVOICES }));
      expect(out).toContain("StatusPill");
      expect(out).not.toMatch(/^Button /m);
    });

    it("omits usage counts for more than 30 components", async () => {
      const root = tmpProject();
      mkdirSync(path.join(root, "src/components"), { recursive: true });
      const src = Array.from({ length: 31 }, (_, i) => `export function C${i}() { return null; }`).join("\n");
      writeFileSync(path.join(root, "src/components/Many.tsx"), src);
      const out = text(await listComponents.run({}, { root }));
      expect(out).toContain("31 components");
      expect(out).not.toMatch(/uses\)/);
      expect(out).toMatch(/Usage counts omitted/);
    });

    it("says so when the project has no shared components", async () => {
      const r = await listComponents.run({}, { root: tmpProject() });
      expect(r.isError).toBeFalsy();
      expect(text(r)).toMatch(/No shared components/);
    });
  });
});
