/** Types the feature hooks in `app/` share with `App()`. */
import type { Dispatch, SetStateAction } from "react";
import type { EditRequest } from "../api.js";
import type { DroppedAsset } from "../assets.js";
import type { DrawnMark } from "../drawModel.js";
import type { EditOutcome } from "../EditResult.js";
import type { HistoryNote } from "../History.js";
import type { PromptImage } from "../images.js";
import type { MultiEditSelection } from "../protocol.js";
import type { ThreadSelection } from "../threadModel.js";
import type { ApprovedPlan } from "../variantsApi.js";

/** The edit the composer shows: nothing, one running, or the last one's outcome. */
export type EditState = { kind: "idle" } | { kind: "pending"; progress?: string } | EditOutcome;

/**
 * What an edit that writes the code directly (a move, a wrap, an insert, a text change…) sets
 * when it starts, lands or fails: the last edit's result, Undo, the prompt chain and History.
 */
export interface EditLanding {
  setEdit: Dispatch<SetStateAction<EditState>>;
  /** The `src` the last finished edit targeted, to label its changed files `path:line`. */
  setAnchor: (src: string | undefined) => void;
  setUndoable: (on: boolean) => void;
  setUndoNote: (note: string | null) => void;
  setChain: Dispatch<SetStateAction<string[]>>;
  setHistoryNote: (note: HistoryNote | null) => void;
  refreshSession: (withChain?: boolean) => Promise<void>;
}

/** Run one agent edit and show its outcome (and in the thread). True when it finished. */
export type RunEdit = (
  editSel: MultiEditSelection | ThreadSelection,
  text: string,
  replaces?: string,
  images?: PromptImage[],
  asset?: DroppedAsset,
  token?: EditRequest["token"],
  out?: { message?: string },
  marks?: DrawnMark[],
  plan?: ApprovedPlan,
  /** The failure's reason (`stale-source`), and `onFail` to put back what the caller cleared. */
  failure?: { reason?: string; onFail?: () => void },
) => Promise<boolean>;
