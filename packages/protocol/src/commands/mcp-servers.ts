/**
 * Commands: the MCP servers the person added to the chat (cli `mcp-servers-api.ts`). They are the person's, not the
 * project's, and no answer holds a key. Refusals are {@link ErrorReplySchema}: 422 with why, in plain words.
 */

import { z } from "zod";
import { defineCommand, NoRequestSchema } from "./command.js";

const Text = z.string().trim().min(1);
const may = z.enum(["read", "all"]);
/** How it is reached: an address, or a program on this computer. */
const At = z.union([
  z.object({ url: z.string(), sse: z.boolean().optional(), headers: z.record(z.string(), z.string()).optional() }),
  z.object({ command: z.string(), args: z.array(z.string()).optional(), env: z.record(z.string(), z.string()).optional() }),
]);
const McpServer = z.object({
  id: z.string(),
  name: z.string(),
  runs: z.string(),
  program: z.boolean(),
  tools: z.array(z.object({ name: z.string(), about: z.string(), reads: z.boolean() })),
  may,
  state: z.enum(["ready", "sign-in", "problem"]),
  problem: z.string().optional(),
  url: z.string().optional(),
  signedIn: z.boolean().optional(),
});
const One = z.object({ server: McpServer });
const ById = z.object({ id: Text });

export const mcpServersCommand = defineCommand({
  name: "setup.mcp-servers",
  group: "setup",
  method: "GET",
  path: "/api/mcp-servers",
  summary: "The MCP servers the chat may use, with their tools.",
  request: NoRequestSchema,
  response: z.object({ servers: z.array(McpServer) }),
});

export const findMcpServersCommand = defineCommand({
  name: "setup.mcp-server-find",
  group: "setup",
  method: "POST",
  path: "/api/mcp-servers/find",
  summary: "Servers that can be added: a search, or what was pasted (an address, a command or settings).",
  request: z.object({ q: z.string() }),
  response: z.object({
    servers: z.array(
      z.object({
        name: z.string(),
        about: z.string(),
        at: At,
        runs: z.string(),
        fields: z.array(
          z.object({
            key: z.string(),
            label: z.string(),
            hint: z.string().optional(),
            needed: z.boolean(),
            secret: z.boolean(),
            as: z.string().optional(),
            value: z.string().optional(),
          }),
        ),
        from: z.string().optional(),
        by: z.string().optional(),
        official: z.boolean().optional(),
        needs: z.string().optional(),
        link: z.string().optional(),
        pasted: z.boolean().optional(),
      }),
    ),
  }),
});

export const addMcpServerCommand = defineCommand({
  name: "setup.mcp-server-add",
  group: "setup",
  method: "POST",
  path: "/api/mcp-servers/add",
  summary: "Connect to a server and keep it when it answers; it may ask for a sign-in at `url`.",
  request: z.object({ name: z.string(), at: At }),
  response: One,
});

export const checkMcpServerCommand = defineCommand({
  name: "setup.mcp-server-check",
  group: "setup",
  method: "POST",
  path: "/api/mcp-servers/check",
  summary: "Connect to an added server again.",
  request: ById,
  response: One,
});

export const signInMcpServerCommand = defineCommand({
  name: "setup.mcp-server-sign-in",
  group: "setup",
  method: "POST",
  path: "/api/mcp-servers/sign-in",
  summary: "Start signing in to an added server.",
  request: ById,
  response: One,
});

export const allowMcpServerCommand = defineCommand({
  name: "setup.mcp-server-allow",
  group: "setup",
  method: "POST",
  path: "/api/mcp-servers/allow",
  summary: "Say whether the chat may only read with a server, or use every tool it has.",
  request: ById.extend({ may }),
  response: One,
});

export const removeMcpServerCommand = defineCommand({
  name: "setup.mcp-server-remove",
  group: "setup",
  method: "POST",
  path: "/api/mcp-servers/remove",
  summary: "Forget a server, with its keys and sign-in.",
  request: ById,
  response: z.object({ ok: z.literal(true) }),
});

/** The MCP server commands, for `COMMANDS`. */
export const mcpServerCommands = [
  mcpServersCommand,
  findMcpServersCommand,
  addMcpServerCommand,
  checkMcpServerCommand,
  signInMcpServerCommand,
  allowMcpServerCommand,
  removeMcpServerCommand,
];
