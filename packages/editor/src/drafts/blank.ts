/**
 * Blank-canvas draft frames, what is left of them (#236, FR-9, P0-7): what a blank draft frame asks the host. Drawing
 * on a draft is `scene/DraftCanvas.tsx` now (E16, DR-2).
 */

/** What a blank draft frame asks the host (FrameCommands.blank). */
export interface BlankCommands {
  /** The Draft frame tool (D): a new blank draft centred on `at` (canvas px); resolves with the new frame's id. */
  create?: (at: { x: number; y: number }) => Promise<string | null>;
  /** The explore project card (#448): what an explore project starts from, or null when the daemon has none. */
  exploreProject?: () => Promise<{ source: "repo" | "starter"; components: number; tokens: number } | null>;
}
