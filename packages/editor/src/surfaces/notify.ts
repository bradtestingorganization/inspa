/**
 * System notifications (master doc › E12 Surfaces, SF-9): a native notification when a run lands or needs you while
 * inspa is in the background; clicking it returns to the exact place (the landed turn in History and changes, or the
 * run's card in the tray). It goes through the host's `notify` command, so the editor never touches the desktop shell;
 * a browser host without one falls back to the web Notification API.
 *
 * Not here: mentions are Cloud (Decisions 30 Nov, Cloud code: comments live there), and the Cloud bundle can call the
 * same host command. "A PR opens" ({@link prNote}) is said only to people with "I ship code" on (No git words,
 * Decisions 29 Nov): the hand-off sheet sends it when its pull request opens while inspa is in the background.
 */
import { landedText } from "../history/LandedToast.js";
import { newlyLanded } from "../runs/landed.js";
import { needsYou, type Run } from "../runs/store.js";

/** Where a click on the notification goes back to. */
export type NoteTarget = { kind: "landed"; runId: string } | { kind: "needs"; runId: string };

export interface SystemNote {
  title: string;
  body: string;
  /** One notification per event: the OS replaces one with the same tag instead of stacking a second. */
  tag: string;
  to: NoteTarget;
}

/** What a host's `notify` command is given; `onClick` brings the window forward and returns to the place. */
export type NotifyCommand = (note: { title: string; body: string; tag: string }, onClick: () => void) => void;

/** The prompt cut to a line, as the toast says it. */
function line(prompt: string): string {
  const p = prompt.trim().replace(/\s+/g, " ");
  return p.length > 48 ? `${p.slice(0, 47)}…` : p || "The run";
}

/** What the agent waits on, in a few words: its question, a pick, a plan, an approval or a clash. */
function needsWhat(r: Run): string {
  if (r.question) return r.question.text;
  if (r.options && !r.options.picked) return "Pick one of the options";
  if (r.plan) return "Its plan is ready to run";
  if (r.state === "conflict") return "Two changes clashed on one element";
  return "Waiting for your approval";
}

/**
 * The notifications a change of the runs calls for: each run that just landed, and each run that just started
 * needing you (it didn't on the previous read). Pure, so it is tested without a window.
 */
export function runNotes(runs: readonly Run[], prev: readonly Run[]): SystemNote[] {
  const out: SystemNote[] = [];
  for (const r of newlyLanded(runs, prev)) {
    out.push({ title: landedText(r.prompt), body: "See changes", tag: `inspa-landed-${r.id}`, to: { kind: "landed", runId: r.id } });
  }
  const before = new Map(prev.map((r) => [r.id, r]));
  for (const r of runs) {
    if (r.state === "landed" || r.state === "failed" || r.state === "stopped") continue;
    const was = before.get(r.id);
    if (!needsYou(r) || (was && needsYou(was))) continue;
    out.push({ title: `${line(r.prompt)} needs you`, body: needsWhat(r), tag: `inspa-needs-${r.id}`, to: { kind: "needs", runId: r.id } });
  }
  return out;
}

/**
 * SF-9 "a PR opens": the note for a hand-off that opened a pull request, only for people with "I ship code" on (No git
 * words, Decisions 29 Nov). Everyone else gets none: "Sent to dev" is their own click, not news. Null when nothing
 * opened (a zip, or no link back).
 */
export function prNote(result: { text: string; url?: string }, kind: "pr" | "zip", ship: boolean): { title: string; body: string; tag: string } | null {
  // Only a real pull request's link: a compare page ("one more click opens the request") or manual steps opened none.
  if (!ship || kind !== "pr" || !result.url || !/\/pulls?\/\d+/.test(result.url)) return null;
  return { title: "Pull request opened", body: result.text, tag: `inspa-pr-${result.url}` };
}

/** inspa is in the background: its window is hidden or another app has the focus. */
export function inBackground(doc: Pick<Document, "hidden" | "hasFocus"> = document): boolean {
  return doc.hidden || !doc.hasFocus();
}

/** The web Notification API, for a browser host with no `notify` command; nothing when it is missing or not allowed. */
export const browserNotify: NotifyCommand = (note, onClick) => {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const n = new Notification(note.title, { body: note.body, tag: note.tag });
    n.onclick = () => {
      window.focus();
      n.close();
      onClick();
    };
  } catch {
    // A browser that can't notify here: the window's own toast and pill still say it.
  }
};
