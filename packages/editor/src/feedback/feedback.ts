/**
 * Send feedback and crash reports (FB-2, #1535; master doc › PM-Specs-FB). The daemon (FB-1, cli `routes/feedback.ts`)
 * builds the redacted text; this is the editor's half: what the sheet shows and sends, and the person's crash-report
 * choice (Settings › Privacy: Ask or Never). Nothing here makes a network call: the only way a report leaves the
 * machine is the browser tab the person opens with Open in GitHub.
 */

/** A report as the daemon builds it (`GET /api/feedback`, `GET /api/feedback/crash`), already redacted. */
export interface FeedbackReportView {
  title: string;
  body: string;
  url: string;
}

/** Settings › Privacy › Crash reports. Ask (the default) offers a toast after a crash; Never offers nothing. */
export type CrashReportsChoice = "ask" | "never";

const KEY = "inspa.editor.crashReports";

export function readCrashReports(): CrashReportsChoice {
  try {
    return localStorage.getItem(KEY) === "never" ? "never" : "ask";
  } catch {
    return "ask";
  }
}

export function writeCrashReports(choice: CrashReportsChoice): void {
  try {
    if (choice === "never") localStorage.setItem(KEY, "never");
    else localStorage.removeItem(KEY);
  } catch {
    // Blocked storage: the choice holds for this window only.
  }
}

export const DOING_HEADING = "### What I was doing";
/** The daemon's placeholder under {@link DOING_HEADING} when the person has not said yet. */
const PLACEHOLDER = /^<what you were doing[^>]*>$/;

/** The diagnostics part of a report: everything after the "What I was doing" section (setup, stack, doctor). */
export function diagnosticsOf(body: string): string {
  const at = body.indexOf(DOING_HEADING);
  if (at < 0) return body.trim();
  const next = body.indexOf("\n### ", at + DOING_HEADING.length);
  return next < 0 ? "" : body.slice(next + 1).trim();
}

/** What the person typed under "What I was doing" in a report the daemon already filled (a crash's empty placeholder is ""). */
export function doingOf(body: string): string {
  const at = body.indexOf(DOING_HEADING);
  if (at < 0) return "";
  const start = at + DOING_HEADING.length;
  const next = body.indexOf("\n### ", start);
  const text = body.slice(start, next < 0 ? undefined : next).trim();
  return PLACEHOLDER.test(text) ? "" : text;
}

/**
 * The issue the sheet sends: the person's words under "What I was doing", then the diagnostics as they left them
 * (edited or not) when `include` is on. The title is the crash's, or the first line of what happened.
 */
export function composeFeedback(
  kind: "feedback" | "crash",
  report: Pick<FeedbackReportView, "title">,
  doing: string,
  diagnostics: string,
  include: boolean,
): { title: string; body: string } {
  const said = doing.trim();
  const first = said.split("\n")[0]!.slice(0, 80);
  const title = kind === "crash" ? report.title : `Feedback: ${first || "from the editor"}`;
  const parts = [DOING_HEADING, said || "(nothing written)"];
  if (include && diagnostics.trim()) parts.push("", diagnostics.trim());
  return { title, body: parts.join("\n") };
}

/** The crash toast's words (PM-Specs-FB: "inspa hit a problem · Send report"). */
export const CRASH_TOAST = "inspa hit a problem";
export const CRASH_TOAST_ACTION = "Send report";

/**
 * What the sheet opens on, set by the entry point and read once by the sheet: a crash's report (the toast's Send
 * report), or words to start "What happened" with (a crashed frame's error, inspa gone). Nothing: plain Send feedback.
 */
export interface FeedbackStart {
  crash?: FeedbackReportView;
  doing?: string;
}
let pending: FeedbackStart = {};
export function setFeedbackStart(start: FeedbackStart): void {
  pending = start;
}
export function takeFeedbackStart(): FeedbackStart {
  const r = pending;
  pending = {};
  return r;
}

/**
 * After a crash (FB-2): asks the daemon once for a crash to offer and, with Ask, shows the toast whose Send report
 * opens the sheet on it. With Never it does not even ask. Never sends anything.
 */
export async function offerCrash(
  load: (() => Promise<FeedbackReportView | null>) | undefined,
  show: (text: string, action: { label: string; run: () => void }) => void,
  openSheet: (start: FeedbackStart) => void,
  choice: CrashReportsChoice = readCrashReports(),
): Promise<boolean> {
  if (choice === "never" || !load) return false;
  let crash: FeedbackReportView | null;
  try {
    crash = await load();
  } catch {
    return false;
  }
  if (!crash) return false;
  const report = crash;
  show(CRASH_TOAST, { label: CRASH_TOAST_ACTION, run: () => openSheet({ crash: report }) });
  return true;
}

/** What a crashed frame puts in "What happened": the same words from its card's Send report and from the toast. */
export function frameCrashDoing(name: string, message: string): string {
  return `The screen ${name} crashed: ${message}`;
}

/** The part of a frame's facts a frame crash offer reads (`FrameFacts` in ../frames/facts.ts). */
export interface FrameCrashFact {
  status: { kind: string; message?: string };
  fix?: "trying" | "tried";
}

/**
 * Frame crashes to offer (FB-2): each frame whose status turned crashed, once per frame and message (`offered` keeps the
 * keys and is updated). A draft frame the agent is still trying its one fix on (FR-8) waits until that fix is done.
 * Pure: the caller shows the toast.
 */
export function frameCrashesToOffer(
  frames: Readonly<Record<string, FrameCrashFact>>,
  nameOf: (id: string) => string,
  offered: Set<string>,
): FeedbackStart[] {
  const out: FeedbackStart[] = [];
  for (const [id, f] of Object.entries(frames)) {
    if (f.status.kind !== "crashed" || f.fix === "trying") continue;
    const message = f.status.message ?? "";
    const key = `${id}\n${message}`;
    if (offered.has(key)) continue;
    offered.add(key);
    out.push({ doing: frameCrashDoing(nameOf(id), message) });
  }
  return out;
}

/**
 * What Open in GitHub did (the host's `openFeedback`): `copied` when the diagnostics were too long for a link, so the
 * form's diagnostics box says "paste here" and inspa put them on the clipboard on the click (FB-3's length guard).
 */
export interface FeedbackOpened {
  copied?: boolean;
}

/** The sheet's line after a long report: the form asks for a paste, and this says where the text is. */
export const PASTE_LINE = "The diagnostics were too long for a link, so inspa put them on your clipboard. Paste them into the form's diagnostics box.";
