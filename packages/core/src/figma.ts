/**
 * Build from a Figma frame (#738): a figma.com design link pasted into the prompt is a
 * reference for the edit. When the project's `.mcp.json` configures a Figma MCP server,
 * the Claude adapter loads it for that run and tells the agent to read the frame through it
 * (read-only `get_*` tools only); otherwise the agent works from an attached image (#269).
 * Either way the agent gets the project's component inventory and is told to map the
 * design onto it. Nothing here calls Figma.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { discoverComponents, loadConfig } from "./context.js";

/** A Figma design link, as the agent sees it. */
export interface FigmaReference {
  /** The link as the designer pasted it. */
  url: string;
  /** The file key from the link, e.g. `AbC123xyz`. */
  fileKey: string;
  /** The frame's node id in API form (`12:34`), when the link points at one. */
  nodeId?: string;
  /** The project's Figma MCP server, when one is configured: the agent reads the frame through it. */
  mcp?: { server: string; config: Record<string, unknown> };
}

const FIGMA_HOST = /^(?:www\.)?figma\.com$/i;
const FIGMA_KINDS = new Set(["design", "file", "proto", "board", "make"]);
const FIGMA_URL_IN_TEXT = /https?:\/\/(?:www\.)?figma\.com\/[^\s<>"')]+/i;

/** Parse a figma.com design link; null for anything else. */
export function parseFigmaUrl(raw: string): FigmaReference | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || !FIGMA_HOST.test(u.hostname)) return null;
  const [kind, fileKey] = u.pathname.split("/").filter(Boolean);
  if (!kind || !FIGMA_KINDS.has(kind) || !fileKey || !/^[A-Za-z0-9]+$/.test(fileKey)) return null;
  const node = u.searchParams.get("node-id");
  // Links use `12-34`; the API (and the MCP tools) use `12:34`.
  const nodeId = node && /^\d+[-:]\d+$/.test(node) ? node.replace("-", ":") : undefined;
  return { url: u.toString(), fileKey, ...(nodeId ? { nodeId } : {}) };
}

/** The first figma.com design link in a prompt, or null. */
export function findFigmaUrl(text: string): FigmaReference | null {
  const m = FIGMA_URL_IN_TEXT.exec(text);
  return m ? parseFigmaUrl(m[0].replace(/[.,;:!?]+$/, "")) : null;
}

/**
 * The project's Figma MCP server from `<root>/.mcp.json` (`claude mcp add --scope project …`):
 * the first server whose name contains "figma". Null when there is none or the file is unreadable.
 */
export function findFigmaMcpServer(root: string): { server: string; config: Record<string, unknown> } | null {
  const file = join(root, ".mcp.json");
  if (!existsSync(file)) return null;
  try {
    const json = JSON.parse(readFileSync(file, "utf8")) as { mcpServers?: Record<string, unknown> };
    for (const [name, config] of Object.entries(json.mcpServers ?? {})) {
      if (/figma/i.test(name) && config && typeof config === "object" && !Array.isArray(config)) {
        return { server: name, config: config as Record<string, unknown> };
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * True for a read-only tool of the given Figma MCP server (`mcp__<server>__get_*`, e.g.
 * `get_design_context`, `get_screenshot`, `get_variable_defs`). Anything else stays denied.
 */
export function isFigmaReadTool(toolName: string, server: string): boolean {
  const prefix = `mcp__${server}__`;
  return toolName.startsWith(prefix) && /^get_[a-z0-9_]+$/.test(toolName.slice(prefix.length));
}

/** Most components listed in the agent prompt; the rest are summarised. */
export const INVENTORY_CAP = 60;

/**
 * What a build-from-design edit adds to the agent task (#738): the Figma link in the prompt
 * (with the project's Figma MCP server, if any) and the component inventory. Empty when the
 * prompt has no Figma link and no image is attached, so ordinary edits are unchanged.
 */
export function designReference(
  root: string,
  prompt: string,
  hasImages: boolean,
): { figma?: FigmaReference; components?: Array<{ name: string; file: string; line?: number }>; componentsTotal?: number } {
  const link = findFigmaUrl(prompt);
  if (!link && !hasImages) return {};
  const out: ReturnType<typeof designReference> = {};
  if (link) {
    const mcp = findFigmaMcpServer(root);
    out.figma = { ...link, ...(mcp ? { mcp } : {}) };
  }
  try {
    const all = discoverComponents(root, loadConfig(root));
    if (all.length) {
      out.components = all.slice(0, INVENTORY_CAP).map((c) => ({ name: c.name, file: c.file, line: c.line }));
      out.componentsTotal = all.length;
    }
  } catch {
    // No inventory: the agent still gets the tokens in its context.
  }
  return out;
}
