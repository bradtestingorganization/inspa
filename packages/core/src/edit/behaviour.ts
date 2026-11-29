/**
 * Visual only (#239): a step's files, as `fileContents` read them before and after, classified by the Visual only
 * check (`guardrails/visual-only.ts`). The one reading of "what a step changed" for the edit runner (`run.ts`) and
 * for options and previews (`variants.ts` `describeChanges`), so the two flag the same change the same way.
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { classifyChanges, type BehaviourChange, type FileChange } from "../guardrails/visual-only.js";

/**
 * The step's change, file by file: a file missing from `after` that is still on disk was too large to read (judged
 * by its path); one that is gone was deleted. A file missing from `before` is new.
 */
export function fileChangesOf(
  root: string,
  files: readonly string[],
  contents: { before: Record<string, string>; after: Record<string, string> },
): FileChange[] {
  const { before, after } = contents;
  return files.map((file) =>
    file in after
      ? { file, before: before[file] ?? null, after: after[file]! }
      : existsSync(resolve(root, file))
        ? { file, before: null, after: null, unread: true }
        : { file, before: "", after: null },
  );
}

/** The step's Behaviour change flag; undefined when the change is visual. */
export function behaviourChangeOf(
  root: string,
  files: readonly string[],
  contents: { before: Record<string, string>; after: Record<string, string> },
): BehaviourChange | undefined {
  const verdict = classifyChanges(fileChangesOf(root, files, contents));
  return verdict.kind === "behaviour" ? { reasons: verdict.reasons } : undefined;
}
