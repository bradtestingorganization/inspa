/**
 * Combine options (#472), browser side: split an option's diffs into the hunks the Combine sheet
 * lists, and flag ticked hunks from different options that change the same lines. Mirrors
 * `packages/core/src/variants-combine.ts` (same hunk keys), which the server checks again.
 */
import type { FileDiff } from "./api.js";

export interface UiHunk {
  /** `<file>#<index>`, or `<file>#all` for a whole-file change without a diff. */
  key: string;
  file: string;
  text: string;
  oldStart?: number;
  oldEnd?: number;
  /** One line: the first added (else removed) line. */
  label: string;
}

const HUNK_HEAD = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/;

function hunkLabel(text: string): string {
  const lines = text.split("\n").slice(1);
  const pick = lines.find((l) => l.startsWith("+") && l.slice(1).trim()) ?? lines.find((l) => l.startsWith("-") && l.slice(1).trim());
  const s = pick ? `${pick[0] === "+" ? "" : "remove: "}${pick.slice(1).trim()}` : "change";
  return s.length > 90 ? `${s.slice(0, 89)}…` : s;
}

export function optionHunks(v: { diffs?: FileDiff[]; changedFiles?: string[] }): UiHunk[] {
  const out: UiHunk[] = [];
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
      out.push({ key: `${d.file}#${i}`, file: d.file, text, oldStart: start, oldEnd: start + Math.max(len, 1) - 1, label: hunkLabel(text) });
    });
  }
  for (const f of v.changedFiles ?? []) if (!seen.has(f)) out.push({ key: `${f}#all`, file: f, text: "", label: "file changed" });
  return out;
}

/** "Combined from B + C". */
export function combinedLabel(letters: string[]): string {
  return `Combined from ${[...new Set(letters.map((l) => l.toUpperCase()))].sort().join(" + ")}`;
}

export interface UiConflict {
  /** `optionId|hunkKey` of both sides. */
  keys: [string, string];
  message: string;
}

/** Ticked hunks (`optionId → keys`) from different options that overlap in the same file. */
export function findConflicts(
  options: { id: string; letter: string; hunks: UiHunk[] }[],
  ticked: Record<string, string[]>,
): UiConflict[] {
  const list = options.flatMap((o) => o.hunks.filter((h) => ticked[o.id]?.includes(h.key)).map((h) => ({ o, h })));
  const out: UiConflict[] = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const x = list[i]!;
      const y = list[j]!;
      if (x.o.id === y.o.id || x.h.file !== y.h.file) continue;
      const whole = x.h.oldStart === undefined || y.h.oldStart === undefined;
      if (!whole && !(x.h.oldStart! <= y.h.oldEnd! && y.h.oldStart! <= x.h.oldEnd!)) continue;
      const a = Math.max(x.h.oldStart ?? 0, y.h.oldStart ?? 0);
      const b = Math.min(x.h.oldEnd ?? 0, y.h.oldEnd ?? 0);
      const where = whole ? x.h.file : `${x.h.file} line${a === b ? "" : "s"} ${a === b ? a : `${a}–${b}`}`;
      out.push({
        keys: [`${x.o.id}|${x.h.key}`, `${y.o.id}|${y.h.key}`],
        message: `${x.o.letter} and ${y.o.letter} both change ${where}`,
      });
    }
  }
  return out;
}
