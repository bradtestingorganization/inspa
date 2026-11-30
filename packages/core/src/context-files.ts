/**
 * The project's saved context (Decisions > Context): the files in `inspa/context/` that every run may read. A run lists
 * the ones it was told about. Reading never writes; a missing folder is no context.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { DESIGN_DIR } from "./design-workspace.js";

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

/** Prompt lines naming the context files, empty when there are none. */
export function describeContextFiles(files: readonly string[] | undefined): string[] {
  if (!files?.length) return [];
  return [
    "",
    "The designer saved context for this project (briefs, research, links, transcripts). Read what is relevant to this request before you edit; do not copy it into the code:",
    ...files.map((f) => `- ${f}`),
  ];
}
