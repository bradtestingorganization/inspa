/**
 * The link that opens one of inspa's issue forms (.github/ISSUE_TEMPLATE) pre-filled from a feedback or crash report
 * (#1531, FB-3; master doc › PM-Specs-FB). The reference for the link inspa builds (FB-1 #1506 in packages/cli,
 * FB-2 #1535 in the editor): the field ids below are the forms' ids, and the forms' own `labels:` apply `from-app`
 * (a `labels=` query parameter is ignored for people without triage rights, so it is not sent).
 *
 * URL length guard: GitHub and browsers refuse very long links. When the link would pass {@link MAX_ISSUE_URL}, the
 * diagnostics are left out of it, the `doctor` field says to paste them, and `clipboard` holds the full diagnostics for
 * inspa to put on the clipboard on the person's click. Every other field stays. Pure; nothing here makes a network call.
 */

export const ISSUE_REPO = "https://github.com/bradtestingorganization/inspa";

/** The form each kind of report opens (file names in .github/ISSUE_TEMPLATE). */
export const TEMPLATES = { crash: "bug-from-app.yml", bug: "bug-from-app.yml", feedback: "feedback.yml" };

/** The form fields inspa fills, by id, in both forms. `title` is the issue's own title. */
export const FORM_FIELDS = ["body", "area", "version", "os", "framework", "doctor"];

/** The `area` dropdown's options in both forms (a value outside these is not sent). */
export const AREAS = [
  "Not sure",
  "Canvas and editor",
  "Agent and runs",
  "Starting inspa or connecting to my app",
  "Drafts",
  "Design system and components",
  "Install, update and the desktop app",
];

/** Longest link handed to the browser: about 8 KB is safe for GitHub and every browser. */
export const MAX_ISSUE_URL = 8000;

/** What the `doctor` field says when the diagnostics did not fit in the link. */
export const PASTE_HERE = "inspa put the diagnostics on your clipboard (too long for a link). Paste them here.";

/**
 * @param {{ kind?: "crash" | "bug" | "feedback", title?: string, body?: string, area?: string, version?: string,
 *   os?: string, framework?: string | null, doctor?: string }} report  Already redacted (FB-1) and seen by the person.
 * @returns {{ url: string, clipboard: string | null }}  `clipboard` is the diagnostics to copy when they were left out.
 */
export function issueFormUrl(report, { repo = ISSUE_REPO, maxLength = MAX_ISSUE_URL } = {}) {
  const template = TEMPLATES[report.kind ?? "feedback"] ?? TEMPLATES.feedback;
  const fields = { template, title: report.title ?? "" };
  for (const id of FORM_FIELDS) {
    const value = report[id];
    if (value == null || value === "") continue;
    if (id === "area" && !AREAS.includes(value)) continue;
    fields[id] = String(value);
  }
  const make = (f) => `${repo}/issues/new?${new URLSearchParams(f).toString()}`;
  const url = make(fields);
  if (url.length <= maxLength || !fields.doctor) return { url, clipboard: null };
  const clipboard = fields.doctor;
  const short = make({ ...fields, doctor: PASTE_HERE });
  if (short.length <= maxLength) return { url: short, clipboard };
  // Still too long without the diagnostics: cut the person's text from the end and say so.
  const note = "\n\n(cut to fit a link)";
  const body = fields.body ?? "";
  let lo = 0;
  let hi = body.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (make({ ...fields, doctor: PASTE_HERE, body: body.slice(0, mid) + note }).length <= maxLength) lo = mid;
    else hi = mid - 1;
  }
  return { url: make({ ...fields, doctor: PASTE_HERE, body: body.slice(0, lo) + note }), clipboard };
}
