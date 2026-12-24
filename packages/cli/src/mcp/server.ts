/**
 * `inspa mcp` (#587): an MCP server over stdio for coding agents (Claude Code, Cursor, Codex).
 * Built from `ALL_TOOLS`; each tool is a plain `McpTool` (mcp/types.ts) that never imports the SDK.
 * Only protocol frames go to stdout; anything else goes to stderr.
 *
 * This module imports the MCP SDK, so the CLI only loads it lazily for `inspa mcp`.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolRequestSchema, ListToolsRequestSchema, ErrorCode, McpError, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import path from "node:path";
import { ensureScratchDir } from "@inspa/core";
import type { ScopeCoordinator } from "./coordination.js";
import { bridgedCoordinationTools, isBridgedCoordinationTool, touchDaemonLeases } from "./coordination-bridge.js";
import { coordinationTools } from "./coordination-tools.js";
import { clearMcpPresence, writeMcpPresence } from "./presence.js";
import { ALL_TOOLS } from "./tools/index.js";
import type { McpTool, McpToolResult } from "./types.js";

export interface McpServerOptions {
  /** Project root every tool works in. */
  root: string;
  /** Reported to the client in `initialize`. */
  version?: string;
  /** Defaults to ALL_TOOLS (tests inject their own). */
  tools?: McpTool[];
  /**
   * Offer only these, to the agent of Inspa's own chat: it is no agent of the user's, so it leaves no presence record
   * (Settings would say "Running") and is told when to look instead of how to find source.
   */
  only?: readonly string[];
  /**
   * The run scheduler's scope coordination (#199). Given, the server also offers `claim_scope`, `release_scope`,
   * `report_progress`, `post_comment` and `list_runs`, its `ask_designer` (a question card answered through
   * `questions.answer`) takes the place of the runs desk's, and every tool call renews the calling client's leases.
   */
  coordination?: ScopeCoordinator;
  /**
   * #556: no coordinator in this process, so the daemon's (`inspa mcp`, a process of its own). The server offers
   * `claim_scope`, `release_scope`, `report_progress`, `post_comment` and `list_runs` forwarded to the daemon
   * (coordination-bridge.ts), and every other tool call renews the client's leases there. Ignored with `coordination`.
   */
  coordinationBridge?: boolean;
  /**
   * Called with the client's name whenever a request (or `initialize`) shows it, so `inspa mcp` can say who it serves
   * in `.inspa/mcp/` (#314). A 2026-07-28 client never sends `initialize`; it names itself on every request.
   */
  onClient?: (client: string) => void;
}

/**
 * MCP 2026-07-28 (#1194, MCP-1) is stateless: no `initialize`, and each request names its protocol version, client
 * and client capabilities in `_meta` under these keys. The SDK (1.32) only speaks 2025-11-25, so the server shims
 * `server/discover` and the `_meta` reads by hand (docs/research/mcp-strategy.md, section 5). Key names are the ones
 * Claude Code 2.1.345 sends (mcp/fixtures/claude-code-handshake.jsonl).
 */
export const STATELESS_PROTOCOL_VERSION = "2026-07-28";
export const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
export const META_CLIENT_INFO = "io.modelcontextprotocol/clientInfo";
/** Every version this server answers: 2026-07-28 statelessly, the older ones through `initialize` (the SDK). */
export const SERVER_PROTOCOL_VERSIONS: readonly string[] = [STATELESS_PROTOCOL_VERSION, ...SUPPORTED_PROTOCOL_VERSIONS];
/**
 * How long a client may cache `tools/list`, and for whom (`cacheScope` is "public" | "private": Claude Code 2.1.345
 * rejects anything else). The list is fixed for the life of the process and the same for every client (identity
 * never changes it), so it is public, and reusable for a minute.
 */
export const TOOLS_LIST_TTL_MS = 60_000;
export const TOOLS_LIST_CACHE_SCOPE = "public";

const INSTRUCTIONS =
  "Inspa knows where every element of this React app lives in source. Elements rendered in dev carry a " +
  "data-inspa-src attribute (file:line:column); call resolve_element with it to get the file, enclosing " +
  "component, surrounding source and design tokens.";

const LOOK_INSTRUCTIONS =
  "The app you are editing is running, and these tools look at it. After a change whose result you can't be sure of from the code " +
  "(a new page, a layout, colours on each other), take one `screenshot` of the page you changed (pass `url` as its path, " +
  'e.g. "/settings") and fix what is wrong. Skip that for a small change: Inspa checks the page itself afterwards. ' +
  "Never start a dev server or look for its address.";

/**
 * The calling client's name from a request's `_meta`: the 2026-07-28 key, or a bare `clientInfo` some clients send.
 * Undefined when the request carries none (a 2025-11-25 client: the caller falls back to `initialize`).
 */
export function clientFromMeta(meta: unknown): string | undefined {
  if (!meta || typeof meta !== "object") return undefined;
  const m = meta as Record<string, unknown>;
  for (const info of [m[META_CLIENT_INFO], m.clientInfo]) {
    const name = info && typeof info === "object" ? (info as { name?: unknown }).name : undefined;
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  return undefined;
}

const errorResult = (text: string): McpToolResult => ({ isError: true, content: [{ type: "text", text }] });

/** Run one tool call; unknown tools and thrown errors become `isError` results. */
export async function callTool(
  tools: readonly McpTool[],
  name: string,
  args: Record<string, unknown> | undefined,
  root: string,
  client?: string,
  coordination?: ScopeCoordinator,
  signal?: AbortSignal,
): Promise<McpToolResult> {
  // #199: any call is a sign of life from this client, so its leases stay held.
  coordination?.touch(client);
  const tool = tools.find((t) => t.name === name);
  if (!tool) return errorResult(`Unknown tool "${name}". Available: ${tools.map((t) => t.name).join(", ")}.`);
  try {
    return await tool.run(args ?? {}, { root, ...(client ? { client } : {}), ...(signal ? { signal } : {}) });
  } catch (e) {
    return errorResult(`${name} failed: ${(e as Error)?.message ?? String(e)}`);
  }
}

/** Build the MCP server (not yet connected to a transport). */
export function createMcpServer(opts: McpServerOptions): Server {
  const root = path.resolve(opts.root);
  // #199: one tool per name. With a coordinator, its tools win over same-named ones (`ask_designer`: the question card
  // answered through `questions.answer` instead of the runs desk's).
  const bridge = !opts.coordination && opts.coordinationBridge === true;
  const extra = opts.coordination ? coordinationTools(opts.coordination) : bridge ? bridgedCoordinationTools() : [];
  const instructions = opts.only ? LOOK_INSTRUCTIONS : INSTRUCTIONS;
  const all = [...(opts.tools ?? ALL_TOOLS).filter((t) => !extra.some((e) => e.name === t.name)), ...extra];
  const tools = opts.only ? all.filter((t) => opts.only!.includes(t.name)) : all;
  // #1194: one order, whatever the registry or coordinator yields, so tools/list is the same twice and across restarts.
  tools.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const capabilities = { tools: {} };
  const serverInfo = { name: "inspa", version: opts.version ?? "0.0.0" };
  const server = new Server(serverInfo, { capabilities, instructions });
  let lastClient: string | undefined;
  /** The client behind one request: its `_meta` (2026-07-28), else what `initialize` said (older clients). */
  const clientOf = (meta: unknown): string | undefined => {
    const client = clientFromMeta(meta) ?? server.getClientVersion()?.name;
    if (client && client !== lastClient) {
      lastClient = client;
      opts.onClient?.(client);
    }
    return client;
  };
  server.oninitialized = () => void clientOf(undefined);
  // 2026-07-28: servers MUST answer server/discover (versions, capabilities, identity) in place of initialize.
  // The SDK has no schema for it, so it is the fallback handler; any other unknown method stays "Method not found".
  server.fallbackRequestHandler = async (req) => {
    if (req.method !== "server/discover") throw new McpError(ErrorCode.MethodNotFound, "Method not found");
    clientOf(req.params?._meta);
    return { supportedVersions: [...SERVER_PROTOCOL_VERSIONS], capabilities, serverInfo, instructions };
  };
  server.setRequestHandler(ListToolsRequestSchema, async (req) => {
    clientOf(req.params?._meta);
    return {
      tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema as never })),
      ttlMs: TOOLS_LIST_TTL_MS,
      cacheScope: TOOLS_LIST_CACHE_SCOPE,
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    // #141: the client's name says which agent called (record_step credits it on the step); #1194: per request.
    const client = clientOf(req.params._meta);
    // #556: any call is a sign of life; the bridged coordination tools renew the leases on the daemon themselves.
    if (bridge && !isBridgedCoordinationTool(req.params.name)) void touchDaemonLeases(root, client);
    const result = await callTool(tools, req.params.name, req.params.arguments, root, client, opts.coordination, extra.signal);
    return { ...result };
  });
  return server;
}

/**
 * Serve MCP over stdio until stdin closes. Resolves with the exit code.
 * `transport` is injectable for tests.
 */
export async function runMcpServer(
  opts: McpServerOptions & {
    transport?: Transport;
    stdin?: NodeJS.ReadableStream;
    log?: (text: string) => void;
    /** The pid its presence record is filed under (tests). Defaults to this process's. */
    pid?: number;
  },
): Promise<number> {
  const log = opts.log ?? ((t: string) => process.stderr.write(t));
  const stdin = opts.stdin ?? process.stdin;
  const transport = opts.transport ?? new StdioServerTransport();
  // #314: leave a record in .inspa/mcp/ while this process serves, so Settings › Connections can say "Running".
  const root = path.resolve(opts.root);
  const pid = opts.pid ?? process.pid;
  const presence = { pid, startedAt: new Date().toISOString() };
  await ensureScratchDir(root).catch(() => undefined);
  if (!opts.only) writeMcpPresence(root, presence);
  // #314, #1194: the record names the client once any request (or initialize, for older clients) shows it.
  const server = createMcpServer({
    ...opts,
    onClient: (client) => {
      if (!opts.only) writeMcpPresence(root, { ...presence, client });
      opts.onClient?.(client);
    },
  });
  const clear = () => clearMcpPresence(root, pid);
  process.once("exit", clear);
  await server.connect(transport);
  log(`inspa mcp: serving ${root} over stdio\n`);
  return new Promise<number>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clear();
      process.off("exit", clear);
      void server.close().finally(() => resolve(0));
    };
    server.onclose = finish;
    stdin.once("end", finish);
    stdin.once("close", finish);
  });
}
