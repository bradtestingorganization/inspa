/**
 * The prompt thread (#256), at the top of the Prompt tab: each prompt of the session, its
 * streamed progress, and its result (files changed, off-system warnings, the step's diff).
 * A running edit has **Stop**; a failed or stopped one **Retry** (same prompt, same element);
 * any finished one **Edit and rerun** (the prompt goes back in the composer, and the rerun
 * replaces the step it came from).
 * Queued edits (#733) follow the entries, in run order, with Remove and Move up / down; Stop on
 * the running edit then asks whether the queue still runs.
 */
import { useContext } from "react";
import { MODE_HELP, StepTimingContext, WARM_HELP } from "./ChangeTiming.js";
import { elementChip } from "./History.js";
import { useDepthFlags } from "./modes/index.js";
import type { QueuedEdit } from "./editQueue.js";
import { pathLabel, type ThreadEntry } from "./threadModel.js";
import { GroupProgress, PartialResult } from "./GroupProgress.js";
import { headlineOf, ViewMore } from "./ViewMore.js";

export interface ThreadViewProps {
  entries: ThreadEntry[];
  /** Another edit (or a history move) is running: Retry / Edit and rerun wait. */
  busy: boolean;
  onStop?: () => void;
  onRetry: (e: ThreadEntry) => void;
  onEditRerun: (e: ThreadEntry) => void;
  /** Open the diff viewer on step n. */
  onViewDiff?: (n: number) => void;
  /** Queued edits (#733), in run order, each with why it waits. */
  queued?: Array<QueuedEdit & { wait?: string }>;
  onRemoveQueued?: (id: string) => void;
  onMoveQueued?: (id: string, dir: -1 | 1) => void;
  /** Stop was pressed with prompts queued: keep them, drop them, or don't stop. */
  stopAsk?: { count: number; onAnswer: (choice: "keep" | "drop" | "back") => void };
  /** A call of a parallel multi-select failed and the others landed (#1367): keep them, or undo the step. */
  onKeepPartial?: ((e: ThreadEntry) => void) | undefined;
  onDiscardPartial?: ((e: ThreadEntry) => void) | undefined;
}

const STATUS_LABEL: Record<ThreadEntry["status"], string> = {
  running: "Running…",
  done: "Done",
  error: "Failed",
  stopped: "Stopped",
};

function seconds(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export interface ThreadEntryItemProps extends Pick<ThreadViewProps, "busy" | "onRetry" | "onEditRerun" | "onKeepPartial" | "onDiscardPartial"> {
  e: ThreadEntry;
  onStop?: (() => void) | undefined;
  onViewDiff?: ((n: number) => void) | undefined;
  stopAsk?: ThreadViewProps["stopAsk"];
  /**
   * Inside a step's row in Changes (#1345): the row already shows the prompt, the element and Diff,
   * so the entry shows only what the row lacks (progress, result, the check, Edit and rerun).
   */
  compact?: boolean;
}

/** One prompt: in the thread as a list item, or (`compact`) as the detail of its step in Changes. */
export function ThreadEntryItem({ e, busy, onStop, onRetry, onEditRerun, onViewDiff: viewDiff, stopAsk, compact = false, onKeepPartial, onDiscardPartial }: ThreadEntryItemProps) {
  // Simple hides diffs (#53): no Diff button on a step; and file paths (#31): no file:line, a count of files only.
  const { diff, filePaths } = useDepthFlags();
  const onViewDiff = diff ? viewDiff : undefined;
  const Tag = compact ? "div" : "li";
        const chip = elementChip(e.selection, filePaths);
        // Multi-select (#257): one entry for every element the edit ran on.
        const more = e.selection.also?.length ?? 0;
        const where = chip && more ? `${chip} +${more} more` : chip;
        const running = e.status === "running";
        const replaced = !!e.replacedBy;
        const warnings = e.findings?.length ?? 0;
        // #1494: the path and the time, from the step's timing (its row in Changes hands it down).
        const rowTiming = useContext(StepTimingContext);
        const timing = e.timing ?? rowTiming;
        const path = timing && !running ? pathLabel(timing) : null;
  return (
          <Tag
            className={compact ? "ip-thread-entry ip-thread-entry--row" : "ip-thread-entry"}
            data-testid="thread-entry"
            data-status={e.status}
            {...(replaced ? { "data-replaced": "" } : {})}
          >
            {!compact && (
              <div className="ip-thread-prompt" data-testid="thread-prompt">
                {e.prompt}
              </div>
            )}
            {!compact && where && <div className="ip-thread-where">{where}</div>}
            {e.images?.length ? (
              <ul className="ip-thumbs" data-testid="thread-images" aria-label="Reference images">
                {e.images.map((img, i) => (
                  <li key={i} className="ip-thumb">
                    {img.src ? <img src={img.src} alt={img.name ?? `Reference image ${i + 1}`} /> : <span title="No longer kept">?</span>}
                  </li>
                ))}
              </ul>
            ) : null}
            {running && e.groups && e.groups.length > 1 && <GroupProgress groups={e.groups} />}
            {running ? (
              <ul className="ip-thread-progress" data-testid="thread-progress" aria-live="polite">
                {e.progress.length ? e.progress.map((p, i) => <li key={i}>{p}</li>) : <li>Waiting for your agent…</li>}
              </ul>
            ) : (
              e.progress.length > 0 && (
                <details className="ip-thread-log">
                  <summary>Progress ({e.progress.length})</summary>
                  <ul className="ip-thread-progress" data-testid="thread-progress">
                    {e.progress.map((p, i) => (
                      <li key={i}>{p}</li>
                    ))}
                  </ul>
                </details>
              )
            )}
            <div className="ip-thread-status" data-testid="thread-status">
              <strong>{STATUS_LABEL[e.status]}</strong>
              {e.status === "done" && (e.headline || e.summary) && (
                <span data-testid="thread-headline"> · {headlineOf(e.summary, e.headline)}</span>
              )}
              {e.status === "error" && e.error && <span> · {e.error}</span>}
              {path ? (
                <span className="ip-thread-muted" data-testid="thread-path" data-mode={timing!.mode} {...(path.warm ? { "data-warm": "" } : {})}>
                  {" · "}
                  <span title={MODE_HELP[timing!.mode]}>{path.path}</span>
                  {" · "}
                  {path.time}
                  {path.warm && (
                    <>
                      {" · "}
                      <span title={WARM_HELP}>warm</span>
                    </>
                  )}
                </span>
              ) : (
                e.durationMs !== undefined && !running && <span className="ip-thread-muted"> · {seconds(e.durationMs)}</span>
              )}
            </div>
            {e.status === "done" && (
              <ViewMore className="ip-thread-more" testId="thread-more">
              {e.summary && (
                <p className="ip-thread-summary" data-testid="thread-summary">
                  {e.summary}
                </p>
              )}
              <div className="ip-thread-result">
                {e.files.length ? (
                  <span data-testid="thread-files">
                    {e.files.length === 1 ? "1 file" : `${e.files.length} files`}
                    {filePaths && `: ${e.files.join(", ")}`}
                  </span>
                ) : (
                  <span>No files changed</span>
                )}
                {warnings > 0 && (
                  <span className="ip-thread-warn" data-testid="thread-warnings">
                    {" "}
                    · {warnings} off-system {warnings === 1 ? "value" : "values"}
                  </span>
                )}
              </div>
              </ViewMore>
            )}
            {e.status === "done" && e.groups && e.partial && !replaced && (
              <PartialResult
                groups={e.groups}
                ask={e.partial === "ask" && e.step !== undefined && !e.undone}
                busy={busy}
                {...(onKeepPartial ? { onKeep: () => onKeepPartial(e) } : {})}
                {...(onDiscardPartial ? { onDiscard: () => onDiscardPartial(e) } : {})}
              />
            )}
            {replaced && <div className="ip-thread-muted">Replaced by a rerun</div>}
            {!compact && e.step !== undefined && e.undone && <div className="ip-thread-muted">Step {e.step} is undone</div>}
            <div className="ip-thread-actions">
              {running && onStop && !stopAsk && (
                <button type="button" className="ip-cancel" data-testid="thread-stop" onClick={onStop}>
                  Stop
                </button>
              )}
              {(e.status === "error" || e.status === "stopped") && !replaced && (
                <button type="button" data-testid="thread-retry" disabled={busy} onClick={() => onRetry(e)}>
                  Retry
                </button>
              )}
              {!running && !replaced && (
                <button type="button" data-testid="thread-rerun" disabled={busy} onClick={() => onEditRerun(e)}>
                  Edit and rerun
                </button>
              )}
              {!compact && e.step !== undefined && onViewDiff && (
                <button type="button" data-testid="thread-diff" onClick={() => onViewDiff(e.step!)}>
                  Diff (step {e.step})
                </button>
              )}
            </div>
            {running && stopAsk && (
              <div className="ip-thread-stopask" role="alertdialog" aria-label="Stop this edit" data-testid="thread-stop-ask">
                <span>
                  Stop this edit? {stopAsk.count === 1 ? "1 prompt is" : `${stopAsk.count} prompts are`} queued after it.
                </span>
                <button type="button" className="ip-cancel" data-testid="stop-keep-queue" onClick={() => stopAsk.onAnswer("keep")}>
                  Stop, keep queue
                </button>
                <button type="button" className="ip-cancel" data-testid="stop-drop-queue" onClick={() => stopAsk.onAnswer("drop")}>
                  Stop, drop queue
                </button>
                <button type="button" data-testid="stop-back" onClick={() => stopAsk.onAnswer("back")}>
                  Keep running
                </button>
              </div>
            )}
          </Tag>
  );
}

export function ThreadView({
  entries,
  busy,
  onStop,
  onRetry,
  onEditRerun,
  onViewDiff,
  queued = [],
  onRemoveQueued,
  onMoveQueued,
  stopAsk,
  onKeepPartial,
  onDiscardPartial,
}: ThreadViewProps) {
  // Simple hides file paths (#31): a queued prompt names its element plainly.
  const { filePaths } = useDepthFlags();
  if (!entries.length && !queued.length) return null;
  return (
    <>
    <ol className="ip-thread" data-testid="prompt-thread" aria-label="Prompt thread">
      {entries.map((e) => (
        <ThreadEntryItem key={e.id} e={e} busy={busy} onStop={onStop} onRetry={onRetry} onEditRerun={onEditRerun} onViewDiff={onViewDiff} stopAsk={stopAsk} onKeepPartial={onKeepPartial} onDiscardPartial={onDiscardPartial} />
      ))}
    </ol>
    {queued.length > 0 && (
      <ol className="ip-thread ip-thread-queue" data-testid="thread-queue" aria-label="Queued prompts">
        {queued.map((q, i) => {
          const chip = elementChip(q.selection, filePaths);
          const more = q.selection.also?.length ?? 0;
          const where = chip && more ? `${chip} +${more} more` : chip;
          return (
            <li key={q.id} className="ip-thread-entry" data-testid="queued-entry" data-status="queued">
              <div className="ip-thread-prompt" data-testid="queued-prompt">
                {q.prompt}
              </div>
              {where && <div className="ip-thread-where">{where}</div>}
              {q.images?.length ? (
                <div className="ip-thread-muted">{q.images.length === 1 ? "1 reference image" : `${q.images.length} reference images`}</div>
              ) : null}
              <div className="ip-thread-status" data-testid="queued-status">
                <strong>Queued #{i + 1}</strong>
                {q.wait && <span className="ip-thread-muted"> · {q.wait}</span>}
              </div>
              <div className="ip-thread-actions">
                {onMoveQueued && (
                  <>
                    <button
                      type="button"
                      data-testid="queued-up"
                      aria-label={`Move "${q.prompt}" up`}
                      disabled={i === 0}
                      onClick={() => onMoveQueued(q.id, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      data-testid="queued-down"
                      aria-label={`Move "${q.prompt}" down`}
                      disabled={i === queued.length - 1}
                      onClick={() => onMoveQueued(q.id, 1)}
                    >
                      ↓
                    </button>
                  </>
                )}
                {onRemoveQueued && (
                  <button type="button" data-testid="queued-remove" aria-label={`Remove "${q.prompt}" from the queue`} onClick={() => onRemoveQueued(q.id)}>
                    Remove
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    )}
    </>
  );
}
