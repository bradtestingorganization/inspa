/**
 * Design Check findings as words (#117, #1174). The diff parsing, folding, split pairs and
 * tokenizer that used to live here moved to @inspa/editor's history/diff.ts (#880).
 */
import type { Finding } from "./api.js";

/** Findings for one file, keyed by new-file line. Paths compare with forward slashes, no `./`. */
export function findingsByLine(
  file: string,
  findings: readonly Finding[] | undefined,
): Map<number, Finding[]> {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");
  const out = new Map<number, Finding[]>();
  for (const f of findings ?? []) {
    if (norm(f.file) !== norm(file)) continue;
    out.set(f.line, [...(out.get(f.line) ?? []), f]);
  }
  return out;
}

/** True for a Next "use client" boundary finding (#1174), not an off-system value. */
export function isClientBoundary(f: Finding): boolean {
  return f.kind === "client-boundary";
}

/**
 * One warning line: `raw colour #fde68a — use --color-accent`, or for a client-boundary
 * finding its message (falling back to `needs "use client" for useState`).
 */
export function findingText(f: Finding): string {
  if (isClientBoundary(f))
    return f.message || `needs "use client" for ${f.value}`;
  if (f.kind === "rebuilt-component")
    return `rebuilt component ${f.value}${f.suggestion ? ` — use ${f.suggestion}` : ""}`;
  return `raw ${KIND_NOUN[f.kind] ?? f.kind} ${f.value}${f.suggestion ? ` — use ${f.suggestion}` : ""}`;
}

/** How each guardrail finding kind is named in the UI. */
const KIND_NOUN: Record<string, string> = {
  color: "colour",
  spacing: "spacing",
  "font-size": "font size",
  radius: "radius",
};
const KIND_COUNT: Record<string, (n: number) => string> = {
  color: (n) => `${n} colour${n === 1 ? "" : "s"}`,
  spacing: (n) => `${n} spacing`,
  "font-size": (n) => `${n} font size${n === 1 ? "" : "s"}`,
  radius: (n) => `${n} ${n === 1 ? "radius" : "radii"}`,
  "rebuilt-component": (n) => `${n} rebuilt component${n === 1 ? "" : "s"}`,
};

/** Findings counted by kind: `1 colour, 2 spacing, 1 font size, 2 radii, 1 rebuilt component, 1 other` (known kinds first). */
export function findingKinds(
  findings: readonly Pick<Finding, "kind">[],
): string {
  const parts: string[] = [];
  let other = 0;
  for (const [kind, label] of Object.entries(KIND_COUNT)) {
    const n = findings.filter((f) => f.kind === kind).length;
    if (n) parts.push(label(n));
  }
  for (const f of findings) if (!(f.kind in KIND_COUNT)) other++;
  if (other) parts.push(`${other} other`);
  return parts.join(", ");
}
