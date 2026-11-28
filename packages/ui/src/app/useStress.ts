import { type Dispatch, type SetStateAction, useRef, useState } from "react";
import type { AppCommandContext } from "../palette/index.js";
import { PROTOCOL_VERSION, type StressMode, type UiToOverlayMessage } from "../protocol.js";
import { STRESS_TEXT_REASON, stressTextOn, toggleStressMode } from "../StressTest.js";
import type { FrameReadyHandler } from "./dispatch.js";

/** Stress test (#428): the panel, and the stress modes on in the active frame (preview only). */
export function useStress({
  send,
  sendTo,
  setMoveNote,
}: {
  send: (msg: UiToOverlayMessage) => void;
  sendTo: (win: Window | null | undefined, msg: UiToOverlayMessage) => void;
  /** The note over the canvas: says why an edit is refused while the page shows pseudo-text. */
  setMoveNote: Dispatch<SetStateAction<{ message: string; prompt?: string } | null>>;
}) {
  const [stressOpen, setStressOpen] = useState(false);
  const [stressModes, setStressModes] = useState<StressMode[]>([]);
  const stressRef = useRef<StressMode[]>([]);
  const stressText = stressTextOn(stressModes);
  /** Stress test (#428): apply these stress modes in the active frame (empty: restore the page). */
  const setStress = (modes: StressMode[]) => {
    stressRef.current = modes;
    setStressModes(modes);
    send({ type: "inspa:stress", version: PROTOCOL_VERSION, modes });
    if (!stressTextOn(modes)) setMoveNote((n) => (n?.message === STRESS_TEXT_REASON ? null : n));
  };
  const toggleStress = (open: boolean) => {
    setStressOpen(open);
    if (!open && stressRef.current.length) setStress([]);
  };
  const onFrameReady: FrameReadyHandler = ({ source, fromActive }) => {
    // …and the stress modes (#428), in the frame they apply to.
    if (stressRef.current.length && fromActive) sendTo(source, { type: "inspa:stress", version: PROTOCOL_VERSION, modes: stressRef.current });
  };
  const commands = {
    stressModes,
    toggleStress: (m) => {
      setStressOpen(true);
      setStress(toggleStressMode(stressRef.current, m));
    },
  } satisfies Partial<AppCommandContext>;
  return { stressOpen, stressModes, stressRef, stressText, setStress, toggleStress, onFrameReady, commands };
}
