import { type Dispatch, type MutableRefObject, type RefObject, type SetStateAction, useEffect, useRef, useState } from "react";
import { boardFrames } from "../CanvasOptions.js";
import type { BoardState } from "../editorBoardState.js";
import { OptionsTab, type OptionsView } from "../OptionsTab.js";
import type { ContinueResponse, VariantInfo, VariantsClient } from "../variantsApi.js";
import type { EditState } from "./types.js";
import { usePanels } from "./usePanels.js";

/**
 * The options board's Pick, More like this and Discard (#148, #208, #335, #444), and the Options tab that shows them
 * when the options are frames above the screen on the canvas. Moved out of App.tsx (#558) with no behaviour change:
 * it is called where the block sat, so its state, ref and effect keep their order. The side panels' setters come from
 * the view store (usePanels); the board, its client and the edit state are the editor's.
 */
export function useOptionsBoard({
  board,
  setBoard,
  boardRef,
  boardClient,
  boardShown,
  setView,
  optionsOnCanvas,
  initialPick,
  pickRequest,
  optionsView,
  onOptionsView,
  moreRun,
  setMoreRun,
  optionsNote,
  setOptionsNote,
  setEdit,
  setUndoable,
  setUndoNote,
  refreshSession,
  inputRef,
}: {
  board: BoardState;
  setBoard: (next: BoardState) => void;
  /** The board as it is now, for an answer that arrives after it changed. */
  boardRef: MutableRefObject<BoardState>;
  boardClient: VariantsClient;
  /** The board is open over the editor. */
  boardShown: boolean;
  setView: Dispatch<SetStateAction<"app" | "board">>;
  /** Focused on the canvas: the options are frames above the screen, not the board over the editor. */
  optionsOnCanvas: boolean;
  /** An option picked from its frame on the canvas before the editor opened. */
  initialPick: string | undefined;
  /** An option picked from its frame above the screen; `n` tells two picks of the same letter apart. */
  pickRequest: { letter: string; n: number } | undefined;
  optionsView: OptionsView | undefined;
  onOptionsView: ((v: OptionsView) => void) | undefined;
  /** More like this running: the option it keeps and the ones it replaces. */
  moreRun: { base: string; ids: string[] } | null;
  setMoreRun: (run: { base: string; ids: string[] } | null) => void;
  optionsNote: string | null;
  setOptionsNote: (note: string | null) => void;
  setEdit: Dispatch<SetStateAction<EditState>>;
  setUndoable: (on: boolean) => void;
  setUndoNote: (note: string | null) => void;
  refreshSession: (withChain?: boolean) => Promise<void>;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const { setRightTab, setRightCollapsed } = usePanels();
  const closeBoard = () => {
    setBoard({ kind: "none" });
    setView("app");
  };
  // Pick (#208, #335): the option is now a step in the working tree, no PR. Back to the app, same
  // selection (the overlay re-finds it after the hot reload), ready to keep going.
  const pickedOption = (_v: VariantInfo, result: ContinueResponse) => {
    closeBoard();
    setEdit({ kind: "idle" });
    setUndoable(false);
    void refreshSession(true);
    setUndoNote(
      `Picked ${result.step.summary ?? "the option"} (step ${result.step.n}${result.noteKept ? ", your note is kept for the PR" : ""}). Keep editing, Undo, or Hand off for the PR.`,
    );
    setRightTab("prompt");
    setRightCollapsed(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  };
  // Focused on the canvas: Pick on an option's frame above the screen (or opening the screen from one) keeps that option
  // the way the board's Pick does: the option's changes land as a step, and the other options go. The Options tab's
  // Pick (#148) is the same.
  const [keeping, setKeeping] = useState(false);
  const keepOption = (letterIn: string): boolean => {
    const b = boardRef.current;
    if (b.kind !== "ready" || keeping) return false;
    const letter = letterIn.toLowerCase();
    const v = b.variants.find((x, i) => (x.letter ?? "abcdefgh"[i] ?? "").toLowerCase() === letter);
    if (!v || !boardClient.continueWith) return false;
    setKeeping(true);
    setOptionsNote(null);
    setEdit({ kind: "pending", progress: `Keeping option ${letter.toUpperCase()}…` });
    boardClient.continueWith(v.id).then(
      (result) => {
        setKeeping(false);
        pickedOption(v, result);
      },
      (err) => {
        setKeeping(false);
        const message = `Couldn't keep option ${letter.toUpperCase()}: ${err instanceof Error ? err.message : String(err)}`;
        setOptionsNote(message);
        setEdit({ kind: "error", message });
      },
    );
    return true;
  };
  const pickWanted = pickRequest ? `${pickRequest.letter}#${pickRequest.n}` : initialPick && optionsOnCanvas ? `${initialPick}#0` : null;
  const pickedFrom = useRef<string | null>(null);
  useEffect(() => {
    if (!pickWanted || pickedFrom.current === pickWanted || board.kind !== "ready" || boardShown) return;
    if (keepOption(pickWanted.split("#")[0]!)) pickedFrom.current = pickWanted;
  }, [pickWanted, board, boardShown]);
  /**
   * The Options tab's **Ask for 3 more like X** (#148): the board's More like this (#444): keep X and replace every
   * other option with a close variation of it. The rows being replaced show Writing… until the answer comes.
   */
  const moreLike = async (letterIn: string) => {
    const b = boardRef.current;
    if (b.kind !== "ready" || moreRun || keeping || !boardClient.regenerate) return;
    const letter = letterIn.toLowerCase();
    const v = b.variants.find((x, i) => (x.letter ?? "abcdefgh"[i] ?? "").toLowerCase() === letter);
    if (!v) return;
    setMoreRun({ base: v.id, ids: b.variants.map((x) => x.id).filter((id) => id !== v.id) });
    setOptionsNote(null);
    try {
      const result = await boardClient.regenerate(v.id, "more");
      const fresh = new Map(result.variants.map((x) => [x.id, x]));
      const cur = boardRef.current;
      // Swap only the options this request replaced, in the board as it is now.
      if (cur.kind === "ready") setBoard({ ...cur, variants: cur.variants.map((x) => (result.replaced[x.id] ? (fresh.get(result.replaced[x.id]!) ?? x) : x)) });
      if (result.failures.length) setOptionsNote(`Some options couldn't be replaced and stay as they were: ${result.failures.join("; ")}`);
    } catch (err) {
      setOptionsNote(`Couldn't make more like ${letter.toUpperCase()}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setMoreRun(null);
    }
  };
  /** The Options tab's **Discard all options**: the canvas's Discard; the screen stays as it was. */
  const discardOptions = () => {
    closeBoard();
    setOptionsNote(null);
    setRightTab("inspector");
  };
  // The screen in focus on the canvas: its options are frames above it there (a board over the editor has its tiles).
  const optionFrames = optionsOnCanvas ? boardFrames(board) : null;
  const optionsTab = optionFrames ? (
    <OptionsTab
      target={board.kind === "pending" || board.kind === "ready" ? (board.target ?? null) : null}
      prompt={board.kind === "pending" || board.kind === "ready" ? (board.prompt ?? null) : null}
      // While More like this runs, the options it replaces are being written again.
      options={
        moreRun && board.kind === "ready" ? optionFrames.map((o, i) => (moreRun.ids.includes(board.variants[i]!.id) ? { ...o, url: null } : o)) : optionFrames
      }
      {...(optionsView && onOptionsView ? { view: optionsView, onView: onOptionsView } : {})}
      busy={keeping || !!moreRun}
      note={optionsNote}
      onPick={(letter) => void keepOption(letter)}
      {...(boardClient.regenerate ? { onMore: (letter: string) => void moreLike(letter) } : {})}
      onDiscard={discardOptions}
    />
  ) : null;
  return { closeBoard, pickedOption, optionsTab };
}
