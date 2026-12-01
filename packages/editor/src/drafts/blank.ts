/**
 * Blank-canvas draft frames, what is left of them (#236, FR-9, P0-7): the types the host and the Make it real chips
 * still share. Drawing on a draft is `scene/DraftCanvas.tsx` now (E16, DR-2): the arrangement of Library components,
 * its geometry (move, resize, delete, drop) and the dashed drop area are gone with FR-9. `items` stays on the facts
 * only because "Make code" and Make it real read it, until they write code from the scene (DR-9).
 */

export type BlankProps = Record<string, string | number | boolean>;

/** One placed component, in the draft's coordinates. `src` is its Library harness render (the host builds it). */
export interface BlankItem {
  id: string;
  component: string;
  import: string;
  props: BlankProps;
  x: number;
  y: number;
  w: number;
  h: number;
  src?: string | null;
}

/** What a draft frame's facts carry: its folder name (`inspa/drafts/<draft>/`) and what is placed in it. */
export interface BlankDraftFact {
  draft: string;
  items: readonly BlankItem[];
}

/** What a blank draft frame asks the host (FrameCommands.blank). */
export interface BlankCommands {
  /** "Make code": writes the arrangement as on-system flex/grid code; resolves with the file and the item count. */
  makeCode?: (frameId: string) => Promise<{ file: string; items: number; offToken: number }>;
  /**
   * Make it real (FR-19; Decisions › Words): the projects this draft can be linked to, this project first. Linking
   * writes the draft first when it has no code yet.
   */
  linkTargets?: (frameId: string) => Promise<readonly { path: string; name: string; here: boolean }[]>;
  /**
   * Make it real: link the draft to the project at `to`. Its wireframe parts become that project's components and its
   * context moves into the project's context; the canvas never moves. Resolves with what changed.
   */
  makeReal?: (frameId: string, to: string) => Promise<{ name: string; swapped: number; kept: number; context: number }>;
  /** The Draft frame tool (D): a new blank draft centred on `at` (canvas px); resolves with the new frame's id. */
  create?: (at: { x: number; y: number }) => Promise<string | null>;
  /** The explore project card (#448): what an explore project starts from, or null when the daemon has none. */
  exploreProject?: () => Promise<{ source: "repo" | "starter"; components: number; tokens: number } | null>;
}

export const BLANK_DRAFT_SIZE = { w: 1280, h: 800 };
