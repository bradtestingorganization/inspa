/**
 * What a warm agent is primed with once per design session (#1371): the project's shared
 * components, so each edit's prompt need not carry them. The design tokens come with the first
 * edit's own context. Built only when a new warm agent starts (see `ClaudeAgent.prepare`).
 */
import { discoverComponents, loadConfig } from "../context.js";
import type { SessionPrimer } from "@inspa/agents";

/** Most components listed in the agent prompt; the rest are summarised. */
export const INVENTORY_CAP = 60;

/** The component list for `root` (capped like the build-from-design inventory); empty when there is none or it cannot be read. */
export function sessionPrimer(root: string): SessionPrimer {
  try {
    const all = discoverComponents(root, loadConfig(root));
    if (!all.length) return {};
    return { components: all.slice(0, INVENTORY_CAP).map((c) => ({ name: c.name, file: c.file, line: c.line })), componentsTotal: all.length };
  } catch {
    return {};
  }
}
