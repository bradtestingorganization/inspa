import type { Dispatch, SetStateAction } from "react";
import type { InspectTarget } from "../Board.js";
import { groupKey } from "../design.js";
import type { BoardState, Comparison } from "../editorBoardState.js";
import type { A11yFacts, EditSelection, Selection } from "../protocol.js";
import type { RightTab } from "../shell/RightPanel.js";
import { type ApprovedPlan, type Direction, slugify, type VariantsClient, variantBranches } from "../variantsApi.js";
import type { HighlightTarget } from "../VariantFullscreen.js";
import type { EditState } from "./types.js";

/**
 * "Give me N options" (#10): the before state the board compares against, the run that makes the
 * options, and "Review directions first" (#188). Moved out of App.tsx (#558) with no behaviour change.
 * It holds no React state of its own: it closes over this render's selection and setters.
 */
export function useOptionsRun({
  variantsClient,
  selection,
  a11y,
  optionsOnCanvas,
  setBoard,
  setView,
  setOptionsNote,
  showRight,
  setEdit,
  setPrompt,
}: {
  variantsClient: VariantsClient;
  selection: Selection | null;
  /** By `groupKey`: the selection's accessibility facts before the change. */
  a11y: Record<string, A11yFacts>;
  /** Focused on the canvas: the options are frames above the screen, not the board over the editor. */
  optionsOnCanvas: boolean;
  setBoard: (next: BoardState) => void;
  setView: Dispatch<SetStateAction<"app" | "board">>;
  setOptionsNote: (note: string | null) => void;
  showRight: (tab: RightTab) => void;
  setEdit: Dispatch<SetStateAction<EditState>>;
  setPrompt: (text: string) => void;
}) {
  const comparison = (): Comparison => {
    if (!selection) return {};
    const inspect: InspectTarget = {
      src: selection.src,
      ...(selection.usage ? { usage: selection.usage } : {}),
      ...(selection.component ? { component: selection.component } : {}),
      ...(selection.tag ? { tag: selection.tag } : {}),
    };
    const before = a11y[groupKey(selection)];
    return {
      inspect,
      ...(selection.styles ? { beforeStyles: selection.styles } : {}),
      ...(before ? { beforeA11y: before } : {}),
    };
  };

  // "Give me N options" (#10): plan N directions (#188), then N worktrees + agents + dev servers, then the board.
  const runVariants = async (
    sel: EditSelection,
    text: string,
    n: number,
    directions?: Direction[],
    compare: Comparison = comparison(),
    /** Plan first (#736): every option carries out this approved plan, its own way. */
    plan?: ApprovedPlan,
  ) => {
    const slug = slugify(text);
    // What the designer clicked, outlined in each option when opened full screen (#187).
    const t = compare.inspect;
    const highlight: HighlightTarget | null = t ? { src: t.src, ...(t.usage ? { usage: t.usage } : {}), component: t.component ?? "", tag: t.tag ?? "" } : null;
    const optionsOf = sel.component ? `<${sel.component}>` : sel.tag ? `<${sel.tag}>` : null;
    setBoard({
      kind: "pending",
      branches: variantBranches(slug, n),
      ...(directions ? { names: directions.map((d) => d.name) } : {}),
      prompt: text,
      ...(optionsOf ? { target: optionsOf } : {}),
    });
    // Focused on the canvas, the options are frames above the screen (the canvas draws the board's state).
    setView(optionsOnCanvas ? "app" : "board");
    // The Options tab (#148) opens as the options are asked for (the board over the editor has its own tiles).
    setOptionsNote(null);
    if (optionsOnCanvas) showRight("options");
    setEdit({
      kind: "pending",
      progress: directions ? `Creating ${n} options…` : `Planning and creating ${n} options…`,
    });
    try {
      const variants = await variantsClient.create({
        prompt: text,
        selection: sel,
        n,
        slug,
        ...(directions ? { directions } : {}),
        ...(plan ? { plan } : {}),
      });
      const planNote = variants.plan?.note;
      const { uncommittedNote } = variants;
      setBoard({
        kind: "ready",
        variants,
        prompt: text,
        ...(optionsOf ? { target: optionsOf } : {}),
        highlight,
        ...(planNote ? { planNote } : {}),
        ...(uncommittedNote ? { uncommittedNote } : {}),
        ...compare,
      });
      setEdit({ kind: "idle" });
      setPrompt("");
    } catch (err) {
      setBoard({ kind: "none" });
      setView("app");
      setEdit({
        kind: "error",
        message: `Couldn't create options: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  // "Review directions first" (#188): plan only, then show the editable plan on the board.
  const planFirst = async (sel: EditSelection, text: string, n: number) => {
    setEdit({ kind: "pending", progress: `Planning ${n} directions…` });
    try {
      const plan = await variantsClient.plan!({ prompt: text, selection: sel, n });
      setBoard({
        kind: "plan",
        prompt: text,
        n,
        sel,
        directions: plan.directions,
        ...(plan.note ? { note: plan.note } : {}),
        ...comparison(),
      });
      setView("board");
      setEdit({ kind: "idle" });
    } catch (err) {
      setEdit({ kind: "error", message: `Couldn't plan options: ${err instanceof Error ? err.message : String(err)}` });
    }
  };

  return { comparison, runVariants, planFirst };
}
