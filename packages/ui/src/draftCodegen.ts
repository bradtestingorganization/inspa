/**
 * The draft codegen port (#236): what "Make code" on a blank draft (./blankDraftModel.ts) calls. The drafts lane owns
 * the real one: it turns the free arrangement into on-system flex/grid code (tokens only) in `inspa/drafts/<draft>/`,
 * with an `intent.md`. Until it is wired in, the canvas uses `fakeDraftCodegen`, which writes nothing and says so
 * (`written: false`), so the editor side stands alone and nothing claims code exists when it doesn't.
 */
import type { BlankDraftLayout } from "./blankDraftModel.js";

export interface DraftCodegenResult {
  /** The draft's main file, relative to the project root (`inspa/drafts/blank-draft/BlankDraft.tsx`). */
  file: string;
  /** How many of the layout's items the code places. */
  items: number;
  /** False when nothing was written to disk (the fake). */
  written: boolean;
}

export interface DraftCodegen {
  makeCode(layout: BlankDraftLayout): Promise<DraftCodegenResult>;
}

/** `blank-draft` → `BlankDraft`: the component name a draft's main file takes. */
export function draftComponentName(draft: string): string {
  const name = draft
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join("");
  return /^[A-Z]/.test(name) ? name : `Draft${name}`;
}

/** Where a draft's main file goes: `inspa/drafts/<draft>/<Name>.tsx`. */
export const draftFile = (draft: string): string => `inspa/drafts/${draft}/${draftComponentName(draft)}.tsx`;

/** A codegen that records each layout it is given and returns the file it would write, writing nothing. */
export function fakeDraftCodegen(): DraftCodegen & { calls: BlankDraftLayout[] } {
  const calls: BlankDraftLayout[] = [];
  return {
    calls,
    async makeCode(layout) {
      calls.push(layout);
      return { file: draftFile(layout.draft), items: layout.items.length, written: false };
    },
  };
}
