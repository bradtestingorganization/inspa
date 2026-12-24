/**
 * The MCP servers the person added to Inspa's chat, as a run gets them. Only those: a project's own are never loaded, and
 * a guest's run has none. Their keys go to the agent's process in its environment and are named, never written, in what
 * it is started with, because any program on the computer can read another one's arguments.
 */

export interface ExtraServer {
  /** `[a-z0-9_]`: its tools are `mcp__my_<id>__<tool>`. */
  id: string;
  at: { url: string; sse?: boolean; headers: Record<string, string> } | { command: string; args: string[]; env: Record<string, string> };
  /** Its tools a run may call; undefined: every one it has. */
  may?: string[];
  /** Its tools a run may not call, left out of what the agent is offered. */
  mayNot?: string[];
}

/** Of its own, so a server the person set up for Codex in their terminal is not mixed with it. */
const nameOf = (s: ExtraServer): string => `my_${s.id}`;

/** A `${NAME}` in an address or an argument is filled in by Claude Code from its environment, keys included. */
const plain = (s: ExtraServer): boolean => !("url" in s.at ? [s.at.url] : [s.at.command, ...s.at.args]).some((text) => text.includes("${"));

/** Variables a server's own program must not see: the sign-in of the AI that starts it. */
const NOT_THEIRS = { ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "", CLAUDE_CODE_OAUTH_TOKEN: "" };

/** How this computer reaches the network, which a program that downloads something needs too. */
export const NETWORK_VARIABLES = ["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"];

/** Names that would change how a program starts, or how the agent itself runs. */
const RESERVED = /^(PATH|HOME|SHELL|NODE_OPTIONS|(LD|DYLD|CODEX|CLAUDE|ANTHROPIC|INSPA)_.*)$/i;
/** True for a variable a server may be given. */
export const isServerVariable = (name: string): boolean => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !RESERVED.test(name);

/** Whether a run may call this tool of an added server; undefined when it is no such tool. */
export function mayUseExtra(toolName: string, servers: readonly ExtraServer[] | undefined): boolean | undefined {
  for (const s of servers ?? []) {
    const prefix = `mcp__${nameOf(s)}__`;
    if (toolName.startsWith(prefix)) return !s.may || s.may.map(toolPart).includes(toolName.slice(prefix.length));
  }
  return undefined;
}

/** A tool's name as Claude Code writes it. */
const toolPart = (tool: string): string => tool.replace(/[^A-Za-z0-9_-]/g, "_");

/** Something short that changes when the servers do, for an agent that is kept running. */
export const extraKey = (servers: readonly ExtraServer[] | undefined): string => (servers?.length ? JSON.stringify(servers) : "");

/** Claude Code's `mcpServers`, the tools it should not offer, and what its environment needs. */
export function claudeExtraServers(servers: readonly ExtraServer[] | undefined): {
  mcpServers: Record<string, unknown>;
  disallowedTools: string[];
  env: Record<string, string>;
} {
  const mcpServers: Record<string, unknown> = {};
  const disallowedTools: string[] = [];
  const env: Record<string, string> = {};
  const named = (values: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(values).map(([key, value]) => {
        const name = `INSPA_MCP_${Object.keys(env).length}`;
        env[name] = value;
        return [key, `\${${name}}`];
      }),
    );
  const list = (servers ?? []).filter(plain);
  for (const s of list) {
    mcpServers[nameOf(s)] =
      "url" in s.at
        ? { type: s.at.sse ? "sse" : "http", url: s.at.url, headers: named(s.at.headers) }
        : { type: "stdio", command: s.at.command, args: s.at.args, env: named(s.at.env) };
    disallowedTools.push(...(s.mayNot ?? []).map((t) => `mcp__${nameOf(s)}__${toolPart(t)}`));
  }
  // A program gets Claude Code's whole environment: blank out what is not its own.
  const blank = { ...NOT_THEIRS, ...Object.fromEntries(Object.keys(env).map((k) => [k, ""])) };
  for (const s of list) {
    if ("url" in s.at) continue;
    const entry = mcpServers[nameOf(s)] as { env: Record<string, string> };
    entry.env = { ...blank, ...entry.env };
  }
  return { mcpServers, disallowedTools, env };
}

type Toml = string | number | boolean | string[] | { [key: string]: Toml };

/** Codex's `mcp_servers`, and what its environment needs. Codex can't ask in a run nobody watches, hence `approve`. */
export function codexExtraServers(servers: readonly ExtraServer[] | undefined): {
  mcp_servers: Record<string, Record<string, Toml>>;
  env: Record<string, string>;
} {
  const mcp_servers: Record<string, Record<string, Toml>> = {};
  const env: Record<string, string> = {};
  for (const [i, s] of (servers ?? []).filter(plain).entries()) {
    const common = { default_tools_approval_mode: "approve", startup_timeout_sec: 30, tool_timeout_sec: 120, ...(s.may ? { enabled_tools: s.may } : {}) };
    if ("url" in s.at) {
      // Codex speaks only the newer of the two ways to reach a server on the web.
      if (s.at.sse) continue;
      const names = Object.fromEntries(Object.keys(s.at.headers).map((h, n) => [h, `INSPA_MCP_${i}_${n}`]));
      for (const [h, name] of Object.entries(names)) env[name] = s.at.headers[h]!;
      mcp_servers[nameOf(s)] = { url: s.at.url, ...common, ...(Object.keys(names).length ? { env_http_headers: names } : {}) };
    } else {
      const own = Object.entries(s.at.env);
      // Codex passes a variable on under its own name, so two servers can't have different values for one.
      if (own.some(([k, v]) => !isServerVariable(k) || (env[k] !== undefined && env[k] !== v))) continue;
      Object.assign(env, s.at.env);
      mcp_servers[nameOf(s)] = { command: s.at.command, args: s.at.args, ...common, env_vars: [...NETWORK_VARIABLES, ...own.map(([k]) => k)] };
    }
  }
  return { mcp_servers, env };
}
