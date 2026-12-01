/**
 * Deciding between options (master doc › V3-08 Composer, "Deciding between three options", MO-CM-12..15; T-CM-05): the
 * composer's third shape, the decide strip. 1, 2, 3 and ← → preview an option, ↵ picks it, Esc keeps all; a pick sends
 * the others to explore drafts with their metrics, and undo brings the original and all three back. Pure; the strip
 * (DecideStrip.tsx) draws it and the runs host does the pick.
 */

/** One option as the strip shows it (RN-13 metrics: on-system share, files changed, findings). */
export interface DecideOption {
  id: string;
  letter: string;
  headline?: string;
  onSystem?: number;
  files?: number;
  findings?: number;
  failed?: string;
}

export interface DecideState {
  /** The option the camera and the ring are on. */
  previewed: string;
}

export type DecideAction = "preview" | "pick" | "keep" | null;

const usable = (options: readonly DecideOption[]) => options.filter((o) => !o.failed);

/** The strip opens previewing the first option that finished. */
export function decideStart(options: readonly DecideOption[]): DecideState {
  return { previewed: usable(options)[0]?.id ?? options[0]?.id ?? "" };
}

/** What a key does while deciding: 1/2/3 (by letter order) and ← → preview, ↵ picks, Esc keeps all. */
export function decideKey(state: DecideState, options: readonly DecideOption[], key: string): { state: DecideState; action: DecideAction } {
  if (key === "Enter") return { state, action: "pick" };
  if (key === "Escape") return { state, action: "keep" };
  if (/^[1-9]$/.test(key)) {
    const o = options[Number(key) - 1];
    return o && !o.failed ? { state: { previewed: o.id }, action: "preview" } : { state, action: null };
  }
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const list = usable(options);
    const i = list.findIndex((o) => o.id === state.previewed);
    const next = list[Math.max(0, Math.min(list.length - 1, i + (key === "ArrowRight" ? 1 : -1)))];
    return next && next.id !== state.previewed ? { state: { previewed: next.id }, action: "preview" } : { state, action: null };
  }
  return { state, action: null };
}

export interface PickOutcome {
  winner: DecideOption | null;
  /** The options kept as explore drafts, with their metrics. */
  explore: DecideOption[];
  /** The polite announcement and toast. */
  toast: string;
  /** What undo restores. */
  before: { options: readonly DecideOption[]; previewed: string };
}

/** A pick (`id`), or keep all (null): the winner and the explore drafts. */
export function pickOutcome(options: readonly DecideOption[], id: string | null): PickOutcome {
  const winner = id ? (options.find((o) => o.id === id) ?? null) : null;
  const explore = options.filter((o) => o !== winner && !o.failed);
  const n = explore.length;
  const toast = winner ? `Picked ${winner.letter}. ${n} kept as explore drafts.` : `Kept ${n} as explore drafts.`;
  return { winner, explore, toast, before: { options, previewed: id ?? decideStart(options).previewed } };
}

/** ⌘Z after a pick: the original and all the options again, previewing the one that was picked. */
export function undoPick(out: PickOutcome): { options: readonly DecideOption[]; previewed: string } {
  return out.before;
}

/** The option card's metrics line (RN-13): "100% on-system · 3 files · 1 finding". */
export function metricsText(o: DecideOption): string {
  const parts: string[] = [];
  if (o.onSystem !== undefined) parts.push(`${Math.round(o.onSystem * 100)}% on-system`);
  if (o.files !== undefined) parts.push(`${o.files} ${o.files === 1 ? "file" : "files"}`);
  if (o.findings) parts.push(`${o.findings} ${o.findings === 1 ? "finding" : "findings"}`);
  return parts.join(" · ");
}
