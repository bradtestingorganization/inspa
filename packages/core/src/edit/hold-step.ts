/**
 * Visual only (#239, master doc › PANEL-Actions › P0-3: "logic changes need approval"; E11 › RN-5 Approval card):
 * a change made away from the main files (a picked option, a kept component preview) that changes behaviour is held
 * for approval through the Ask first path (#142, `held-runs.ts`) with reason `"behaviour"`, like an edit-runner step.
 * Since #848 the other Ask first rules hold it too, as they hold a run: more than `maxFiles` files, a new dependency,
 * a changed locked element ({@link optionAskFirst}).
 * It is kept on `refs/inspa/runs/<id>` without touching the files; `POST /api/runs/approve` lands it as the step.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AgentControls, AskFirstRules } from "../controls.js";
import {
  addedDependencies,
  askFirst,
  askFirstNote,
  touchedLocks,
  type AskFirstVerdict,
  type ChangedFile,
  type StepChangeSet,
} from "../guardrails/ask-first.js";
import { changedParts, partsToAsk, type ReachChange, type SharedPart } from "../guardrails/shared-parts.js";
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
  /** Why it is held (#848): `askFirst` on {@link HoldStepOptions.change}, as {@link optionAskFirst} decides it. */
  verdict: AskFirstVerdict;
  /** What the change does, as far as the rules care ({@link optionChangeSet}); `behaviour` is the Visual only flag. */
  change: StepChangeSet;
  /** The designer's ask-first rules (`approval` in the controls): `maxFiles` is reported with the hold. */
  rules: AskFirstRules;
  /** Start of the held run's id: `pick` → `pick-<uuid>`. */
  idPrefix: string;
}

/** A change made away from the main files: an option (or a component preview's variant) on its own branch. */
export interface OptionChange {
  /** The commit the option was made from. */
  baseCommit: string;
  /** Its branch (`refs/heads/<branch>`). */
  branch: string;
  /** Root-relative files it changes. */
  changedFiles: readonly string[];
  /** Visual only (#239): what changes behaviour, when it does. */
  behaviourChange?: BehaviourChange | undefined;
}

function git(root: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((done) =>
    execFile("git", args, { cwd: root, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, out) => done({ ok: !err, out: String(out ?? "") })),
  );
}

/**
 * Ask first (#848): what an option changed, for the rules, read from git (`baseCommit..refs/heads/<branch>`), as
 * `edit/run.ts` `stepChangeSet` reads a run's step from its baseline: its files, the packages it added to a
 * `package.json`, the locked elements it changed, and its Visual only flag. Lock lines are compared with the text at
 * `baseCommit` (HEAD when the options were made from a clean tree).
 */
export async function optionChangeSet(root: string, v: OptionChange, locks: readonly string[]): Promise<StepChangeSet> {
  const files = [...v.changedFiles];
  const behaviour = v.behaviourChange?.reasons.length ? { behaviour: [...v.behaviourChange.reasons] } : {};
  const head = `refs/heads/${v.branch}`;
  // `./`: relative to the project root, which may be a folder inside the repository (paths and locks are).
  const show = async (rev: string, f: string) => {
    const r = await git(root, ["show", `${rev}:./${f}`]);
    return r.ok ? r.out : null;
  };
  const dependencies: string[] = [];
  for (const f of files.filter((f) => f === "package.json" || f.endsWith("/package.json"))) {
    dependencies.push(...addedDependencies(await show(v.baseCommit, f), await show(head, f)));
  }
  const lockFiles = new Set(locks.map((l) => /^(.+):\d+$/.exec(l)?.[1]).filter((f): f is string => !!f));
  const changed = new Map<string, ChangedFile>();
  for (const f of files) {
    if (!lockFiles.has(f)) continue;
    const diff = await git(root, ["diff", "--no-color", "--no-ext-diff", "--no-renames", "-U0", v.baseCommit, head, "--", f]);
    const at = diff.out.indexOf("\n@@");
    // No usable diff (binary, git failed): every lock in the file counts as changed.
    changed.set(f, { before: await show(v.baseCommit, f), hunks: diff.ok && at >= 0 ? diff.out.slice(at + 1) : null });
  }
  const locked = touchedLocks(locks, changed);
  return {
    files,
    ...(dependencies.length ? { dependencies: [...new Set(dependencies)].sort() } : {}),
    ...(locked.length ? { locked } : {}),
    ...behaviour,
  };
}

/** The parts an option changes. Read against the files as they are now, which don't hold its change: the diff backwards. */
export async function optionParts(root: string, v: OptionChange): Promise<SharedPart[]> {
  const changes: ReachChange[] = [];
  for (const file of v.changedFiles) {
    const { out } = await git(root, ["diff", "--no-color", "--no-ext-diff", "--no-renames", "-U0", `refs/heads/${v.branch}`, v.baseCommit, "--", file]);
    const at = out.indexOf("\n@@");
    // A new file: nothing else shows it yet.
    if (at >= 0 && !/^\n@@ \S+ \+0,0 /.test(out.slice(at))) changes.push({ file, diff: out.slice(at + 1) });
  }
  return changedParts(root, changes);
}

/**
 * Ask first for a picked option or a kept preview (#848): the same rules as an agent run (`askFirst`: more than
 * `maxFiles` files, a new dependency, a changed locked element, and with Visual only on a change to behaviour).
 */
export async function optionAskFirst(
  root: string,
  v: OptionChange,
  controls: Pick<AgentControls, "approval" | "locks" | "visualOnly">,
  /** What it was picked on, when a part other places use is to be asked about. */
  reach?: { route?: string; element: boolean },
): Promise<{ verdict: AskFirstVerdict; change: StepChangeSet }> {
  const shared = reach ? partsToAsk(await optionParts(root, v), reach) : [];
  const change = { ...(await optionChangeSet(root, v, controls.locks)), ...(shared.length ? { shared } : {}) };
  return { verdict: askFirst(controls.approval, change, { visualOnly: controls.visualOnly }), change };
}

/**
 * Hold the change for approval with the verdict's reasons; the files are not touched. Throws `SessionConflictError`
 * (nothing held) when the change no longer applies to the files.
 */
export async function holdBehaviourStep(opts: HoldStepOptions): Promise<NeedsApproval> {
  const { verdict, change } = opts;
  if (!verdict.needsApproval) throw new Error("Only a change the ask-first rules stop is held.");
  const id = `${opts.idPrefix}-${randomUUID()}`;
  const reasons = [...verdict.reasons];
  const note = askFirstNote(verdict, change, opts.rules);
  const behaviour = [...(change.behaviour ?? [])];
  const extra = {
    ...(change.locked?.length ? { locked: [...change.locked] } : {}),
    ...(change.dependencies?.length ? { dependencies: [...change.dependencies] } : {}),
    ...(change.shared?.length ? { shared: [...change.shared] } : {}),
  };
  try {
    const { ref } = await holdPatch(
      opts.root,
      {
        id,
        at: new Date().toISOString(),
        prompt: opts.step.prompt ?? "",
        reasons,
        ...extra,
        summary: [opts.step.summary, note].filter(Boolean).join("\n\n"),
        // Approved, it lands with its flag, so the hand-off still names it (as a held edit-runner step does).
        step: { ...opts.step, ...(behaviour.length ? { behaviourChange: { reasons: behaviour } } : {}) },
      },
      opts.patch,
    );
    return { id, ref, reasons, maxFiles: opts.rules.maxFiles, ...extra };
  } catch (e) {
    if (e instanceof HeldRunError && e.reason === "conflict") {
      throw new SessionConflictError(e.files, `${e.message} Nothing was changed. Undo or revert those edits, or make it again.`);
    }
    throw e;
  }
}
