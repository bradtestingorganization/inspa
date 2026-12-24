import { describe, expect, it } from "vitest";
import {
  MCP_TOOLS,
  MCP_TOOL_NAMES,
  McpToolResultSchema,
  isMcpToolName,
  mcpToolInput,
  mcpToolJsonSchema,
} from "./index.js";

describe("MCP tools", () => {
  it("is exactly the master doc's set, reads then acts, in its order", () => {
    expect(MCP_TOOL_NAMES).toEqual([
      "get_canvas",
      "get_selection",
      "screenshot",
      "list_tokens",
      "get_comments",
      "edit_styles",
      "make_options",
      "pick_option",
      "record_step",
      "reply_comment",
      "handoff",
    ]);
    expect(MCP_TOOL_NAMES.filter((n) => MCP_TOOLS[n].kind === "reads")).toEqual([
      "get_canvas",
      "get_selection",
      "screenshot",
      "list_tokens",
      "get_comments",
    ]);
  });

  it("knows its names and no old ones", () => {
    expect(isMcpToolName("make_options")).toBe(true);
    for (const old of ["variants", "pick_variant", "get_notes", "get_styles", "list_routes", "toString"]) {
      expect(isMcpToolName(old)).toBe(false);
    }
  });

  it("gives every tool an object JSON Schema with no $schema key and no extra properties", () => {
    for (const name of MCP_TOOL_NAMES) {
      const schema = mcpToolJsonSchema(name);
      expect(schema.type, name).toBe("object");
      expect(schema.additionalProperties, name).toBe(false);
      expect(schema).not.toHaveProperty("$schema");
    }
    expect(mcpToolJsonSchema("get_selection")).toEqual({ type: "object", properties: {}, additionalProperties: false });
  });

  it("marks a field with a default optional in the JSON Schema, with its default and bounds", () => {
    const schema = mcpToolJsonSchema("make_options") as {
      required: string[];
      properties: Record<string, Record<string, unknown>>;
    };
    expect(schema.required.sort()).toEqual(["prompt", "src"]);
    expect(schema.properties.count).toMatchObject({ type: "integer", minimum: 1, maximum: 4, default: 3 });
    expect(schema.properties.prompt?.description).toMatch(/stand out/);
    expect((mcpToolJsonSchema("screenshot") as { required?: string[] }).required).toBeUndefined(); // `url` defaults to the open app
    expect((mcpToolJsonSchema("handoff") as { required: string[] }).required).toEqual(["title"]);
  });

  it("parses arguments with defaults filled in", () => {
    expect(mcpToolInput("make_options", { prompt: "louder", src: "src/App.tsx:3:5" })).toEqual({
      ok: true,
      value: { prompt: "louder", src: "src/App.tsx:3:5", count: 3 },
    });
    expect(mcpToolInput("pick_option", { branch: "inspa/louder-b" })).toEqual({
      ok: true,
      value: { branch: "inspa/louder-b", keepOthers: false },
    });
    expect(mcpToolInput("get_canvas", undefined)).toEqual({ ok: true, value: {} });
  });

  it("refuses bad arguments with a reason naming the field", () => {
    const outOfRange = mcpToolInput("make_options", { prompt: "x", src: "a.tsx:1", count: 9 });
    expect(outOfRange.ok).toBe(false);
    if (!outOfRange.ok) expect(outOfRange.error).toMatch(/^`count`: /);
    const extra = mcpToolInput("get_selection", { surprise: 1 });
    expect(extra.ok).toBe(false);
    const missing = mcpToolInput("handoff", {});
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toMatch(/^`title`: /);
    expect(mcpToolInput("edit_styles", { src: "a.tsx:1", styles: {} }).ok).toBe(false);
    expect(mcpToolInput("edit_styles", { src: "a.tsx:1", styles: { color: "red" } }).ok).toBe(true);
  });

  it("describes every tool's output as an MCP tool result", () => {
    for (const name of MCP_TOOL_NAMES) expect(MCP_TOOLS[name].output, name).toBe(McpToolResultSchema);
    expect(
      McpToolResultSchema.safeParse({
        content: [{ type: "text", text: "ok" }, { type: "image", data: "AAAA", mimeType: "image/png" }],
      }).success,
    ).toBe(true);
    expect(McpToolResultSchema.safeParse({ content: [{ type: "video" }] }).success).toBe(false);
  });
});
