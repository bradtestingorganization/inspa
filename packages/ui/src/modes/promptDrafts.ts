/**
 * Home › Start something new › From a prompt (#1195, master doc › C02 "your agent writes the first screens as drafts,
 * not routes"; PM-Specs-DX DX-1; PF-Explore 01 Start). The drafts side of the flow, kept apart from the launcher screen
 * and the editor host that call it:
 *
 * - The launcher saves a prompt project like a blank draft (`~/Inspa/<name>`, the blank starter: no routes file) and
 *   opens the editor with `?drafts=<prompt>` ({@link withFirstDrafts}), not `?build=`, which only fills the composer.
 * - The editor reads it once ({@link firstDraftsPrompt}) and starts the first run by itself ({@link startFirstDrafts}):
 *   one screen draft (`POST /api/prototypes`, `inspa/drafts/<slug>/A.tsx`), never a route. One by default (Decisions ›
 *   Defaults); ×3 stays a choice. The run card names the draft it made.
 *
 * Every word here is a drafts word: no route, repo or git words (Decisions › No git words; Terms).
 */
import { type DocStore, type FramesStore, SOLO, type Run, type RunsStore } from "@inspa/editor";
import type { CanvasApi } from "../api/canvas.js";
import type { PrototypeInfo, PrototypesApi } from "../api/prototypes.js";
import { addScreen, type WorkspaceDoc } from "../canvasModel.js";
import { docOf } from "../editor2/EditorHost.js";
import { factsOf } from "../editor2/hostFrames.js";

/** The editor address parameter that starts the first drafts run. */
export const FIRST_DRAFTS_PARAM = "drafts";

/** Which kind of draft the launcher's New project screen makes: `?draft=blank` or `?draft=prompt`, else none. */
export type DraftKind = "blank" | "prompt";
export function draftKindOf(search: string): DraftKind | null {
  const v = new URLSearchParams(search).get("draft");
  return v === "blank" || v === "prompt" ? v : null;
}

/** The draft's name from its prompt, as the launcher's `POST /api/launcher/new` derives it (its first clause). */
export function promptDraftName(prompt: string): string {
  return (prompt.split(/[.,:;\n]/)[0] ?? "").trim().slice(0, 80);
}

/** The New project screen's words for a prompt draft. */
export const PROMPT_DRAFT_COPY = {
  title: "New draft from a prompt",
  line: (where: string) =>
    `Describe it. Your agent writes the first screens as drafts on a fresh canvas, saved in ${where}. Nothing is linked to your code until you make it real.`,
  label: "Describe the first screens",
  placeholder: "A habit tracker with a daily view",
} as const;

/** The editor's address with `drafts=<prompt>`: the editor starts the first drafts run by itself, once. */
export function withFirstDrafts(editorUrl: string, prompt: string): string {
  const u = new URL(editorUrl);
  u.searchParams.set(FIRST_DRAFTS_PARAM, prompt);
  return u.toString();
}

/** The prompt to start the first drafts run with, or null. */
export function firstDraftsPrompt(query: string): string | null {
  return new URLSearchParams(query).get(FIRST_DRAFTS_PARAM)?.trim() || null;
}

/** The first run's card title. */
export const firstDraftsTitle = (prompt: string) => `First drafts: ${prompt}`;

/** What the card says it made: "Made the draft habit-tracker". */
export const madeDraftsLine = (made: readonly PrototypeInfo[]) =>
  made.length === 1 ? `Made the draft ${made[0]!.slug}` : `Made the drafts ${made.map((m) => m.slug).join(", ")}`;

/**
 * Start the first drafts run: a run card at once, then one screen draft from the prompt. Resolves with the drafts it
 * made (the card's `changed` names their files); a failure shows on the card with the error and resolves empty.
 */
export async function startFirstDrafts(
  api: Pick<PrototypesApi, "newPrototype">,
  runs: Pick<RunsStore, "getState">,
  prompt: string,
  opts: { id?: string; refresh?: () => void; now?: () => number; place?: (made: PrototypeInfo) => Promise<void> } = {},
): Promise<PrototypeInfo[]> {
  const now = opts.now ?? Date.now;
  const id = opts.id ?? `first-drafts-${now()}`;
  const title = firstDraftsTitle(prompt);
  const card: Run = { id, prompt: title, state: "running", by: SOLO, at: now(), scope: "screen", activity: "Writing the first screen as a draft" };
  runs.getState().add(card);
  if (!api.newPrototype) {
    runs.getState().patch(id, { state: "failed", error: "This canvas can't make drafts yet.", endedAt: now() });
    return [];
  }
  try {
    const made = [await api.newPrototype({ prompt: `${prompt}\n\nWrite the first screen of this as a draft.` })];
    for (const m of made) await opts.place?.(m).catch(() => undefined);
    // The card's title says which drafts it made, at every depth (a draft file's card shows no steps feed).
    runs.getState().patch(id, {
      prompt: `First drafts · ${madeDraftsLine(made)}`,
      state: "landed",
      activity: madeDraftsLine(made),
      changed: made.map((m) => m.file),
      log: [madeDraftsLine(made)],
      endedAt: now(),
    });
    runs.getState().say(`First drafts landed: ${madeDraftsLine(made)}`);
    opts.refresh?.();
    return made;
  } catch (err) {
    runs.getState().patch(id, { state: "failed", error: err instanceof Error ? err.message : String(err), endedAt: now() });
    return [];
  }
}

/** The layout with a draft frame for screen draft `made` (its harness route), right of everything; the same if one shows it. */
export function withFirstDraft(ws: WorkspaceDoc, made: Pick<PrototypeInfo, "route" | "slug">): { ws: WorkspaceDoc; id: string | null } {
  if (ws.screens.some((s) => s.route === made.route)) return { ws, id: null };
  const added = addScreen(ws, made.route, "desktop");
  return { ws: { ...added.doc, screens: added.doc.screens.map((s) => (s.id === added.id ? { ...s, label: made.slug } : s)) }, id: added.id };
}

/** Saves a draft frame for a new screen draft in the layout and draws it at once (the doc and its facts). */
export async function placeFirstDraft(
  api: Pick<CanvasApi, "getWorkspace" | "saveWorkspace">,
  doc: Pick<DocStore, "getState">,
  facts: Pick<FramesStore, "getState">,
  appUrl: () => Promise<string | null>,
  made: PrototypeInfo,
): Promise<void> {
  if (!api.getWorkspace || !api.saveWorkspace) return;
  const [{ workspace }, url] = await Promise.all([api.getWorkspace(), appUrl()]);
  const next = withFirstDraft(workspace, made);
  if (!next.id) return;
  const saved = await api.saveWorkspace(next.ws);
  const frame = docOf(saved, url).frames.find((f) => f.id === next.id);
  if (frame) doc.getState().mirror({ frames: [...doc.getState().frames.filter((f) => f.id !== frame.id), frame] });
  const mine = factsOf(saved)[next.id];
  if (mine) facts.getState().mirror({ frames: { ...facts.getState().frames, [next.id]: mine } });
}
