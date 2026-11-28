/**
 * What the agent did, shown under the prompt bar once an edit finishes (#113):
 * the agent's summary plus the changed files, or a one-line failure state.
 * The file list is a compact summary with +/- counts; **View changes** (or a file
 * name) opens the diff viewer (#213) in a dialog. Pure presentation; App owns the
 * edit state and clears it on a new selection/prompt.
 */
import { useState } from "react";
import { regressionText, type ContrastRegression } from "@inspa/core/contrast";
import type { FileDiff, Finding } from "./api.js";
import { findingKinds, findingText, isClientBoundary } from "./diff.js";
import { DiffDialog } from "./DiffViewer.js";
import { useDepthFlags } from "./modes/index.js";

export { findingText };

/** Why an edit failed, as streamed by core (`EditErrorReason`), or unknown. */
export type EditFailureReason = "cancelled" | "timeout" | (string & {});

export type EditOutcome =
  | {
      kind: "done";
      summary?: string;
      files: string[];
      diffs?: FileDiff[];
      /** Off-system values the edit added (#117); undefined when the server didn't check. */
      findings?: Finding[];
      durationMs?: number;
    }
  | {
      kind: "error";
      message: string;
      reason?: EditFailureReason;
      files?: string[];
      /** A one-line fix for a classified agent failure (#1222), shown after the message. */
      hint?: string;
    };

export interface EditResultProps {
  outcome: EditOutcome | null;
  /**
   * The selection's source (`path:line[:col]`, repo-relative). The changed file
   * that matches it gets that line appended, so the designer sees `path:line`.
   * Files with a diff use the diff's first changed line instead; others show the path only.
   */
  anchor?: string;
  /** `data-testid` of the box; default `edit-result` (the board uses one per option). */
  testId?: string;
  /** A contrast regression the edit caused on the edited element (#281), shown next to the off-system warning. */
  contrast?: ContrastRegression | null;
}

const DEFAULT_DONE = "Done — the app reloads with the change.";

/** The one-line status text for an outcome. */
export function outcomeLine(o: EditOutcome): string {
  if (o.kind === "done") return o.summary?.trim() || DEFAULT_DONE;
  if (o.reason === "cancelled") return "Edit cancelled — nothing more will change.";
  if (o.reason === "timeout") return `Edit timed out: ${o.message}`;
  // #1453: the agent is not signed in, so the prompt was not sent.
  if (o.reason === "signed-out") return `Not sent: ${o.message}${o.hint ? ` ${o.hint}` : ""}`;
  return `Edit failed: ${o.message}${o.hint ? ` — ${o.hint}` : ""}`;
}

/** `path:line` for files matching the selection's file, else just `path`. */
export function fileLabel(file: string, anchor?: string): string {
  if (!anchor) return file;
  const m = /^(.*?):(\d+)(?::\d+)?$/.exec(anchor);
  if (!m) return file;
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");
  return norm(m[1]!) === norm(file) ? `${file}:${m[2]}` : file;
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** CSS class for one diff line: added, removed, hunk header, or context. */
export function diffLineKind(line: string): "add" | "del" | "hunk" | "ctx" {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "ctx";
}

/** `path:line` from the diff's first changed line, else from the selection anchor. */
function labelFor(file: string, diff: FileDiff | undefined, anchor?: string): string {
  return diff?.line ? `${file}:${diff.line}` : fileLabel(file, anchor);
}

/**
 * The design-system guardrail (#117): what the edit added off-system, or a small
 * "on-system ✓". Renders nothing when the check didn't run.
 */
export function Guardrail({ findings }: { findings?: Finding[] }) {
  // Simple hides file paths (#31): each finding is its sentence, with no file:line.
  const { filePaths } = useDepthFlags();
  if (!findings) return null;
  if (findings.length === 0) {
    return (
      <div className="ip-guard ip-guard-ok" data-testid="guardrail">
        on-system ✓
      </div>
    );
  }
  // Client-boundary findings (#1174) aren't off-system values: count and list them apart.
  const offSystem = findings.filter((f) => !isClientBoundary(f));
  const client = findings.filter(isClientBoundary);
  const list = (items: Finding[], label: string) => (
    <ul className="ip-guard-list" aria-label={label}>
      {items.map((f, i) => (
        <li key={i}>
          {filePaths && (
            <>
              <code>
                {f.file}:{f.line}
              </code>{" "}
            </>
          )}
          {findingText(f)}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="ip-guard ip-guard-warn" data-testid="guardrail" role="alert">
      {offSystem.length > 0 && (
        <>
          <div className="ip-guard-head">
            ⚠ {offSystem.length} off-system value{offSystem.length === 1 ? "" : "s"} ({findingKinds(offSystem)}) — not from your design tokens
          </div>
          {list(offSystem, "Off-system values")}
        </>
      )}
      {client.length > 0 && (
        <>
          <div className="ip-guard-head">
            ⚠ Needs "use client"{client.length > 1 ? ` (${client.length})` : ""} — client-only code in a Server Component
          </div>
          {list(client, "Client-boundary issues")}
        </>
      )}
    </div>
  );
}

/** The accessibility guardrail (#281): the edit made the edited element's contrast fail. */
export function ContrastGuard({ regression }: { regression?: ContrastRegression | null }) {
  if (!regression) return null;
  return (
    <div className="ip-guard ip-guard-warn" data-testid="contrast-guard" role="alert">
      <div className="ip-guard-head">⚠ {regressionText(regression)}</div>
      <div className="ip-guard-list">
        Text <code>{regression.foreground}</code> on <code>{regression.background}</code>. Pick a passing token in Inspector → Accessibility.
      </div>
    </div>
  );
}

export function EditResult({ outcome, anchor, testId = "edit-result", contrast }: EditResultProps) {
  const [viewing, setViewing] = useState<string | null>(null);
  // Simple hides diffs (#53): View changes goes; and file paths (#31): the count stays, the list of paths goes.
  const { diff, filePaths } = useDepthFlags();
  if (!outcome || outcome.kind !== "done") return null;
  const { files, durationMs } = outcome;
  const diffList = outcome.diffs ?? [];
  const diffs = new Map(diffList.map((d) => [d.file, d]));
  return (
    <div className="ip-result" data-testid={testId}>
      <Guardrail findings={outcome.findings} />
      <ContrastGuard regression={contrast ?? null} />
      <div className="ip-result-head">
        {files.length === 0
          ? "No files changed."
          : `Changed ${files.length} file${files.length === 1 ? "" : "s"}`}
        {durationMs !== undefined && <span className="ip-result-time"> · {formatDuration(durationMs)}</span>}
      </div>
      {filePaths && files.length > 0 && (
        <ul className="ip-result-files" aria-label="Changed files">
          {files.map((f) => {
            const d = diffs.get(f);
            const label = <code>{labelFor(f, d, anchor)}</code>;
            if (!d) return <li key={f}>{label}</li>;
            return (
              <li key={f} data-testid="diff-file">
                <button type="button" className="ip-result-filebtn" title="View this file's changes" onClick={() => setViewing(f)}>
                  {label}
                  {d.status !== "modified" && <span className="ip-diff-status"> {d.status}</span>}
                  <span className="ip-diff-stat">
                    {" "}
                    <span className="ip-diff-plus">+{d.added}</span> <span className="ip-diff-minus">−{d.removed}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {diff && diffList.length > 0 && (
        <button type="button" className="ip-result-view" data-testid="view-changes" onClick={() => setViewing(diffList[0]!.file)}>
          View changes
        </button>
      )}
      {diff && viewing !== null && (
        <DiffDialog
          diffs={diffList}
          initialFile={viewing}
          onClose={() => setViewing(null)}
          {...(outcome.findings ? { findings: outcome.findings } : {})}
        />
      )}
    </div>
  );
}
