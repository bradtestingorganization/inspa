/**
 * Visual only (#239, master doc › PANEL-Actions › P0-3: "logic changes need approval"; E11 › RN-5 Approval card):
 * a change made away from the main files (a picked option, a kept component preview) that changes behaviour is held
 * for approval through the Ask first path (#142, `held-runs.ts`) with reason `"behaviour"`, like an edit-runner step.
 * It is kept on `refs/inspa/runs/<id>` without touching the files; `POST /api/runs/approve` lands it as the step.
 */
import { randomUUID } from "node:crypto";
import type { AskFirstRules } from "../controls.js";
import { askFirstNote, type AskFirstReason } from "../guardrails/ask-first.js";
import type { BehaviourChange } from "../guardrails/visual-only.js";
import { SessionConflictError, type CheckpointInput } from "../session/session.js";
import type { NeedsApproval } from "./events.js";
import { HeldRunError, holdPatch } from "./held-runs.js";

export interface HoldStepOptions {
  /** The app root (a session's root). */
  root: string;
  /** The change, as `variantPatch` makes it. */
  patch: Buffer;
  /** Root-relative files the change touches, for the note (the option's `changedFiles`). */
  files: readonly string[];
  /** The step it becomes once approved. Approve keeps its `kind` (`variant` or `prompt`). */
  step: CheckpointInput & { kind: "variant" | "prompt" };
  /** What changes behaviour (Visual only); absent for a hold over the file count alone (#848). */
  behaviourChange?: BehaviourChange | undefined;
  /** The designer's ask-first rules (`approval` in the controls): `maxFiles` is reported with the hold. */
  rules: AskFirstRules;
  /** Start of the held run's id: `pick` → `pick-<uuid>`. */
  idPrefix: string;
}

/** Whether a change with this flag is held: Visual only is on and it changes behaviour (as `askFirst` decides a run). */
export function holdsForBehaviour(visualOnly: boolean, behaviourChange: BehaviourChange | undefined): behaviourChange is BehaviourChange {
  return visualOnly && (behaviourChange?.reasons.length ?? 0) > 0;
}

/** #848: whether a change to this many files is held: more than the ask-first rules' `maxFiles` (as `askFirst` decides a run). */
export function holdsForFiles(rules: AskFirstRules, files: readonly string[]): boolean {
  return files.length > rules.maxFiles;
}

/**
 * Hold the change for approval with reason `"behaviour"` and/or `"files"`; the files are not touched. Throws
 * `SessionConflictError` (nothing held) when the change no longer applies to the files.
 */
export async function holdBehaviourStep(opts: HoldStepOptions): Promise<NeedsApproval> {
  const id = `${opts.idPrefix}-${randomUUID()}`;
  const reasons: AskFirstReason[] = [];
  if (holdsForFiles(opts.rules, opts.files)) reasons.push("files");
  const behaviour = [...(opts.behaviourChange?.reasons ?? [])];
  if (behaviour.length) reasons.push("behaviour");
  const note = askFirstNote({ needsApproval: true, reasons }, { files: opts.files, behaviour }, opts.rules);
  try {
    const { ref } = await holdPatch(
      opts.root,
      {
        id,
        at: new Date().toISOString(),
        prompt: opts.step.prompt ?? "",
        reasons,
        summary: [opts.step.summary, note].filter(Boolean).join("\n\n"),
        // Approved, it lands with its flag, so the hand-off still names it (as a held edit-runner step does).
        step: { ...opts.step, ...(behaviour.length ? { behaviourChange: { reasons: behaviour } } : {}) },
      },
      opts.patch,
    );
    return { id, ref, reasons, maxFiles: opts.rules.maxFiles };
  } catch (e) {
    if (e instanceof HeldRunError && e.reason === "conflict") {
      throw new SessionConflictError(e.files, `${e.message} Nothing was changed. Undo or revert those edits, or make it again.`);
    }
    throw e;
  }
}
