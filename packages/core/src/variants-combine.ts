/**
 * Combine options (#472): the designer ticks parts ("hunks") of two or more options on the
 * variant board and gets one new option built from just those parts. Everything here is pure
 * (no fs, no git): splitting an option's per-file diffs into hunks, detecting conflicting picks
 * (two options changing the same lines), the "Mix of 2 and 3" name, and the agent
 * instruction that lists only the ticked hunks, labelled by option. `combineVariants` in
 * `variants.ts` runs that instruction as a new option on the same board.
 */
import type { FileDiff } from "./edit/diff.js";

/** One `@@` hunk of one option's diff. */
export interface CombineHunk {
  /** Stable key within the option: `<file>#<index>` (`<file>#all` for a binary / no-diff file). */
  key: string;
  file: string;
  /** The hunk text, from its `@@` line; empty for a whole-file change without a diff. */
  text: string;
  /** Old-side line range the hunk replaces (1-based, inclusive); undefined for a whole-file change. */
  oldStart?: number;
  oldEnd?: number;
  /** One line describing it: the first added (else removed) line, trimmed. */
  label: string;
}

/** The option fields combining needs. */
export interface CombineSource {
  id: string;
  letter: string;
  diffs?: FileDiff[];
  changedFiles?: string[];
  headline?: string;
  summary?: string;
}

/** What the designer ticked from one option. */
export interface CombinePick {
  /** Option id. */
  id: string;
  /** Hunk keys (`CombineHunk.key`) to keep from it. */
  hunks: string[];
}

/** Two ticked hunks from different options that touch the same lines of the same file. */
export interface CombineConflict {
  file: string;
  /** `[optionId, hunkKey]` of each side. */
  a: [string, string];
  b: [string, string];
  /** e.g. "B and C both change src/App.tsx lines 7–9". */
  message: string;
}

export class CombineError extends Error {
  override name = "CombineError";
}

const HUNK_HEAD = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/;

function hunkLabel(text: string): string {
  const lines = text.split("\n").slice(1);
  const pick = lines.find((l) => l.startsWith("+") && l.slice(1).trim()) ?? lines.find((l) => l.startsWith("-") && l.slice(1).trim());
  const s = pick ? `${pick[0] === "+" ? "" : "remove: "}${pick.slice(1).trim()}` : "change";
  return s.length > 90 ? `${s.slice(0, 89)}…` : s;
}

/** Split one option's diffs into hunks, in file order. A file without a usable diff is one whole-file hunk. */
export function optionHunks(v: Pick<CombineSource, "diffs" | "changedFiles">): CombineHunk[] {
  const out: CombineHunk[] = [];
  const seen = new Set<string>();
  for (const d of v.diffs ?? []) {
    seen.add(d.file);
    const parts = d.diff ? d.diff.split(/^(?=@@ )/m).filter((p) => HUNK_HEAD.test(p)) : [];
    if (parts.length === 0) {
      out.push({ key: `${d.file}#all`, file: d.file, text: "", label: d.binary ? "binary file changed" : `file ${d.status}` });
      continue;
    }
    parts.forEach((text, i) => {
      const m = HUNK_HEAD.exec(text)!;
      const start = Number(m[1]);
      const len = m[2] === undefined ? 1 : Number(m[2]);
      out.push({
        key: `${d.file}#${i}`,
        file: d.file,
        text: text.replace(/\n$/, ""),
        oldStart: start,
        oldEnd: start + Math.max(len, 1) - 1,
        label: hunkLabel(text),
      });
    });
  }
  for (const f of v.changedFiles ?? []) {
    if (!seen.has(f)) out.push({ key: `${f}#all`, file: f, text: "", label: "file changed" });
  }
  return out;
}

function L(letter: string): string {
  return letter.toUpperCase();
}

/** The new version's name: "Mix of 2 and 3". People see the versions by number, a is 1. */
export function combinedLabel(letters: string[]): string {
  const numbers = [...new Set(letters.map(L))].sort().map((l) => l.charCodeAt(0) - 64);
  return `Mix of ${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;
}

interface Picked {
  v: CombineSource;
  hunks: CombineHunk[];
}

/** Resolve picks to options and hunks; unknown ids/keys and empty picks are errors. */
function resolvePicks(options: CombineSource[], picks: CombinePick[]): Picked[] {
  const out: Picked[] = [];
  for (const p of picks) {
    const v = options.find((o) => o.id === p.id);
    if (!v) throw new CombineError(`No live option "${p.id}"`);
    if (out.some((x) => x.v.id === v.id)) throw new CombineError(`Option ${L(v.letter)} is listed twice`);
    const all = optionHunks(v);
    const keys = new Set(p.hunks);
    const hunks = all.filter((h) => keys.has(h.key));
    const unknown = [...keys].filter((k) => !all.some((h) => h.key === k));
    if (unknown.length) throw new CombineError(`Option ${L(v.letter)} has no change "${unknown[0]}"`);
    if (hunks.length) out.push({ v, hunks });
  }
  if (out.length < 2) throw new CombineError("Tick changes from at least two options to combine");
  return out;
}

/**
 * Ticked hunks from different options that change the same lines of the same file (old-side
 * ranges overlap), or the same file as a whole. Unknown ids/keys are ignored here.
 */
export function combineConflicts(options: CombineSource[], picks: CombinePick[]): CombineConflict[] {
  const ticked: { v: CombineSource; h: CombineHunk }[] = [];
  for (const p of picks) {
    const v = options.find((o) => o.id === p.id);
    if (!v) continue;
    const keys = new Set(p.hunks);
    for (const h of optionHunks(v)) if (keys.has(h.key)) ticked.push({ v, h });
  }
  const out: CombineConflict[] = [];
  for (let i = 0; i < ticked.length; i++) {
    for (let j = i + 1; j < ticked.length; j++) {
      const x = ticked[i]!;
      const y = ticked[j]!;
      if (x.v.id === y.v.id || x.h.file !== y.h.file) continue;
      const whole = x.h.oldStart === undefined || y.h.oldStart === undefined;
      const overlap = whole || (x.h.oldStart! <= y.h.oldEnd! && y.h.oldStart! <= x.h.oldEnd!);
      if (!overlap) continue;
      const where = whole
        ? x.h.file
        : `${x.h.file} line${Math.max(x.h.oldStart!, y.h.oldStart!) === Math.min(x.h.oldEnd!, y.h.oldEnd!) ? "" : "s"} ${rangeText(
            Math.max(x.h.oldStart!, y.h.oldStart!),
            Math.min(x.h.oldEnd!, y.h.oldEnd!),
          )}`;
      out.push({
        file: x.h.file,
        a: [x.v.id, x.h.key],
        b: [y.v.id, y.h.key],
        message: `${L(x.v.letter)} and ${L(y.v.letter)} both change ${where}`,
      });
    }
  }
  return out;
}

function rangeText(a: number, b: number): string {
  return a === b ? `${a}` : `${a}–${b}`;
}

export interface CombineInstructionInput {
  /** The designer's prompt that made the options. */
  prompt: string;
  options: CombineSource[];
  picks: CombinePick[];
  /** The designer's note ("keep B's spacing"). */
  note?: string;
}

/**
 * The agent instruction for a combined option: the original request, then per option only the
 * ticked hunks (labelled "From option B"), the conflicts (the sheet flags them before running;
 * the agent is told to merge them, following the note where they clash), then the note.
 * Throws `CombineError` for fewer than two options with ticked changes or unknown ids/keys.
 */
export function combineInstruction(input: CombineInstructionInput): {
  prompt: string;
  label: string;
  letters: string[];
  changes: string[];
  conflicts: CombineConflict[];
} {
  const picked = resolvePicks(input.options, input.picks);
  const conflicts = combineConflicts(input.options, input.picks);
  const letters = picked.map((p) => p.v.letter);
  const label = combinedLabel(letters);
  const changes: string[] = [];
  const parts = [
    `The designer asked: "${input.prompt.trim()}". Several options were made; now build ONE option that combines the parts listed below.`,
    "Apply exactly these changes (shown as diffs against the current code) and nothing else from those options. Keep them working together.",
  ];
  for (const p of picked) {
    const head = p.v.headline || p.v.summary;
    parts.push(`\n### From option ${L(p.v.letter)}${head ? ` (${head.split("\n")[0]})` : ""}`);
    for (const h of p.hunks) {
      changes.push(`${L(p.v.letter)}: ${h.file}: ${h.label}`);
      parts.push(h.text ? `File ${h.file}:\n\`\`\`diff\n${h.text}\n\`\`\`` : `File ${h.file}: take option ${L(p.v.letter)}'s version (${h.label}).`);
    }
  }
  if (conflicts.length) {
    parts.push(
      "\n### Overlapping changes",
      ...conflicts.map((c) => `- ${c.message}.`),
      "Merge these so both intents show (e.g. one option's colour with the other's weight). Where they truly clash, follow the designer's note; without one, prefer the option listed first.",
    );
  }
  const note = input.note?.trim();
  if (note) parts.push(`\nDesigner's note: ${note}`);
  return { prompt: parts.join("\n"), label, letters, changes, conflicts };
}
