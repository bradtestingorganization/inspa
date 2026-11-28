/**
 * Contract test for every MCP tool in this directory: agents pick tools from name, description and
 * input schema alone, so they must all follow one convention. The directory is globbed (not
 * `ALL_TOOLS`), so a newly added tool file is checked automatically.
 */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import type { McpTool } from "../types.js";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SNAKE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

function isTool(v: unknown): v is McpTool {
  if (!v || typeof v !== "object") return false;
  const t = v as Record<string, unknown>;
  return typeof t.name === "string" && "description" in t && "inputSchema" in t && typeof t.run === "function";
}

/** Every distinct McpTool exported (directly or in an exported array) by the non-test modules here. */
async function loadTools(): Promise<Array<{ file: string; tool: McpTool }>> {
  const files = readdirSync(DIR)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".d.ts"))
    .sort();
  const found: Array<{ file: string; tool: McpTool }> = [];
  const seen = new Set<McpTool>();
  for (const file of files) {
    const mod = (await import(pathToFileURL(path.join(DIR, file)).href)) as Record<string, unknown>;
    for (const value of Object.values(mod)) {
      for (const candidate of Array.isArray(value) ? value : [value]) {
        if (isTool(candidate) && !seen.has(candidate)) {
          seen.add(candidate);
          found.push({ file, tool: candidate });
        }
      }
    }
  }
  return found;
}

/** Convention violations of one tool's name, description and input schema (empty = conforms). */
function contractViolations(tool: McpTool): string[] {
  const out: string[] = [];
  if (!SNAKE.test(tool.name)) out.push(`name ${JSON.stringify(tool.name)} is not snake_case`);
  if (tool.name.length > 64) out.push(`name is ${tool.name.length} chars (max 64)`);
  const d = tool.description;
  if (typeof d !== "string" || d.trim() === "") out.push("description is empty");
  else {
    if (d.length > 1024) out.push(`description is ${d.length} chars (max 1024)`);
    if (d !== d.trimEnd()) out.push("description has trailing whitespace");
  }
  const schema = tool.inputSchema as { type?: unknown; properties?: unknown; required?: unknown };
  if (schema?.type !== "object") out.push(`inputSchema.type is ${JSON.stringify(schema?.type)}, not "object"`);
  const props = (schema?.properties ?? {}) as Record<string, Record<string, unknown>>;
  if (typeof props !== "object" || Array.isArray(props)) out.push("inputSchema.properties is not an object");
  for (const [key, prop] of Object.entries(props)) {
    if (!prop || typeof prop !== "object") {
      out.push(`property ${key} is not a schema object`);
      continue;
    }
    if (prop.type === undefined) out.push(`property ${key} has no type`);
    if (typeof prop.description !== "string" || prop.description.trim() === "") out.push(`property ${key} has no description`);
  }
  if (schema?.required !== undefined) {
    if (!Array.isArray(schema.required)) out.push("inputSchema.required is not an array");
    else for (const r of schema.required) if (!(r in props)) out.push(`required ${JSON.stringify(r)} is not a defined property`);
  }
  return out;
}

const tools = await loadTools();
const tmps: string[] = [];
afterAll(() => {
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("MCP tool contract", () => {
  it("finds every tool in the directory", () => {
    // 7 tool files today, design-system.ts exports two tools.
    expect(tools.length).toBeGreaterThanOrEqual(8);
  });

  it("tool names are unique", () => {
    const names = tools.map((t) => t.tool.name);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  for (const { file, tool } of tools) {
    describe(`${tool.name} (${file})`, () => {
      it("name, description and input schema follow the convention", () => {
        expect(contractViolations(tool)).toEqual([]);
      });

      it("run({}) with Inspa not running resolves to a result, never a throw", async () => {
        const root = mkdtempSync(path.join(tmpdir(), "inspa-mcp-contract-"));
        tmps.push(root);
        const result = await tool.run({}, { root });
        expect(Array.isArray(result.content)).toBe(true);
        expect(result.content.length).toBeGreaterThan(0);
        if (result.isError) {
          const text = result.content.map((c) => (c.type === "text" ? c.text : "")).join("");
          expect(text.trim()).not.toBe("");
        }
      }, 20_000);
    });
  }

  it("the convention check catches a property that drops its description", () => {
    const base = tools.find((t) => Object.keys((t.tool.inputSchema.properties ?? {}) as object).length > 0)!.tool;
    const props = base.inputSchema.properties as Record<string, Record<string, unknown>>;
    const [key] = Object.keys(props);
    const { description: _dropped, ...rest } = props[key]!;
    const broken: McpTool = { ...base, inputSchema: { ...base.inputSchema, properties: { ...props, [key]: rest } } };
    expect(contractViolations(broken)).toContain(`property ${key} has no description`);
  });

  it("the convention check catches the other rule breaks", () => {
    const bad: McpTool = {
      name: "Bad-Name",
      description: "trailing ",
      inputSchema: { type: "array", properties: { a: { description: "no type" } }, required: ["b"] },
      run: async () => ({ content: [] }),
    };
    expect(contractViolations(bad)).toEqual([
      'name "Bad-Name" is not snake_case',
      "description has trailing whitespace",
      'inputSchema.type is "array", not "object"',
      "property a has no type",
      'required "b" is not a defined property',
    ]);
  });
});
