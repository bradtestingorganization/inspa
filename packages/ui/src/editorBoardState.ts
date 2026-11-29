import type { InspectTarget } from "./Board.js";
import type { A11yFacts, EditSelection, Selection } from "./protocol.js";
import type { Direction, VariantInfo } from "./variantsApi.js";
import type { HighlightTarget } from "./VariantFullscreen.js";

/** What the board compares (#188): the selected element and its styles before the options. */
export interface Comparison {
  inspect?: InspectTarget;
  beforeStyles?: Selection["styles"];
  /** Accessibility facts of the selected element before the options (#281), to flag a contrast regression. */
  beforeA11y?: A11yFacts;
}

/** The variant board (#10): nothing yet, directions to review (#188), agents running, or live variants to pick from. */
/**
 * The options board of this editor: nothing, a plan to review (#188), N options generating, or N
 * options ready. Owned here, or by the canvas home view per screen (#521, `AppProps.board`).
 */
export type BoardState =
  | { kind: "none" }
  | ({
      kind: "plan";
      prompt: string;
      n: number;
      sel: EditSelection;
      directions: Direction[];
      note?: string;
    } & Comparison)
  | {
      kind: "pending";
      branches: string[];
      names?: string[];
      /** What was asked, and of what (`<InvoiceSummary>`): the Options tab's header while the options are written. */
      prompt?: string;
      target?: string;
    }
  | ({
      kind: "ready";
      variants: VariantInfo[];
      prompt: string;
      /** What the options change (`<InvoiceSummary>`), for the Options tab's header. */
      target?: string;
      planNote?: string;
      uncommittedNote?: string;
      highlight: HighlightTarget | null;
    } & Comparison);
