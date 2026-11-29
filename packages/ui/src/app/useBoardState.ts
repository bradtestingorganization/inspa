import { useCallback, useRef, useState } from "react";
import type { BoardState } from "../editorBoardState.js";

/**
 * The options board (#10): the caller's per-screen one when given (#521), else this editor's own.
 * Moved out of App.tsx (#558) with no behaviour change.
 */
export function useBoardState(boardProp: BoardState | undefined, onBoard: ((next: BoardState) => void) | undefined) {
  const [boardLocal, setBoardLocal] = useState<BoardState>({ kind: "none" });
  const board = boardProp ?? boardLocal;
  const onBoardRef = useRef(onBoard);
  onBoardRef.current = onBoard;
  const controlledBoard = boardProp !== undefined;
  // Stable, and it keeps working after this editor is closed mid-run: the caller's state outlives it.
  const setBoard = useCallback(
    (next: BoardState) => {
      if (controlledBoard) onBoardRef.current?.(next);
      else setBoardLocal(next);
    },
    [controlledBoard],
  );
  /** The board as it is now, for an answer that arrives after it changed (More like this, #148). */
  const boardRef = useRef(board);
  boardRef.current = board;
  return { board, setBoard, boardRef };
}
