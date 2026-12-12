/**
 * RN-10 the failure card's words (#610, master doc › Canvas screens › E11 Runs, RN-10: "The step is held back; the
 * session never moves onto broken code. Fix it, Undo the step, or Retry from the last good step."). Pure, so the
 * card and its tests read the same lines. No git words (Decisions 29 Nov).
 *
 * What a failure carries today is what `POST /api/edit`'s `error` line carries: the message, a one-line fix for an
 * agent that couldn't run (`hint`), and the files the agent had changed before it stopped (`files`). The engine's
 * run events (#443) add the step that broke; until then the card names no step. A draft file's run tries one fix by
 * itself first (the server's `oneFix`, #443; the host asks with `asksOneFix`), and the card says so.
 */
import type { Run } from "./store.js";

/** The longest error line drawn on the card; See error shows the whole message. */
export const ERROR_LINE_MAX = 160;

/**
 * The card's title: "This step didn't land". A run's `step` is how far along it is (plan, edit, check, land; V3-09
 * RN-3), not a History step, so the title never numbers it ("Step 2 didn't land" would read as History step 2).
 */
export function failureTitle(): string {
  return "This step didn't land";
}

/** The error's first line, cut to {@link ERROR_LINE_MAX}: the card's mono line. */
export function errorLine(error: string | undefined): string {
  const first = (error ?? "").split("\n").find((l) => l.trim()) ?? "";
  const line = first.trim();
  return line.length > ERROR_LINE_MAX ? `${line.slice(0, ERROR_LINE_MAX - 1)}…` : line;
}

/** Just the file names, for the card's line ("InvoiceTable.tsx"). */
function base(f: string): string {
  return f.split("/").pop() || f;
}

/**
 * Where the session is after the failure. Nothing changed: still on the last good step. Files the agent changed
 * before it stopped are named, so the designer knows the session is not back yet (Undo the step puts them back).
 */
export function failureWhere(r: Pick<Run, "left">, simple = false): string {
  const left = r.left ?? [];
  if (!left.length) return "Nothing changed. You're still on the last good step.";
  // A draft file's cards name no file (SY-3).
  if (simple) return "It changed part of the page before it stopped.";
  const names = left.slice(0, 2).map(base).join(", ");
  const more = left.length > 2 ? ` and ${left.length - 2} more` : "";
  return `It changed ${names}${more} before it stopped.`;
}

/** A draft file's run that failed again after the agent's own one fix (E11 RN-10 Simple): one plain sentence. */
export const TRIED_FIX_LINE = "It tried one fix by itself, and that didn't work either.";

/** What a run says while the agent tries its one fix (the card's activity line). */
export const TRYING_FIX = "Trying one fix…";

/** The card's line about the agent's own fix, or null when it didn't try one. */
export function triedFixLine(r: Pick<Run, "triedFix">): string | null {
  return r.triedFix ? TRIED_FIX_LINE : null;
}

/** Fix it: a new run on the same element with the error attached (RN-10, "Fix it, with the error attached"). */
export function fixPrompt(r: Pick<Run, "prompt" | "error">): string {
  const line = errorLine(r.error);
  return line ? `Fix this error from "${r.prompt}": ${line}` : `Fix what went wrong in "${r.prompt}"`;
}
