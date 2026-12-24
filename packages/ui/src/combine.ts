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
