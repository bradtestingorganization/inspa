/**
 * The first-edit hint (ON-5, #1393; research onboarding T5): on a project's first open, one dismissible line on the
 * canvas says what to do first: "Click anything in your app, then change it in the inspector." It leaves after the
 * first edit lands (a new step in the session) or when dismissed, and never returns for that project. No tour, no
 * modal (Decisions: lead with direct edits on the live app). Only for people who can edit, over a canvas with frames.
 *
 * Getting into a screen comes first (audit #1727, product 12 Dec): while the frames are pictures (zoom under 40%, the
 * snapshot and block tiers of lod.ts) a click on the app selects the screen, not what is in it, so the same card first
 * says how to go in: "Double-click a screen, or click it and press F, to go in." (E04 FR-1: double-click or F focuses;
 * #1770 made the double-click reach the screen at those zooms). Once a screen is focused or the zoom makes the frames
 * live, its line turns to the edit line. One card, its words follow where the person is; it is still one hint.
 *
 * "Seen" is per project and per machine, in localStorage (`inspa.hint.first-edit.<project>`); storage that throws
 * (private window, blocked) just means the hint shows this time and is not remembered.
 */
import { useEffect, useRef, useState } from "react";
import { LIVE_FROM } from "./lod.js";
import { can } from "./people/roles.js";
import { useRole } from "./people/useRole.js";
import { picking } from "./frames/picking.js";
import { useDoc, useSession, useView } from "./stores.js";
import { useLiquid } from "./useLiquid.js";

export const FIRST_EDIT_HINT = "Click anything in your app, then change it in the inspector.";
/** The hint's first line while the frames are pictures: how to get into a screen before an edit can happen. */
export const STEP_IN_HINT = "Double-click a screen, or click it and press F, to go in.";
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
  // Never over a menu, a sheet, or the bar of the page open alone; picking has its own bar.
  const busy = useView((s) => s.focusedFrame !== null || s.popover !== null || s.sheet !== null || picking(s));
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

  if (!shown || shown.project !== project || !canEdit || busy) return null;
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
  // In a screen: one is focused (F, the frame menu's Focus) or the zoom has the frames live, where a click reaches the app. A
  // boolean, so a camera move renders this only when it crosses 40%.
  const inScreen = useView((s) => s.focusedFrame !== null || s.camera.zoom >= LIVE_FROM);
  const step = inScreen ? "edit" : "step-in";
  return (
    // ed-pop: a press on Got it is not a pan of the canvas. A status, not an alert: it never interrupts.
    <div ref={ref} className="ed-pop ed-first-hint" role="status" data-testid="editor-first-edit-hint" data-step={step}>
      {/* Keyed by the step: the new line fades in (80 ms, linear) as the chip labels do; the width changes at once. */}
      <span key={step} className="ed-first-hint-t">
        {inScreen ? FIRST_EDIT_HINT : STEP_IN_HINT}
      </span>
      <button type="button" className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm" aria-label="Dismiss hint" onClick={onDismiss}>
        Got it
      </button>
    </div>
  );
}
