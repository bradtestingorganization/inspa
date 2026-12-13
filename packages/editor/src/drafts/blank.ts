/**
 * Blank-canvas draft frames, what is left of them (#236, FR-9, P0-7): what a blank draft frame asks the host. Drawing
 * on a draft is `scene/DraftCanvas.tsx` now (E16, DR-2).
 */

/** What a blank draft frame asks the host (FrameCommands.blank). */
export interface BlankCommands {
  /** The Draft frame tool (D): a new blank draft centred on `at` (canvas px); resolves with the new frame's id. */
  create?: (at: { x: number; y: number }) => Promise<string | null>;
  /** The explore project card (#448): what an explore project starts from, or null when the daemon has none. */
  exploreProject?: () => Promise<ExploreStart | null>;
}

/**
 * What an explore project starts from (#448): counts for the card, and the lists Start exploring seeds the draft with
 * (#1794): each component as the Library lists it, each token with its base value.
 */
export interface ExploreStart {
  source: "repo" | "starter";
  components: number;
  tokens: number;
  list?: {
    components: Array<{ name: string; file: string }>;
    tokens: Array<{ name: string; value: string }>;
  };
}
