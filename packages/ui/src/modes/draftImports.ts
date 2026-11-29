/**
 * The draft import warning, at each depth (#392; master doc › MODE-Drafts, "What each depth shows": Errors, and
 * "Rules that keep drafts honest").
 *
 * After a draft is written (Make component's create and rename today; New screen and ×3 takes once the engine calls
 * the check), the local API may answer `draftImports: { findings, lines, sentence }` when the draft crosses the import
 * boundary (cli `draftImportWarning`, `docs/drafts.md`). This turns that raw field into what the step shows:
 * - Pro (`depthFlags(depth).filePaths`): the sentence and one line per finding, `file:line specifier (rule: why)`.
 * - Simple: the plain sentence only, with no path or file name.
 *
 * The server writes both strings, so nothing is re-worded here. A clean draft has no `draftImports`, and so does a
 * reply that lost it on the way (an older server, a schema that strips it): both give `undefined`, which means no
 * extra step text. This slice only reports: Pro's "Fix it" and Simple's one automatic fix (FR-8) come later.
 */
import { depthFlags, type Depth } from "./depth.js";

/** The parts of the API's `draftImports` the editor shows (its `findings` stay on the server's side). */
export interface DraftImportsReply {
  /** Pro: one line per finding, `file:line specifier (rule: why)`. */
  lines: string[];
  /** Simple: one plain sentence, no path or file name. */
  sentence: string;
}

/** What a step shows for a draft that crosses the import boundary. */
export interface DraftImportNotice {
  /** Shown at both depths. */
  sentence: string;
  /** The findings, one per line: Pro only, empty in Simple. */
  lines: string[];
}

/** The `draftImports` field of a reply, checked: `undefined` when it is missing, malformed or has nothing to say. */
export function readDraftImports(raw: unknown): DraftImportsReply | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { lines, sentence } = raw as { lines?: unknown; sentence?: unknown };
  if (typeof sentence !== "string" || !sentence.trim()) return undefined;
  const kept = Array.isArray(lines) ? lines.filter((l): l is string => typeof l === "string" && l.trim() !== "") : [];
  return { lines: kept, sentence: sentence.trim() };
}

/**
 * What the step shows at `depth` for a reply's raw `draftImports`: `undefined` for a clean draft (no extra step text),
 * else the sentence, plus the finding lines when the depth shows file paths.
 */
export function draftImportNotice(raw: unknown, depth: Depth): DraftImportNotice | undefined {
  const reply = readDraftImports(raw);
  if (!reply) return undefined;
  return { sentence: reply.sentence, lines: depthFlags(depth).filePaths ? reply.lines : [] };
}

/**
 * The notice as text for a step summary that is one string: Simple's sentence, or Pro's sentence followed by the
 * lines, one per line. `undefined` for a clean draft. A summary that already ends with the sentence (the server adds
 * it to Make component's step) does not get it twice.
 */
export function draftImportText(raw: unknown, depth: Depth, summary = ""): string | undefined {
  const notice = draftImportNotice(raw, depth);
  if (!notice) return undefined;
  const sentence = summary.trimEnd().endsWith(notice.sentence) ? [] : [notice.sentence];
  const parts = [...sentence, ...notice.lines];
  return parts.length ? parts.join("\n") : undefined;
}
