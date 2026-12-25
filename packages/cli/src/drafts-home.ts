/** Drafts on this computer (#1182; Terms › Draft) may have a name other than their folder's, in `inspa/draft.json`. */
import { readFileSync } from "node:fs";
import path from "node:path";

/** The name a draft was given (#1258), or undefined when it has none (the editor shows the project's name). */
export function draftHomeName(dir: string | undefined): string | undefined {
  if (!dir) return undefined;
  try {
    const name = (JSON.parse(readFileSync(path.join(dir, "inspa", "draft.json"), "utf8")) as { name?: unknown } | null)?.name;
    return typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : undefined;
  } catch {
    return undefined;
  }
}
