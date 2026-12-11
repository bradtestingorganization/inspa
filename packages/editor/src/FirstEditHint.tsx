/**
 * The first-edit hint (ON-5, #1393; research onboarding T5): on a project's first open, one dismissible line on the
 * canvas says what to do first: "Click anything in your app, then change it in the inspector." It leaves after the
 * first edit lands (a new step in the session) or when dismissed, and never returns for that project. No tour, no
 * modal (Decisions: lead with direct edits on the live app). Only for people who can edit, over a canvas with frames.
 *
 * "Seen" is per project and per machine, in localStorage (`inspa.hint.first-edit.<project>`); storage that throws
 * (private window, blocked) just means the hint shows this time and is not remembered.
 */
import { useEffect, useRef, useState } from "react";
import { can } from "./people/roles.js";
import { useRole } from "./people/useRole.js";
import { useDoc, useSession } from "./stores.js";
import { useLiquid } from "./useLiquid.js";

export const FIRST_EDIT_HINT = "Click anything in your app, then change it in the inspector.";
const KEY_PREFIX = "inspa.hint.first-edit.";

export function hintKey(project: string): string {
  return KEY_PREFIX + project;
}

export function hintSeen(project: string, storage: Pick<Storage, "getItem"> | null = safeStorage()): boolean {
  try {
    return storage?.getItem(hintKey(project)) === "1";
  } catch {
    return false;
  }
}

export function markHintSeen(project: string, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(hintKey(project), "1");
  } catch {
    /* not remembered: storage is blocked */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function FirstEditHint() {
  const project = useSession((s) => s.project);
  const steps = useSession((s) => s.steps.length);
  const loaded = useDoc((s) => s.loaded);
  const frames = useDoc((s) => s.frames.length);
  const canEdit = can(useRole(), "edit");
  // The project this hint is showing for, and the step count when it appeared: one more step is the first landed edit.
  const [shown, setShown] = useState<{ project: string; base: number } | null>(null);
  const stepsNow = useRef(steps);
  stepsNow.current = steps;
  const decided = useRef<string | null>(null);

  useEffect(() => {
    if (!project || !loaded || frames === 0 || !canEdit || decided.current === project) return;
    // Decided once per project open; the step count then is the baseline.
    decided.current = project;
    setShown(hintSeen(project) ? null : { project, base: stepsNow.current });
  }, [project, loaded, frames, canEdit]);

  useEffect(() => {
    if (shown && steps > shown.base) {
      markHintSeen(shown.project);
      setShown(null);
    }
  }, [shown, steps]);

  if (!shown || shown.project !== project || !canEdit) return null;
  return (
    <HintCard
      onDismiss={() => {
        markHintSeen(shown.project);
        setShown(null);
      }}
    />
  );
}

function HintCard({ onDismiss }: { onDismiss: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLiquid(ref, false, { spring: "soft" });
  return (
    // ed-pop: a press on the hint is not a pan of the canvas under it. A status, not an alert: it never interrupts.
    <div ref={ref} className="ed-pop ed-first-hint" role="status" data-testid="editor-first-edit-hint">
      <span>{FIRST_EDIT_HINT}</span>
      <button type="button" className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm" aria-label="Dismiss hint" onClick={onDismiss}>
        Got it
      </button>
    </div>
  );
}
