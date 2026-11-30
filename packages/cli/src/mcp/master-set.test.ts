/**
 * The tools the server lists over MCP are the master doc's set (#143, PF-Integrations "What agents can do in
 * inspa"), each with the input schema `@inspa/protocol` generates for it, plus the extras outside the set under
 * their own names. Asked through a real MCP client over an in-process transport, so it checks what an agent sees.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { INSPA_MCP_READ_TOOLS } from "@inspa/core";
import { MCP_TOOL_NAMES, MCP_TOOLS, mcpToolJsonSchema, type McpToolName } from "@inspa/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMcpServer } from "./server.js";

/** In the set but with no tool behind them yet: #143 part 3 adds them (and empties this list). */
const NOT_YET_SERVED: McpToolName[] = ["edit_styles", "reply_comment"];

/** Tools outside the master doc's set, kept under their current names. */
const EXTRAS = [
  "check",
  "compare_with_main",
  "find_usages",
  "get_component",
  "get_page_errors",
  "get_session",
  "get_styles",
  "list_components",
  "resolve_element",
  "ask_designer",
];

/** Names the set replaced; none is kept as an alias. */
const OLD_NAMES = ["list_routes", "get_notes", "variants", "pick_variant"];

const SERVED_SET = MCP_TOOL_NAMES.filter((n) => !NOT_YET_SERVED.includes(n));

let root: string;
let client: Client;
let server: ReturnType<typeof createMcpServer>;

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-mcp-set-"));
  server = createMcpServer({ root, version: "test" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
});
afterAll(async () => {
  await client.close();
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

type Result = { content: Array<{ type: string; text?: string }>; isError?: boolean };
const text = (r: unknown) => (r as Result).content.map((c) => c.text ?? "").join("\n");

describe("MCP tools: the master doc's set from @inspa/protocol (#143)", () => {
  it("lists exactly the set's served tools plus the kept extras", async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual([...SERVED_SET, ...EXTRAS].sort());
    for (const old of OLD_NAMES) expect(names).not.toContain(old);
  });

  it("serves every tool of the set except the ones part 3 adds", () => {
    expect(SERVED_SET).toEqual([
      "get_canvas",
      "get_selection",
      "screenshot",
      "list_tokens",
      "get_comments",
      "make_options",
      "pick_option",
      "record_step",
      "handoff",
    ]);
  });

  it("gives each tool of the set the input schema mcpToolJsonSchema(name) generates", async () => {
    const { tools } = await client.listTools();
    for (const name of SERVED_SET) {
      const listed = tools.find((t) => t.name === name);
      expect(listed, name).toBeDefined();
      expect(listed!.inputSchema, name).toEqual(mcpToolJsonSchema(name));
    }
  });

  it("checks arguments with the protocol schema before a tool runs", async () => {
    const missing = await client.callTool({ name: "make_options", arguments: {} });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toMatch(/^Invalid arguments for make_options: `prompt`: /);

    const unknown = await client.callTool({ name: "get_canvas", arguments: { extra: 1 } });
    expect(unknown.isError).toBe(true);
    expect(text(unknown)).toMatch(/^Invalid arguments for get_canvas: /);

    const badEnum = await client.callTool({ name: "screenshot", arguments: { url: "http://localhost:5173/", colorScheme: "sepia" } });
    expect(badEnum.isError).toBe(true);
    expect(text(badEnum)).toMatch(/^Invalid arguments for screenshot: `colorScheme`: /);
  });

  it("a guest run's MCP read tools are served, and none of them acts", async () => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const t of INSPA_MCP_READ_TOOLS) {
      expect(names, t).toContain(t);
      if (t in MCP_TOOLS) expect(MCP_TOOLS[t as McpToolName].kind, t).toBe("reads");
    }
  });
});
