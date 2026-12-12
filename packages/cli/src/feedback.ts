/**
 * Send feedback and opt-in crash reports (#1506, FB-1). inspa runs no server of its own and sends nothing by itself:
 * this builds the text of a GitHub issue (what the person was doing, inspa's version, the OS, the framework and the
 * output of `inspa doctor`) and the `issues/new` URL that pre-fills it. The editor shows the text, the person edits it,
 * and only their click opens the URL in their browser; GitHub's form shows it again before anything is posted.
 *
 * Everything that goes in passes through the doctor's redaction (./diagnose/redact.ts: env values, keys, tokens,
 * credentials in URLs) and then {@link homeRedactor}: no path under the user's home folder leaves the machine
 * (`/Users/ana/work/app` → `~/work/app`), and the user name is taken out where it shows on its own.
 *
 * Crashes: {@link installCrashCapture} records an uncaught daemon error, redacted, in `.inspa/last-crash.json`. It is
 * offered once: {@link takeCrashToOffer} returns it the first time and marks it offered. Nothing here makes a network call.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, release, type as osType, arch } from "node:os";
import { join } from "node:path";

/** The public repo whose issue form the report pre-fills (the editor's What's new and Send feedback use it too). */
export const FEEDBACK_REPO = "https://github.com/bradtestingorganization/inspa";

/**
 * Longest issue URL we hand the browser. GitHub answers 414 for very long URLs and browsers cut them; about 8 KB is
 * safe everywhere. A longer body is cut (doctor output first) and says so.
 */
export const MAX_ISSUE_URL = 8000;

export type FeedbackKind = "feedback" | "crash";

export interface FeedbackFacts {
  kind: FeedbackKind;
  /** What the person was doing, in their words (may be empty: they fill it in the editor). */
  doing?: string;
  version: string;
  /** e.g. "Darwin 24.1.0 arm64" */
  os: string;
  /** e.g. "next 15 (app router)", or null when no app was found. */
  framework: string | null;
  /** The `inspa doctor` checklist, as printed. */
  doctor?: string;
  /** A crash's stack trace. */
  stack?: string;
  /** Where the crash happened: "daemon" or "editor". */
  where?: "daemon" | "editor";
}

export interface FeedbackReport {
  title: string;
  body: string;
  /** The `issues/new` URL that pre-fills `title` and `body`. Opened only on the person's click. */
  url: string;
}

/** Account names that are also ordinary words in output ("the user", "root folder"): their paths go, the word stays. */
const COMMON_ACCOUNT_NAMES: ReadonlySet<string> = new Set([
  "user",
  "users",
  "root",
  "admin",
  "home",
  "dev",
  "test",
  "guest",
  "app",
  "node",
  "runner",
  "ubuntu",
  "default",
  "owner",
]);

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Takes the user's home folder out of text: `/Users/ana/app` → `~/app`, `C:\Users\ana\app` → `~\app`, and also
 * `file:///Users/ana` and its URL-encoded form. The user name alone (from the home folder's last part, 3+
 * characters, not a common word such as `user` or `admin`) is replaced by `<user>` where it stands as a word, so `ana@host`
 * and `/tmp/ana-1/` do not show it.
 */
export function homeRedactor(home: string = homedir(), user?: string): (text: string) => string {
  const homes = [...new Set([home, home.replace(/\\/g, "/"), encodeURIComponent(home)].filter((h) => h && h.length > 1))].sort((a, b) => b.length - a.length);
  const name = user ?? home.split(/[\\/]/).filter(Boolean).pop() ?? "";
  const nameRe =
    name.length >= 3 && !COMMON_ACCOUNT_NAMES.has(name.toLowerCase()) ? new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(name)}(?![A-Za-z0-9])`, "gi") : null;
  return (text) => {
    let out = String(text ?? "");
    for (const h of homes) {
      const re = new RegExp(`${escapeRegExp(h)}(?=$|[\\\\/\\s"'\`:)\\]]|%2F)`, "gi");
      out = out.replace(re, "~");
    }
    if (nameRe) out = out.replace(nameRe, "<user>");
    return out;
  };
}

/** Composes the redaction steps: secrets first (they know the env values), then the home folder. */
export function feedbackRedactor(secrets: (text: string) => string, home: string = homedir(), user?: string): (text: string) => string {
  const homeOut = homeRedactor(home, user);
  return (text) => homeOut(secrets(text));
}

/** This CLI's version, from its package.json ("0.0.0" when it can't be read). */
export function inspaVersion(): string {
  try {
    return (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
  } catch {
    return "0.0.0";
  }
}

/** "Darwin 24.1.0 arm64", "Windows_NT 10.0.22631 x64". */
export function osLine(): string {
  return `${osType()} ${release()} ${arch()}`;
}

const fence = (text: string) => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const ticks = "`".repeat(longest + 1);
  return `${ticks}\n${text.replace(/\s+$/, "")}\n${ticks}`;
};

/**
 * The issue's title and body. Pure. Every free text is passed through `redact` (use {@link feedbackRedactor}); the
 * caller shows the result to the person, who may edit it before {@link issueUrl} turns it into a link.
 */
export function buildFeedback(facts: FeedbackFacts, redact: (text: string) => string): { title: string; body: string } {
  const r = (s: string | undefined | null) => (s ? redact(s) : "");
  const doing = r(facts.doing).trim();
  const firstStackLine =
    r(facts.stack)
      .split("\n")
      .find((l) => l.trim()) ?? "";
  const title =
    facts.kind === "crash"
      ? `Crash (${facts.where ?? "daemon"}): ${firstStackLine.trim().slice(0, 80) || "inspa stopped"}`
      : `Feedback: ${doing.split("\n")[0]!.slice(0, 80) || "<one line on what happened>"}`;
  const parts = [
    "### What I was doing",
    doing || "<what you were doing, what you expected, what happened>",
    "",
    "### Setup",
    `- inspa: ${r(facts.version)}`,
    `- OS: ${r(facts.os)}`,
    `- Framework: ${r(facts.framework) || "none found"}`,
  ];
  if (facts.stack) parts.push("", `### Stack trace (${facts.where ?? "daemon"})`, fence(r(facts.stack)));
  if (facts.doctor) parts.push("", "### inspa doctor", fence(r(facts.doctor)));
  parts.push("", "_Shown to me and edited before sending. Paths under my home folder, keys, tokens and env values were taken out._");
  return { title: redact(title), body: parts.join("\n") };
}

/**
 * The `issues/new` link that pre-fills `title` and `body`. When it would pass {@link MAX_ISSUE_URL}, the body is cut
 * from the end (where doctor's output is) and a line says the rest was left out. Pure.
 */
export function issueUrl(title: string, body: string, repo: string = FEEDBACK_REPO, maxLength = MAX_ISSUE_URL): string {
  const make = (b: string) => `${repo}/issues/new?${new URLSearchParams({ title, body: b, labels: "feedback" }).toString()}`;
  let url = make(body);
  if (url.length <= maxLength) return url;
  const note = "\n\n_(cut to fit a link; the rest is in `inspa doctor` on my machine)_";
  let lo = 0;
  let hi = body.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (make(body.slice(0, mid) + note).length <= maxLength) lo = mid;
    else hi = mid - 1;
  }
  url = make(body.slice(0, lo) + note);
  return url;
}

/** {@link buildFeedback} and {@link issueUrl} in one. */
export function feedbackReport(facts: FeedbackFacts, redact: (text: string) => string, repo: string = FEEDBACK_REPO): FeedbackReport {
  const { title, body } = buildFeedback(facts, redact);
  return { title, body, url: issueUrl(title, body, repo) };
}

// ---- crashes ---------------------------------------------------------------------------------------------------

export interface CrashRecord {
  /** ISO time of the crash. */
  at: string;
  where: "daemon" | "editor";
  /** The stack trace, already redacted. */
  stack: string;
  /** True once the editor or CLI has offered it; it is never offered again. */
  offered: boolean;
}

const crashFile = (root: string) => join(root, ".inspa", "last-crash.json");

/** Writes the crash, redacted, for the next start to offer once. Never throws (it runs while the process dies). */
export function recordCrash(
  root: string,
  error: unknown,
  redact: (text: string) => string,
  where: "daemon" | "editor" = "daemon",
  now: () => Date = () => new Date(),
): CrashRecord | null {
  try {
    const raw = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error);
    const record: CrashRecord = { at: now().toISOString(), where, stack: redact(raw).slice(0, 6000), offered: false };
    mkdirSync(join(root, ".inspa"), { recursive: true });
    writeFileSync(crashFile(root), `${JSON.stringify(record, null, 2)}\n`);
    return record;
  } catch {
    return null;
  }
}

/** The recorded crash if it was not offered yet, and marks it offered: a crash is offered once. Null otherwise. */
export function takeCrashToOffer(root: string): CrashRecord | null {
  try {
    const record = JSON.parse(readFileSync(crashFile(root), "utf8")) as CrashRecord;
    if (!record || typeof record.stack !== "string" || record.offered) return null;
    writeFileSync(crashFile(root), `${JSON.stringify({ ...record, offered: true }, null, 2)}\n`);
    return record;
  } catch {
    return null;
  }
}

export interface CrashCaptureProcess {
  on(event: "uncaughtException", listener: (error: unknown) => void): unknown;
  off?(event: "uncaughtException", listener: (error: unknown) => void): unknown;
  exit(code: number): never;
  stderr?: { write(text: string): unknown };
}

/**
 * On an uncaught daemon error: record it (redacted) for the editor and the next start to offer once, say where to
 * send it, and exit 1 as Node would. Nothing is sent. Returns a function that removes the handler.
 */
export function installCrashCapture(
  root: string,
  redact: (text: string) => string,
  proc: CrashCaptureProcess = process as unknown as CrashCaptureProcess,
): () => void {
  const onCrash = (error: unknown) => {
    recordCrash(root, error, redact, "daemon");
    try {
      proc.stderr?.write(
        `\ninspa stopped because of an error:\n${redact(error instanceof Error ? (error.stack ?? error.message) : String(error))}\n\n` +
          "Nothing was sent. Next time you open inspa it offers to send a report (you see the text first), or run `inspa doctor`.\n",
      );
    } finally {
      proc.exit(1);
    }
  };
  proc.on("uncaughtException", onCrash);
  return () => void proc.off?.("uncaughtException", onCrash);
}
