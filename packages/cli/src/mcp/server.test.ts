import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// From source so this test runs on a clean clone (no vite-plugin build needed).
import { SRC_ATTR, stampJsx } from "../../../vite-plugin/src/transform.js";
import { createMcpServer } from "./server.js";
import { ALL_TOOLS } from "./tools/index.js";
import type { McpTool } from "./types.js";

const invoices = fileURLToPath(new URL("../../../../examples/ledgerly", import.meta.url));
const TABLE = "src/billing/InvoiceTable.tsx";

/** A real data-inspa-src value: stamp InvoiceTable.tsx and take the stamp of its <table>. */
function realSrc(): string {
  const code = readFileSync(`${invoices}/${TABLE}`, "utf8");
  const stamped = stampJsx(code, TABLE, "InvoiceTable");
  const m = new RegExp(`<table ${SRC_ATTR}="([^"]+)"`).exec(stamped!.code);
  if (!m) throw new Error("no stamped <table> in InvoiceTable.tsx");
  return m[1]!;
}

const boom: McpTool = {
  name: "boom",
  description: "always throws",
  inputSchema: { type: "object" },
  run: async () => {
    throw new Error("kaboom");
  },
};

async function connect(tools?: McpTool[]) {
  const server = createMcpServer({ root: invoices, version: "test", tools });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, server };
}

type TextResult = { content: Array<{ type: string; text?: string }>; isError?: boolean };
const text = (r: unknown) => (r as TextResult).content[0]!.text!;

describe("inspa mcp server", () => {
  let client: Client;
  let server: Awaited<ReturnType<typeof connect>>["server"];
  beforeAll(async () => {
    ({ client, server } = await connect());
  });
  afterAll(async () => {
    await client.close();
    await server.close();
  });

  it("lists resolve_element", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toContain("resolve_element");
    expect(client.getServerVersion()).toMatchObject({ name: "inspa", version: "test" });
  });

  it("offers only the tools it is told to, with other instructions", async () => {
    const only = createMcpServer({ root: invoices, only: ["screenshot", "get_styles"], coordinationBridge: false });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const looking = new Client({ name: "test", version: "0" });
    await Promise.all([only.connect(a), looking.connect(b)]);
    expect((await looking.listTools()).tools.map((t) => t.name)).toEqual(["get_styles", "screenshot"]);
    expect(looking.getInstructions()).toContain("take one `screenshot`");
    expect(JSON.stringify(await looking.callTool({ name: "record_step", arguments: { summary: "x" } }))).toContain("Unknown tool");
    await looking.close();
  });

  it("registers every tool file", async () => {
    // The registry is the tools/ folder (tools/index.ts discovers it); a hand-written list here once pinned
    // an incomplete registry as "correct". tools/registry.test.ts checks registry == folder.
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(ALL_TOOLS.map((t) => t.name).sort());
    for (const n of ["get_selection", "handoff", "compare_with_main", "get_component", "get_page_errors", "record_step"]) expect(names).toContain(n);
  });

  it("serves list_tokens from the design-system tools over MCP", async () => {
    const r = await client.callTool({ name: "list_tokens", arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(text(r).length).toBeGreaterThan(0);
  });

  it("resolves a real data-inspa-src from examples/ledgerly", async () => {
    const src = realSrc();
    expect(src).toMatch(/^src\/billing\/InvoiceTable\.tsx:\d+:\d+$/);
    const line = Number(src.split(":")[1]);
    const r = await client.callTool({ name: "resolve_element", arguments: { src } });
    expect(r.isError).toBeFalsy();
    const body = JSON.parse(text(r));
    expect(body.file).toBe(TABLE);
    expect(body.line).toBe(line);
    expect(body.column).toBe(Number(src.split(":")[2]));
    expect(body.component.name).toBe("InvoiceTable");
    expect(body.surroundingSource).toContain('className="invoice-table"');
    expect(body.surroundingStartLine).toBeLessThanOrEqual(line);
    expect(body.tokens.length).toBeGreaterThan(0);
    expect(body.tokens[0]).toMatchObject({ name: expect.any(String), value: expect.any(String) });
  });

  it("accepts file + line instead of src", async () => {
    const r = await client.callTool({ name: "resolve_element", arguments: { file: TABLE, line: 10 } });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(text(r))).toMatchObject({ file: TABLE, line: 10, component: { name: "InvoiceTable" } });
  });

  it("returns isError for a bad src and keeps answering", async () => {
    const bad = await client.callTool({ name: "resolve_element", arguments: { src: "not a location" } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain('"src" must look like');
    const missing = await client.callTool({ name: "resolve_element", arguments: { src: "src/Nope.tsx:1:1" } });
    expect(missing.isError).toBe(true);
    expect(text(missing)).toContain("Source file not found");
    const past = await client.callTool({ name: "resolve_element", arguments: { src: `${TABLE}:99999` } });
    expect(past.isError).toBe(true);
    const noArgs = await client.callTool({ name: "resolve_element", arguments: {} });
    expect(noArgs.isError).toBe(true);
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
  });

  it("rejects paths outside the root", async () => {
    for (const src of ["../../package.json:1", "/etc/passwd:1"]) {
      const r = await client.callTool({ name: "resolve_element", arguments: { src } });
      expect(r.isError).toBe(true);
      expect(text(r)).toContain("outside the project root");
    }
    const r = await client.callTool({ name: "resolve_element", arguments: { file: "../../package.json", line: 1 } });
    expect(r.isError).toBe(true);
  });

  it("returns isError for an unknown tool and keeps answering", async () => {
    const r = await client.callTool({ name: "nope", arguments: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('Unknown tool "nope"');
    const ok = await client.callTool({ name: "resolve_element", arguments: { src: `${TABLE}:10` } });
    expect(ok.isError).toBeFalsy();
  });
});

describe("tool errors", () => {
  it("turns a thrown error into isError and keeps serving", async () => {
    const { client, server } = await connect([boom]);
    const r = await client.callTool({ name: "boom", arguments: {} });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("kaboom");
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["boom"]);
    await client.close();
    await server.close();
  });
});

describe("the calling client (#141)", () => {
  it("hands each tool the client's name from initialize", async () => {
    const who: McpTool = {
      name: "who",
      description: "echoes the client",
      inputSchema: { type: "object" },
      run: async (_args, ctx) => ({ content: [{ type: "text", text: ctx.client ?? "(none)" }] }),
    };
    const { client, server } = await connect([who]);
    expect(text(await client.callTool({ name: "who", arguments: {} }))).toBe("test");
    await client.close();
    await server.close();
  });
});
