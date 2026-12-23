/**
 * The words of the question a held change asks: a change over the designer's ask-first rules, or one that changes how
 * something works while only looks may change, does not go in until they say so. No git words.
 */

/** Why a run waits for approval (protocol AskFirstReasonSchema). */
export type AskFirstReason = "files" | "dependency" | "locked" | "behaviour";

/** What a held run carries to its card: the edit's `done.needsApproval` (protocol NeedsApprovalSchema), without the ref. */
export interface Approval {
  kind: "approval";
  /** The held run's id, for `/api/runs/approve` and `/api/runs/reject`. */
  id: string;
  reasons: AskFirstReason[];
  maxFiles?: number;
  step?: number;
  summary?: string;
  files?: string[];
  dependencies?: string[];
  locked?: string[];
}

/** What it asks about, from the reason that matters most: how it works, a locked element, a new package, many files. */
export function approvalTitle(a: Approval): string {
  if (a.reasons.includes("behaviour")) return "This changes how it works, not only how it looks.";
  if (a.reasons.includes("locked")) return "This changes something you locked.";
  if (a.reasons.includes("dependency")) {
    const d = a.dependencies ?? [];
    return d.length === 1 ? `This adds ${d[0]} to your project.` : "This adds new packages to your project.";
  }
  const n = a.files?.length;
  return n ? `This changes ${n} ${n === 1 ? "file" : "files"}.` : "This changes more files than you allow.";
}

/** The held change in a sentence: the first paragraph of the summary, which is the agent's own words. */
export function approvalSummary(a: Approval): string | null {
  const first = a.summary?.split(/\n\s*\n/)[0]?.trim();
  return first ? first : null;
}

const REASONS: readonly AskFirstReason[] = ["files", "dependency", "locked", "behaviour"];
const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x) : undefined);

/** A `done.needsApproval` from the wire as the card's approval, or null when it isn't one. */
export function parseApproval(v: unknown): Approval | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.id !== "string" || !o.id) return null;
  const reasons = (strings(o.reasons) ?? []).filter((r): r is AskFirstReason => (REASONS as readonly string[]).includes(r));
  if (!reasons.length) return null;
  const a: Approval = { kind: "approval", id: o.id, reasons };
  if (typeof o.maxFiles === "number") a.maxFiles = o.maxFiles;
  if (typeof o.step === "number" && Number.isInteger(o.step) && o.step > 0) a.step = o.step;
  if (typeof o.summary === "string" && o.summary.trim()) a.summary = o.summary;
  for (const k of ["files", "dependencies", "locked"] as const) {
    const list = strings(o[k]);
    if (list?.length) a[k] = list;
  }
  return a;
}
