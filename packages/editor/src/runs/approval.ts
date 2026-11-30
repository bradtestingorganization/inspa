/**
 * RN-5 the approval card's words (#610, master doc › Canvas screens › E11 Runs): a run over the designer's ask-first
 * rules (#142; with Visual only on, a change to behaviour, #239) does not land. Its step is held, and the card asks:
 * "Step 3 changes behaviour · Sort overdue invoices first, in useInvoices.ts. · Visual only is on. · Allow step 3 ·
 * See the change · Skip it". No git words (Decisions 29 Nov): the held step's ref is never shown.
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

/** The step the card names: "Step 3", or "This step" when the run has no plan. */
function stepName(a: Approval, lower = false): string {
  if (a.step) return `${lower ? "step" : "Step"} ${a.step}`;
  return lower ? "this step" : "This step";
}

/**
 * The card's title, from the reason that matters most: behaviour, a locked element, a new package, many files. A
 * draft file's card (`simple`, SY-3) asks in plain words with no step: "Is it OK if it also changes how this works?"
 * (E11 RN-5, Simple). The board's example names the behaviour ("how sorting works"); the hold carries no such word,
 * so the agent's own sentence under the title says what.
 */
export function approvalTitle(a: Approval, simple = false): string {
  if (simple) {
    if (a.reasons.includes("behaviour")) return "Is it OK if it also changes how this works?";
    if (a.reasons.includes("locked")) return "Is it OK if it changes a locked element?";
    if (a.reasons.includes("dependency")) return "Is it OK if it adds something new to the project?";
    return "Is it OK if it changes this many places?";
  }
  const s = stepName(a);
  if (a.reasons.includes("behaviour")) return `${s} changes behaviour`;
  if (a.reasons.includes("locked")) return `${s} changes a locked element`;
  if (a.reasons.includes("dependency")) {
    const d = a.dependencies ?? [];
    return d.length === 1 ? `${s} adds ${d[0]}` : `${s} adds new packages`;
  }
  const n = a.files?.length;
  return n ? `${s} changes ${n} files` : `${s} changes more files than you allow`;
}

/** The held change in a sentence: the first paragraph of the summary, which is the agent's own words. */
export function approvalSummary(a: Approval): string | null {
  const first = a.summary?.split(/\n\s*\n/)[0]?.trim();
  return first ? first : null;
}

/** The rule that held it, one line. */
export function approvalRule(a: Approval): string {
  if (a.reasons.includes("behaviour")) return "Visual only is on.";
  if (a.reasons.includes("locked")) return "Locked elements ask first.";
  if (a.reasons.includes("dependency")) return "New packages ask first.";
  return typeof a.maxFiles === "number" ? `More than ${a.maxFiles} files ask first.` : "Your rules ask first.";
}

/** The primary button: "Allow step 3", or "Allow it" (always on a draft file, which names no step, SY-3). */
export function allowLabel(a: Approval, simple = false): string {
  return a.step && !simple ? `Allow step ${a.step}` : "Allow it";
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

/** RN-5's pinned card (Pins.tsx): its width and its gap to the element (CSS px, screen space). */
export const PIN_W = 300;
export const PIN_GAP = 12;

/** Where a pinned card goes for an element box on screen: right of it, else left of it, kept inside the layer. */
export function pinPlace(box: { x: number; y: number; width: number }, layer: { width: number; height: number }): { x: number; y: number } {
  const right = box.x + box.width + PIN_GAP;
  const x = right + PIN_W <= layer.width - PIN_GAP ? right : Math.max(PIN_GAP, box.x - PIN_GAP - PIN_W);
  return { x, y: Math.max(PIN_GAP, Math.min(box.y, layer.height - PIN_GAP - 120)) };
}
