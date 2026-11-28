/**
 * The MCP tools the server offers: every tool module in this folder, discovered at load time.
 *
 * To add a tool, add ONE file here that exports `tool` (one `McpTool`) or `tools` (an array of them).
 * There is nothing to register: this file used to be a hand-written import list, and four finished
 * tools (compare_with_main, get_component, get_page_errors, record_step) shipped with tests but were
 * never served, because the list was the one line their PRs collided on and lost.
 *
 * Order is by file name, then by position in a module's `tools` array (the order the old list had).
 * Files that export neither (helpers) and tests are skipped; `registry.test.ts` checks that the
 * registry and the folder agree.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { McpTool } from "../types.js";

const DIR = path.dirname(fileURLToPath(import.meta.url));

/** Tool module file names in this folder: `x.js` in dist, `x.ts` from source; no tests, typings or this file. */
export function toolModuleFiles(dir: string = DIR): string[] {
  return readdirSync(dir)
    .filter((f) => /\.(js|ts)$/.test(f) && !/\.d\.ts$/.test(f) && !/\.test\.(js|ts)$/.test(f) && !/^index\.(js|ts)$/.test(f))
    .sort();
}

/** The tools one module contributes: its `tools` array, else its single `tool`, else none (a helper module). */
export function toolsOf(mod: Record<string, unknown>): McpTool[] {
  if (Array.isArray(mod.tools)) return mod.tools as McpTool[];
  return mod.tool ? [mod.tool as McpTool] : [];
}

async function discover(): Promise<McpTool[]> {
  const mods = await Promise.all(
    toolModuleFiles().map((f) => import(pathToFileURL(path.join(DIR, f)).href) as Promise<Record<string, unknown>>),
  );
  return mods.flatMap(toolsOf);
}

export const ALL_TOOLS: McpTool[] = await discover();
