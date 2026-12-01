/**
 * The project's saved context (Decisions > Context): the files in `inspa/context/` that every run may read. A run lists
 * the ones it was told about. Reading never writes; a missing folder is no context.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { DESIGN_DIR } from "./design-workspace.js";

/** Moved to `@inspa/agents` (#200) with the edit prompt, which builds on it. */
export { describeContextFiles } from "@inspa/agents";

/** Most files a run's prompt names. */
export const MAX_CONTEXT_IN_PROMPT = 30;

/** Root-relative POSIX paths of the project's context files, sorted. */
export function listContextFiles(root: string): string[] {
  try {
    return readdirSync(path.join(root, DESIGN_DIR, "context"), { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith("."))
      .map((e) => `${DESIGN_DIR}/context/${e.name}`)
      .sort()
      .slice(0, MAX_CONTEXT_IN_PROMPT);
  } catch {
    return [];
  }
}
