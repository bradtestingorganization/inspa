/**
 * What an agent's write will leave in a file (#1780), worked out from the tool call before it runs,
 * so the landing check (edit/landing.ts) can credit to the agent exactly that text and no other.
 *
 * - `Write`: its `content`.
 * - `Edit`: `old_string` replaced by `new_string` in the file as it is now (every occurrence with
 *   `replace_all`, else the one occurrence: none, or more than one, and the tool will fail, so
 *   nothing is expected).
 * - `MultiEdit`: its `edits`, one after the other, by the same rules.
 *
 * `base` is the text the expectation was worked out from: if the file no longer holds it when the
 * landing check reads it, the expectation is dropped rather than trusted.
 * Anything it cannot work out exactly gives undefined: the landing check then uses its rules for an
 * adapter that does not report what it writes.
 */
import { readFileSync } from "node:fs";
import type { WriteExpectation } from "./types.js";

interface StringEdit {
  old_string?: unknown;
  new_string?: unknown;
  replace_all?: unknown;
}

function applyEdit(text: string, edit: StringEdit): string | undefined {
  const { old_string: from, new_string: to, replace_all: all } = edit;
  if (typeof from !== "string" || typeof to !== "string" || from === "" || from === to) return undefined;
  const parts = text.split(from);
  if (parts.length < 2) return undefined;
  if (all !== true && parts.length > 2) return undefined;
  return parts.join(to);
}

/** The text tool `tool` with `input` will leave in `abs` (absolute), or undefined when it cannot be told exactly. */
export function expectedWrite(tool: string, input: Record<string, unknown>, abs: string): WriteExpectation | undefined {
  if (tool === "Write") return typeof input.content === "string" ? { text: input.content } : undefined;
  if (tool !== "Edit" && tool !== "MultiEdit") return undefined;
  let base: string;
  try {
    base = readFileSync(abs, "utf8");
  } catch {
    return undefined;
  }
  const edits: StringEdit[] = tool === "Edit" ? [input] : Array.isArray(input.edits) ? (input.edits as StringEdit[]) : [];
  if (!edits.length) return undefined;
  let text: string | undefined = base;
  for (const edit of edits) {
    text = applyEdit(text, edit && typeof edit === "object" ? edit : {});
    if (text === undefined) return undefined;
  }
  return { text, base };
}
