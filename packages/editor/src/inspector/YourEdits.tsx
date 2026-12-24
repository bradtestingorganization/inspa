/** The bar over the page while you edit by hand: how many changes you made, the list of them, and undo for each or all. */
import { useEffect, useMemo, useRef, useState } from "react";
import { useCommands, useDoc, useSession, useView } from "../stores.js";
import { can } from "../people/roles.js";
import { useRole } from "../people/useRole.js";
import { toast } from "../surfaces/toasts.js";
import { toolOf } from "../view.js";
import { handEdits, undoAllSteps } from "./edits.js";

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

export function YourEdits() {
  const editing = useView((s) => toolOf(s) === "edit" && s.historyViewing === null && s.sheet !== "compare");
  return can(useRole(), "edit") && editing ? <Bar /> : null;
}

function Bar() {
  const steps = useSession((s) => s.steps);
  const saving = useSession((s) => s.saving === "code");
  const cur = useSession((s) => s.cur);
  const frames = useDoc((s) => s.frames);
  const { revertSteps } = useCommands();
  const groups = useMemo(() => handEdits(steps, cur, (r) => frames.find((f) => f.route === r)?.name), [steps, cur, frames]);
  const edits = groups.flatMap((g) => g.edits);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const shown = open && edits.length > 0;
  useEffect(() => {
    if (!shown) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        toggle.current?.focus();
      } else if (root.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("keydown", close, true);
    document.addEventListener("pointerdown", close, true);
    return () => {
      document.removeEventListener("keydown", close, true);
      document.removeEventListener("pointerdown", close, true);
    };
  }, [shown]);
  const undo = async (ns: readonly number[]) => {
    if (!revertSteps || busy) return;
    setBusy(true);
    try {
      const live = edits.flatMap((e) => e.steps);
      // The last edit left: put the file back as it was found. When a chat changed the same lines since, only the edit.
      if (ns.length === live.length) await revertSteps(undoAllSteps(steps, cur, live), { quiet: true }).catch(() => revertSteps(ns, { quiet: true }));
      else await revertSteps(ns, { quiet: true });
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't undo that");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div ref={root} className="ed-edits" role="region" aria-label="Your edits" data-testid="editor-your-edits">
      <div className="ed-edits-bar">
        <span className="w">
          <Icon d="M2.5 5V2.5H5M8 2.5h1M12 2.5h1.5V4M2.5 8v1M2.5 12v1.5H5M13.5 7v.5M7.5 7.5l6 2.4-2.7 1-1 2.7z" />
          Your edits
        </span>
        <span className="d" aria-hidden="true" />
        {edits.length === 0 ? (
          <span className="none" role="status">
            {saving ? "Saving…" : "No changes yet"}
          </span>
        ) : (
          <>
            <button ref={toggle} type="button" className="n" aria-expanded={shown} data-testid="editor-your-edits-count" onClick={() => setOpen(!shown)}>
              {edits.length} {edits.length === 1 ? "change" : "changes"}
              <Icon d="M4.5 6.5L8 10l3.5-3.5" />
            </button>
            {saving ? (
              <span className="none" role="status">
                Saving…
              </span>
            ) : (
              <span className="ok" role="status">
                <Icon d="M3 8.5l3.2 3L13 4.5" />
                Saved in your code
              </span>
            )}
            {revertSteps && (
              <button
                type="button"
                className="all"
                disabled={busy}
                data-testid="editor-your-edits-undo-all"
                onClick={() => void undo(edits.flatMap((e) => e.steps))}
              >
                Undo all
              </button>
            )}
          </>
        )}
      </div>
      {shown && (
        <div className="ed-edits-list" data-testid="editor-your-edits-list">
          {groups.map((g) => (
            <div key={g.title} role="group" aria-label={g.title}>
              <div className="g">{g.title}</div>
              {g.edits.map((e) => (
                <div key={e.steps[0]} className="r" data-testid="editor-your-edit">
                  <span className="l" title={e.label}>
                    {e.label}
                  </span>
                  {e.after !== null && (
                    <span className="v" title={`${e.before ?? "none"} to ${e.after}`}>
                      {e.before !== null && `${e.before} to `}
                      <b>{e.after}</b>
                    </span>
                  )}
                  {revertSteps && (
                    <button type="button" aria-label={`Undo ${e.label}`} title={`Undo ${e.label}`} disabled={busy} onClick={() => void undo(e.steps)}>
                      <Icon d="M6 3L2.5 6.5 6 10M3 6.5h6.5a3.5 3.5 0 0 1 0 7H7" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
