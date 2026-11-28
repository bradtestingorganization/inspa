/**
 * A failed dev server start, said plainly (#1447): what happened, why, and the one thing that fixes it.
 *
 *   const report = explainStartFailure(error, project);   // error: DevServerStartError from ./start.ts
 *   report.headline   // the command and how it ended ("`pnpm run dev` exited (code 1) before ...")
 *   report.what; report.why; report.fix; report.fixCommand
 *   report.evidence   // the few output lines it rests on (the last 20 when the cause is not recognised)
 *   report.lastError  // the last error the output holds, whatever the diagnosis says
 *   formatStartFailure(report)   // headline, "What happened:", "Why:", "Fix:", the evidence, the last error
 *
 * The last error is always printed (when the evidence does not already hold it): a diagnosis is read
 * from the output and can be wrong, and a wrong one must never hide the line that really ended the server.
 *
 * The cause comes from `diagnoseStartFailure` (../diagnose, #1446), which reads the captured output and
 * a few project files. Its texts and lines went through the one redactor (../diagnose/redact.ts): no
 * value of an env file, no secret of the environment, no token. Three cases are worded here, since
 * they are about the start and not about the output:
 * - the command could not be run at all (`spawn-failed`: the package manager is not installed);
 * - the timeout passed while the server was listening on a port (`error.listening`): it is up, Inspa
 *   could not tell, and `--url` with that address is the fix;
 * - the timeout passed with no recognisable cause in the output.
 *
 * `ConnectError.failure` (./connect.ts) carries the report, so `inspa` prints it and `inspa doctor`
 * shows the same words in its checklist.
 */
import type { DetectedProject } from "../detect/index.js";
import { diagnoseStartFailure, nodeProjectFiles, type ProjectFiles, type StartFailureKind } from "../diagnose/index.js";
import type { DevServerStartError } from "./start.js";

export interface StartFailureReport {
  /** The cause: a `diagnoseStartFailure` kind, or one of the three worded here. */
  kind: StartFailureKind | "not-runnable" | "listening-not-recognised" | "timeout";
  /** One line: the command and how it ended. */
  headline: string;
  what: string;
  why: string;
  fix: string;
  /** The single command of the fix, when there is one. */
  fixCommand: string | null;
  /** Output lines, as secondary evidence. Env values are already redacted. */
  evidence: string[];
  /** True when `evidence` is the end of the output and not the lines a cause was read from. */
  evidenceIsTail: boolean;
  /** The last error the output holds (redacted like `evidence`). Empty when the server printed nothing. */
  lastError: string[];
}

/** How many evidence lines are printed, and how long one may be. */
export const EVIDENCE_LINES = 20;
const EVIDENCE_WIDTH = 300;

/** A local address the server printed whose port is `port`, e.g. from "listening on http://localhost:4000". */
function printedUrl(output: string, port: number): string | null {
  for (const m of output.matchAll(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d+)/g)) {
    if (Number(m[1]) === port) return m[0].replace(/\/\/(0\.0\.0\.0|\[::\])/, "//localhost");
  }
  return null;
}

/** Say why the start failed. `files` defaults to the project folder on disk. Never throws. */
export function explainStartFailure(
  error: DevServerStartError,
  project: Pick<DetectedProject, "dir" | "port" | "packageManager">,
  files: ProjectFiles = nodeProjectFiles(project.dir),
  /** The environment the server ran with, for redaction. Default: `process.env`. */
  env?: Record<string, string | undefined>,
): StartFailureReport {
  const headline = (error.message.split("\n")[0] ?? "").trim();
  const command = error.command ?? `${project.packageManager} run dev`;

  if (error.code === "spawn-failed") {
    const tool = command.split(" ")[0] ?? project.packageManager;
    const missing = /ENOENT/.test(error.message);
    return {
      kind: "not-runnable",
      headline,
      what: `Inspa could not run \`${command}\`, the command that starts this project.`,
      why: missing ? `\`${tool}\` is not installed on this computer, or this terminal cannot find it.` : headline,
      fix: `Install ${tool}, open a new terminal window, then start again. Or start your dev server yourself and pass its address: \`inspa --url http://localhost:${project.port ?? 3000}\`.`,
      fixCommand: null,
      evidence: [],
      evidenceIsTail: false,
      lastError: [],
    };
  }

  const diagnosis = diagnoseStartFailure({ output: error.output, exitCode: error.exitCode, files, ...(env ? { env } : {}) });

  if (error.code === "timeout") {
    const port = error.listening[0];
    if (port !== undefined) {
      const url = printedUrl(error.output, port) ?? `http://localhost:${port}`;
      const others = error.listening.length > 1 ? ` (and on ${error.listening.slice(1).join(", ")})` : "";
      return {
        kind: "listening-not-recognised",
        headline,
        what: `Your dev server started and is listening on port ${port}${others}, but Inspa could not tell that it was ready.`,
        why: `\`${command}\` printed no "ready" line that Inspa recognises, and Inspa did not find this project's page on the ports it expected.`,
        fix: `Start your dev server yourself (\`${command}\`), then give Inspa its address: \`inspa --url ${url}\`.`,
        fixCommand: `inspa --url ${url}`,
        evidence: diagnosis.kind === "unknown" ? diagnosis.evidence.slice(-5) : diagnosis.evidence,
        evidenceIsTail: diagnosis.kind === "unknown",
        lastError: diagnosis.lastError,
      };
    }
    if (diagnosis.kind === "unknown") {
      return {
        kind: "timeout",
        headline,
        what: "Your dev server did not become ready in time.",
        why: `\`${command}\` was still running, but it printed no "ready" line that Inspa recognises and Inspa found no port it was listening on.`,
        fix: `Run \`${command}\` in a terminal to see what it is waiting for. If it does start there, leave it running and give Inspa its address: \`inspa --url http://localhost:${project.port ?? 3000}\` (use the port it prints).`,
        fixCommand: null,
        evidence: diagnosis.evidence,
        evidenceIsTail: true,
        lastError: diagnosis.lastError,
      };
    }
  }

  const { kind, what, why, fix, fixCommand, evidence, lastError } = diagnosis;
  return { kind, headline, what, why, fix, fixCommand, evidence, evidenceIsTail: kind === "unknown", lastError };
}

/** The report as text: the headline, three labelled lines, then the evidence lines, indented. */
export function formatStartFailure(report: StartFailureReport): string {
  const lines = [report.headline, `What happened: ${report.what}`, `Why: ${report.why}`, `Fix: ${report.fix}`];
  const evidence = evidenceLines(report);
  if (evidence.length) {
    lines.push("", report.evidenceIsTail ? "The last lines it printed:" : "From its output:");
    lines.push(...evidence.map((l) => `  ${l}`));
  }
  const last = lastErrorLines(report);
  if (last.length) lines.push("", "The last error it printed:", ...last.map((l) => `  ${l}`));
  return lines.join("\n");
}

/** The last error as it is printed: only when the evidence lines do not already show all of it. */
export function lastErrorLines(report: Pick<StartFailureReport, "evidence" | "lastError">): string[] {
  const shown = new Set(evidenceLines(report).map((l) => l.trim()));
  const last = evidenceLines({ evidence: report.lastError });
  return last.every((l) => shown.has(l.trim())) ? [] : last;
}

/** The evidence as it is printed: no blank edges, at most `EVIDENCE_LINES` lines, long lines cut. */
export function evidenceLines(report: Pick<StartFailureReport, "evidence">): string[] {
  const lines = report.evidence.map((l) => l.replace(/\s+$/, ""));
  const kept = lines.slice(-EVIDENCE_LINES);
  while (kept.length && kept[0]!.trim() === "") kept.shift();
  return kept.map((l) => (l.length > EVIDENCE_WIDTH ? `${l.slice(0, EVIDENCE_WIDTH)}...` : l));
}
