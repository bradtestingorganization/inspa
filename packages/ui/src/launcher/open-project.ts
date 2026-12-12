/**
 * The open-project pipeline (#1484): one click runs every set-up step a project needs, in order, then opens it.
 *
 * `openProject(path, deps)` is the whole flow with nothing of React in it. The shell (Launcher.tsx) gives it the
 * steps it discovered in `steps/` and draws what it emits (OpenProgress.tsx); a test gives it fakes.
 *
 * 1. **Plan.** Every step's `needed()` is asked at once, side by side. The answer is the list the designer sees
 *    ("Step 2 of 3"). When no step is needed the project is opened at once: one click, no step drawn.
 * 2. **Run.** The needed steps are shown one at a time, in `order`. A step that is shown stays until it calls
 *    `onDone()`: a step that fails, or waits for the designer, keeps the pipeline on it. Nothing that already
 *    finished is run again.
 * 3. **Ask again.** Once a step has run, the disk is not what the plan saw (an install wrote `node_modules`, the
 *    env step wrote a file), so every later step's `needed()` is asked again, after the step before it has
 *    finished and never while it runs. A step the plan listed that is no longer needed is ticked off without
 *    being drawn; one the plan did not list is added.
 * 4. **Open.** `deps.open()` starts (or finds) the project's session.
 *
 * `needed()` that throws counts as not needed, as before: opening the project then says what is wrong with the
 * folder. `deps.live()` turning false (Cancel, or another open) stops the pipeline at its next step: it emits
 * nothing more and resolves `cancelled`. Stopping what a step started is that step's own job, when it unmounts.
 *
 * A step is one entry of {@link OpenProgress.items} and moves through `pending` → `running` → `done`. While it
 * is on screen it may say more through `report` (`LauncherStepProps.report`): `needs-you` when it waits for the
 * designer, `failed` when it could not do its work, `running` when it is at work again.
 */
import type { LauncherStep } from "./steps/index.js";
import { openNoteOf, type LauncherApi, type OpenNote } from "./api.js";

/** What a step that is on screen can say about itself. */
export type StepReport = "running" | "needs-you" | "failed";
export type StepState = "pending" | "done" | StepReport;

export interface ProgressItem {
  id: string;
  title: string;
  state: StepState;
}

export interface OpenProgress {
  /**
   * `checking`: asking what the project needs. `step`: `current` is on screen. `between`: a step finished and
   * the next one is being asked. `opening`: every step is done, the project is being opened.
   */
  phase: "checking" | "step" | "between" | "opening";
  /** The steps this project needs, in order. Empty while `checking`, and for a project that needs none. */
  items: readonly ProgressItem[];
  /** The id of the step on screen (`step`), or of the one that just finished (`between`). */
  current: string | null;
}

export type OpenResult =
  /** `note` (#1617): what the support matrix says about the app's stack, from the open answer, when it says anything. */
  | { kind: "opened"; editorUrl: string; note?: OpenNote }
  /**
   * `message` is a sentence for the designer. `afterSteps`: at least one step ran before it failed. `askUrl`
   * (#1423): Inspa can't place the app in the folder; the same open with the address it runs on opens it.
   */
  | { kind: "failed"; message: string; afterSteps: boolean; askUrl?: boolean }
  | { kind: "cancelled" };

export interface OpenProjectDeps {
  /** In the order they run. */
  steps: readonly LauncherStep[];
  api: LauncherApi;
  /** Draw `step` and resolve when it calls `onDone()`. `report` is what the step says about itself meanwhile. */
  show(step: LauncherStep, report: (state: StepReport) => void): Promise<void>;
  /** Start (or find) the project's session. */
  open(): Promise<{ editorUrl: string; note?: unknown }>;
  /** Every change of what the designer should see. */
  emit(progress: OpenProgress): void;
  /** False once this open was cancelled or replaced. */
  live(): boolean;
}

async function ask(step: LauncherStep, path: string, api: LauncherApi): Promise<boolean> {
  if (!step.needed) return true;
  try {
    return (await step.needed(path, api)) === true;
  } catch {
    return false; // opening the project says what is wrong with the folder
  }
}

export async function openProject(path: string, deps: OpenProjectDeps): Promise<OpenResult> {
  const { steps, api, live } = deps;
  let items: ProgressItem[] = [];
  const emit = (phase: OpenProgress["phase"], current: string | null) => {
    if (live()) deps.emit({ phase, items: items.map((i) => ({ ...i })), current });
  };
  const set = (id: string, state: StepState) => {
    items = items.map((i) => (i.id === id ? { ...i, state } : i));
  };

  emit("checking", null);
  const plan = await Promise.all(steps.map((step) => ask(step, path, api)));
  if (!live()) return { kind: "cancelled" };
  items = steps.filter((_, i) => plan[i]).map((s) => ({ id: s.id, title: s.title, state: "pending" as const }));

  let ran: string | null = null;
  for (const [i, step] of steps.entries()) {
    // The plan stands until a step has run; after that the disk may have changed under it.
    const needed = ran === null ? plan[i]! : await ask(step, path, api);
    if (!live()) return { kind: "cancelled" };
    const listed = items.some((item) => item.id === step.id);
    if (!needed) {
      if (listed) set(step.id, "done");
      continue;
    }
    if (!listed) {
      // Needed only now: it takes its place in the order, after everything that is done.
      const before = new Set(steps.slice(0, i).map((s) => s.id));
      const at = items.filter((item) => before.has(item.id)).length;
      items = [...items.slice(0, at), { id: step.id, title: step.title, state: "pending" }, ...items.slice(at)];
    }
    set(step.id, "running");
    emit("step", step.id);
    await deps.show(step, (state) => {
      if (!live() || items.find((item) => item.id === step.id)?.state === state) return;
      set(step.id, state);
      emit("step", step.id);
    });
    if (!live()) return { kind: "cancelled" };
    set(step.id, "done");
    ran = step.id;
    emit("between", step.id);
  }

  emit("opening", null);
  try {
    const { editorUrl, note } = await deps.open();
    if (!live()) return { kind: "cancelled" };
    const said = openNoteOf(note);
    return said ? { kind: "opened", editorUrl, note: said } : { kind: "opened", editorUrl };
  } catch (e) {
    if (!live()) return { kind: "cancelled" };
    const askUrl = (e as { askUrl?: unknown } | null)?.askUrl === true;
    return { kind: "failed", message: e instanceof Error ? e.message : String(e), afterSteps: ran !== null, ...(askUrl ? { askUrl } : {}) };
  }
}

/** "Step 2 of 3": where the pipeline is, or null when there is nothing to count (no step, or one). */
export function stepCount(progress: Pick<OpenProgress, "items" | "current">): string | null {
  const at = progress.items.findIndex((i) => i.id === progress.current);
  if (progress.items.length < 2 || at < 0) return null;
  return `Step ${at + 1} of ${progress.items.length}`;
}
