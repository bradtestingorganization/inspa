/**
 * Component scope: preview a component edit across its usages before keeping it (#260).
 *
 * A component edit changes every place the component is used, so the designer sees it
 * on real usages first. {@link createComponentPreview} runs the edit in a scratch git
 * worktree (one variant under the hood: `.inspa/worktrees/preview-<name>-a`, its own
 * dev server), then takes before/after close-ups of the first few usages
 * (`[data-inspa-usage="file:line:col"]`) on the live app and on the preview. The UI
 * shows those plus the isolated harness grid served by the preview's dev server.
 *
 * - {@link keepComponentPreview} applies the preview's diff into the main working tree as
 *   ONE session step (3-way; a clash with hand edits throws `SessionConflictError` and
 *   keeps the preview live), then removes the worktree, branch and server.
 * - {@link discardComponentPreview} removes the worktree, branch and server. The main
 *   working tree is never touched.
 * - {@link holdComponentPreview} (Visual only, #239): a preview that changes behaviour is held for
 *   approval instead of kept, then removed.
 */
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type { AgentAdapter, EditTask } from "./agent/types.js";
import type { DevServerStarter } from "./devserver.js";
import { playwrightScreenshotter, type Screenshotter, type ScreenshotRequest } from "./handoff.js";
import { ensureScratchDir, SCRATCH_DIR } from "./scratch.js";
import { shortError } from "./screenshot-browser.js";
import type { AskFirstRules } from "./controls.js";
import type { AskFirstVerdict, StepChangeSet } from "./guardrails/ask-first.js";
import type { NeedsApproval } from "./edit/events.js";
import { holdBehaviourStep } from "./edit/hold-step.js";
import { applyStep, type Checkpoint, type CheckpointInput, type Session } from "./session/session.js";
import { cleanupVariants, createVariants, variantPatch, type Variant } from "./variants.js";

/** How many usages get before/after close-ups by default. */
export const PREVIEW_USAGES = 3;

/** A call site of the component, as `componentDetail()` lists it. */
export interface PreviewUsage {
  /** `file:line:col`, the overlay's `data-inspa-usage` stamp. */
  src: string;
  /** The opening tag as one line, e.g. `<Button variant="ghost">`. */
  text?: string;
}

/** One usage's close-ups. A side is missing when the usage isn't on the page that was shot. */
export interface UsageShot extends PreviewUsage {
  /** Absolute path of the live app's close-up. */
  before?: string;
  /** Absolute path of the preview's close-up. */
  after?: string;
}

export interface ComponentPreview {
  /** The scratch worktree, branch and dev server. */
  variant: Variant;
  /** Component name, e.g. `Button`. */
  component: string;
  /** Several components (#1368): every component the edit changes, `component` first. Absent for one. */
  components?: string[];
  /** File that defines it (root-relative), when known: the harness page needs it. */
  file?: string;
  prompt: string;
  /** Source location the edit targeted (`file:line`). */
  src?: string;
  /** Every usage, in order; the first few carry close-ups. */
  usages: UsageShot[];
  /** Page path the close-ups were taken on, e.g. `/`. */
  pagePath: string;
  /** Why there are no close-ups (no browser, no live app URL), in plain words. */
  shotsSkipped?: string;
  /** Where the close-ups live: `<root>/.inspa/previews/<id>/`. */
  dir: string;
}

export interface CreatePreviewOptions {
  /** App root (inside a git repository). */
  root: string;
  /** The component-scope edit task. */
  task: EditTask;
  agent: AgentAdapter;
  component: string;
  /** Several components (#1368): the other components the edit changes too. */
  alsoComponents?: string[];
  file?: string;
  /** Every usage of the component (and of `alsoComponents`); the first `maxShots` get close-ups. */
  usages: PreviewUsage[];
  /** Commit to start from (the session's latest step). Default: HEAD. */
  from?: string;
  startDevServer?: DevServerStarter;
  /** The live app's URL ("before" close-ups). Without it there are none. */
  beforeUrl?: string;
  /** Page the close-ups are taken on (the page on the canvas). Default `/`. */
  pagePath?: string;
  /** Default: Playwright via the shared screenshot browser. */
  screenshot?: Screenshotter;
  /** Default {@link PREVIEW_USAGES}. */
  maxShots?: number;
  signal?: AbortSignal;
}

/** CSS selector of a usage's element: `[data-inspa-usage="file:line:col"]`. */
export function usageSelector(src: string): string {
  return `[data-inspa-usage="${src.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]`;
}

/** `/billing?x=1#top` → itself; junk or absolute URLs → `/` (close-ups are same-app only). */
export function safePagePath(p: string | undefined): string {
  if (!p || !p.startsWith("/") || p.startsWith("//")) return "/";
  try {
    const u = new URL(p, "http://x");
    return u.origin === "http://x" ? `${u.pathname}${u.search}${u.hash}` : "/";
  } catch {
    return "/";
  }
}

/** `<base origin><pagePath>`. */
export function pageUrl(base: string, pagePath: string): string {
  return new URL(safePagePath(pagePath), new URL(base).origin).toString();
}

/** Screenshot requests: element-only close-ups of the first `max` usages, before and after. */
export function usageShotRequests(
  usages: PreviewUsage[],
  opts: { beforeUrl: string; afterUrl: string; dir: string; max?: number },
): { requests: ScreenshotRequest[]; files: Array<{ before: string; after: string }> } {
  const list = usages.slice(0, opts.max ?? PREVIEW_USAGES);
  const files = list.map((_, i) => ({
    before: path.join(opts.dir, `usage-${i}-before.png`),
    after: path.join(opts.dir, `usage-${i}-after.png`),
  }));
  const requests: ScreenshotRequest[] = [];
  for (const [side, url] of [
    ["before", opts.beforeUrl],
    ["after", opts.afterUrl],
  ] as const) {
    list.forEach((u, i) =>
      requests.push({
        url,
        pageFile: path.join(opts.dir, `page-${side}.png`),
        // One full-page shot per side (handy when a usage isn't on the page); the rest are close-ups.
        elementOnly: i > 0,
        selector: usageSelector(u.src),
        elementFile: files[i]![side],
      }),
    );
  }
  return { requests, files };
}

/** Directory of a preview's close-ups. */
export function previewDir(root: string, id: string): string {
  return path.join(path.resolve(root), SCRATCH_DIR, "previews", id);
}

/**
 * Run a component edit in a scratch worktree and shoot its first usages before/after.
 * Close-ups are best effort: without a browser the preview still works (`shotsSkipped`).
 */
export async function createComponentPreview(opts: CreatePreviewOptions): Promise<ComponentPreview> {
  const root = path.resolve(opts.root);
  const [variant] = await createVariants({
    root,
    n: 1,
    slug: `preview-${opts.component}`,
    task: opts.task,
    agent: opts.agent,
    ...(opts.from ? { from: opts.from } : {}),
    ...(opts.startDevServer ? { startDevServer: opts.startDevServer } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  const pagePath = safePagePath(opts.pagePath);
  const dir = previewDir(root, variant!.id);
  const usages: UsageShot[] = opts.usages.map((u) => ({ src: u.src, ...(u.text ? { text: u.text } : {}) }));
  const preview: ComponentPreview = {
    variant: variant!,
    component: opts.component,
    ...(opts.alsoComponents?.length ? { components: [opts.component, ...opts.alsoComponents] } : {}),
    ...(opts.file ? { file: opts.file } : {}),
    prompt: opts.task.prompt,
    src: `${opts.task.context.target.file}:${opts.task.context.target.line}`,
    usages,
    pagePath,
    dir,
  };
  if (!usages.length) return preview;
  if (!opts.beforeUrl) return { ...preview, shotsSkipped: "No live app URL to compare with." };
  try {
    await ensureScratchDir(root);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const { requests, files } = usageShotRequests(usages, {
      beforeUrl: pageUrl(opts.beforeUrl, pagePath),
      afterUrl: pageUrl(variant!.url, pagePath),
      dir,
      max: opts.maxShots,
    });
    const written = new Set((await (opts.screenshot ?? playwrightScreenshotter)(requests)).map((f) => path.resolve(f)));
    files.forEach((f, i) => {
      if (written.has(path.resolve(f.before))) usages[i]!.before = f.before;
      if (written.has(path.resolve(f.after))) usages[i]!.after = f.after;
    });
  } catch (e) {
    preview.shotsSkipped = `Usage close-ups were skipped: ${shortError(e)}`;
  }
  return preview;
}

export interface KeepPreviewOptions {
  session: Session;
  preview: ComponentPreview;
}

/** Plain summary of a kept preview, e.g. `<Button> component edit, previewed on 3 usages`. */
export function previewSummary(p: Pick<ComponentPreview, "component" | "usages"> & { components?: string[] }): string {
  const n = p.usages.length;
  const names = (p.components?.length ? p.components : [p.component]).map((c) => `<${c}>`);
  const what = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} components edit` : `${names[0]} component edit`;
  return `${what}, previewed across ${n} usage${n === 1 ? "" : "s"}`;
}

/**
 * Keep: apply the preview's diff into the main working tree as one `prompt` step of the
 * session, then remove the preview. On conflict, throws `SessionConflictError` and leaves
 * the preview live (nothing changed).
 */
export async function keepComponentPreview(opts: KeepPreviewOptions): Promise<Checkpoint> {
  const { session, preview } = opts;
  const patch = await variantPatch(session.root, preview.variant);
  const cp = await applyStep(session, patch, previewStep(preview));
  await discardComponentPreview({ root: session.root, preview });
  return cp;
}

/** The `prompt` step a kept preview becomes, for {@link keepComponentPreview} and {@link holdComponentPreview}. */
function previewStep(preview: ComponentPreview): CheckpointInput & { kind: "prompt" } {
  return {
    kind: "prompt",
    prompt: preview.prompt,
    summary: previewSummary(preview),
    ...(preview.src ? { src: preview.src } : {}),
    component: preview.component,
    ...(preview.variant.agent ? { author: { agent: preview.variant.agent, ...(preview.variant.model ? { model: preview.variant.model } : {}) } } : {}),
    // Visual only (#239): a kept component edit that changes logic keeps its flag on the step, for the hand-off.
    ...(preview.variant.behaviourChange ? { behaviourChange: { reasons: [...preview.variant.behaviourChange.reasons] } } : {}),
  };
}

/**
 * Ask first (#142, #848) and Visual only (#239): keeping a preview the ask-first rules stop (`optionAskFirst` on its
 * variant) holds it for approval (`edit/hold-step.ts`) instead of applying it. The files and the session are not touched; approved
 * (`POST /api/runs/approve`), it lands as the step {@link keepComponentPreview} would have made, with its flag. The
 * preview is then removed. On conflict it throws `SessionConflictError`, holds nothing and keeps the preview live.
 */
export async function holdComponentPreview(
  opts: KeepPreviewOptions & { rules: AskFirstRules; verdict: AskFirstVerdict; change: StepChangeSet },
): Promise<NeedsApproval> {
  const { session, preview } = opts;
  if (!opts.verdict.needsApproval) throw new Error("Only a preview the ask-first rules stop is held.");
  const held = await holdBehaviourStep({
    root: session.root,
    patch: await variantPatch(session.root, preview.variant),
    files: preview.variant.changedFiles,
    step: previewStep(preview),
    verdict: opts.verdict,
    change: opts.change,
    rules: opts.rules,
    idPrefix: "preview",
  });
  await discardComponentPreview({ root: session.root, preview });
  return held;
}

/** Discard: stop the preview's server, remove its worktree, branch and close-ups. Never throws. */
export async function discardComponentPreview(opts: { root: string; preview: ComponentPreview }): Promise<void> {
  await cleanupVariants({ root: opts.root, variants: [opts.preview.variant] });
  await rm(opts.preview.dir, { recursive: true, force: true }).catch(() => undefined);
}
