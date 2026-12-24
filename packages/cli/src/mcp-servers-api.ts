/**
 * The MCP servers of the chat, for the page that lists and adds them. The answers never hold a key.
 *
 *   GET  /api/mcp-servers                  → { servers: ServerView[] }
 *   POST /api/mcp-servers/find { q }       → { servers: FoundServer[] }: a search, or what was pasted (it may hold a key,
 *                                            so it is not in an address)
 *   POST /api/mcp-servers/add { name, at } → { server }: connects first; it may answer that a sign-in is needed
 *   POST /api/mcp-servers/check | sign-in | allow { may } | remove, each with { id }
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { readJsonBody, sendJson } from "./http.js";
import { findServers, RegistryError } from "./mcp-market.js";
import { mcpServers, readServerAt, ServerRefused, type McpServers } from "./mcp-servers.js";

const PREFIX = "/api/mcp-servers";

export function createMcpServersApi(_opts: unknown = {}, deps: { servers?: McpServers; fetch?: typeof fetch } = {}) {
  const servers = deps.servers ?? mcpServers();
  const answer = async (req: IncomingMessage, what: string): Promise<unknown> => {
    if (req.method === "GET") return what === "" ? { servers: servers.list() } : undefined;
    const raw = await readJsonBody(req, { maxBytes: 64 * 1024 });
    const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const id = String(b.id ?? "");
    if (what === "find") return { servers: await findServers(String(b.q ?? ""), deps.fetch) };
    if (what === "add") return { server: await servers.add(String(b.name ?? ""), readServerAt(b.at)) };
    if (what === "check") return { server: await servers.check(id) };
    if (what === "sign-in") return { server: await servers.signIn(id) };
    if (what === "allow") return { server: await servers.allow(id, b.may === "all" ? "all" : "read") };
    if (what === "remove") return servers.remove(id).then(() => ({ ok: true }));
    return undefined;
  };
  return (req: IncomingMessage, res: ServerResponse, at: string): boolean => {
    if (at !== PREFIX && !at.startsWith(`${PREFIX}/`)) return false;
    answer(req, at.slice(PREFIX.length + 1)).then(
      (body) => (body === undefined ? sendJson(res, 404, { error: "not found" }) : sendJson(res, 200, body)),
      (e: unknown) => {
        const known = e instanceof ServerRefused || e instanceof RegistryError;
        sendJson(res, known ? 422 : 500, { error: known ? e.message : "Something went wrong with that server. Try again." });
      },
    );
    return true;
  };
}
