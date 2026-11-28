/**
 * The agent's activity (Ink v8, ui-revamp §12.10): the design's terminal beside the canvas. A drawer under the dock
 * that shows the session's agent runs as a transcript, the way the agent's own terminal would: each prompt with its
 * element, the steps as they stream, then what changed (files with +/− lines) or why it failed. Its prompt line sends
 * through the composer's path, so a prompt typed here queues, threads and lands like any other.
 *
 * Toggled from the top bar's terminal button or ⌘`/Ctrl+`.
 */
import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon.js";
import { DepthGate } from "./modes/index.js";
import type { ThreadEntry } from "./threadModel.js";

export interface ActivityProps {
  entries: readonly ThreadEntry[];
  /** The agent's name, e.g. `claude`. */
  agent: string;
  onClose: () => void;
  /** Send a prompt on the current selection. Resolves when it is queued or started. */
  onSend: (text: string) => void;
  /** Why a prompt can't be sent now (nothing selected), or null. */
  blocked: string | null;
}

const where = (e: ThreadEntry) => `${e.selection.component ? `<${e.selection.component}> ` : ""}${e.selection.src.replace(/:(\d+):\d+$/, ":$1")}`;

/** The pane is Pro only (#53): Simple hides the terminal (`useDepthFlags().terminal`). */
export function Activity(props: ActivityProps) {
  return (
    <DepthGate flag="terminal">
      <ActivityPane {...props} />
    </DepthGate>
  );
}

function ActivityPane({ entries, agent, onClose, onSend, blocked }: ActivityProps) {
  const [text, setText] = useState("");
  const body = useRef<HTMLDivElement>(null);
  const last = entries.at(-1);
  const tail = `${entries.length}:${last?.status}:${last?.progress.length}`;
  useEffect(() => {
    const el = body.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [tail]);
  return (
    <section className="ip-activity" aria-label="Agent activity" data-testid="activity">
      <div className="ip-activity-bar">
        <span className="ip-activity-tab">
          <Icon name="terminal" />
          {agent}
        </span>
        <span className="ip-activity-mcp" title="Your agent edits through Inspa: the element, the source, the tokens and the design check come with each prompt">
          <i aria-hidden="true" />
          inspa connected
        </span>
        <button type="button" className="ip-activity-x" aria-label="Close the activity" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="ip-activity-body" ref={body} role="log" aria-live="polite">
        {entries.length === 0 && <p className="ip-activity-dim">No agent runs in this session yet. Describe a change in the dock, or below.</p>}
        {entries.map((e) => (
          <div key={e.id} className="ip-activity-entry" data-status={e.status} data-testid="activity-entry">
            <p className="ip-activity-user">
              <span className="ip-activity-ps">&gt;</span> {e.prompt}
              <span className="ip-activity-dim"> · {where(e)}</span>
            </p>
            {e.progress.map((p, i) => (
              <p key={i} className="ip-activity-step">
                <span className="ip-activity-dim">⎿</span> {p}
              </p>
            ))}
            {e.status === "running" && (
              <p className="ip-activity-step ip-activity-running">
                <span className="ip-activity-spin">✻</span> <span className="ip-shimmer">Working…</span>
              </p>
            )}
            {e.status === "done" && (
              <>
                <p className="ip-activity-ok">✓ {e.headline ?? e.summary ?? "Done"}</p>
                {(e.diffs?.length ? e.diffs : e.files.map((file) => ({ file, added: undefined, removed: undefined }))).map((d) => (
                  <p key={d.file} className="ip-activity-file">
                    {"  "}
                    {d.file}
                    {d.added !== undefined && (
                      <>
                        {" "}
                        <span className="ip-activity-add">+{d.added}</span> <span className="ip-activity-del">−{d.removed}</span>
                      </>
                    )}
                  </p>
                ))}
              </>
            )}
            {(e.status === "error" || e.status === "stopped") && <p className="ip-activity-err">✗ {e.error ?? (e.status === "stopped" ? "Stopped" : "Failed")}</p>}
          </div>
        ))}
      </div>
      <form
        className="ip-activity-input"
        onSubmit={(ev) => {
          ev.preventDefault();
          const t = text.trim();
          if (!t || blocked) return;
          onSend(t);
          setText("");
        }}
      >
        <span className="ip-activity-ps" aria-hidden="true">
          ❯
        </span>
        <input aria-label="Ask the agent" value={text} onChange={(e) => setText(e.target.value)} placeholder={blocked ?? "Ask your agent to change the selection"} />
      </form>
    </section>
  );
}
