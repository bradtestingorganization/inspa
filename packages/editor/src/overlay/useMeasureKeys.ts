/**
 * OV-5's key (master doc › E14 SY-1, "⌥ hold to measure"): whether ⌥ is held, for Measure. Pressing ⌥ in a text field
 * does not start it; releasing ⌥, or the window losing focus, ends it at once.
 *
 * ⌥ also gives the frames' apps the wheel (FR-1 ⌥-scroll, FrameEdges.tsx's `data-ed-alt`). While Measure is on, the
 * frames stay shielded so the pointer keeps hovering (measure.css); the first ⌥-wheel hands the frames the wheel back
 * and ends Measure until ⌥ is pressed again (`wheeled`).
 */
import { useEffect, useState } from "react";
import { isTextField } from "../keys.js";

export interface MeasureKeys {
  alt: boolean;
  /** ⌥ was held while the wheel moved: ⌥-scroll inside the frame wins until ⌥ is released. */
  wheeled: boolean;
}

const UP: MeasureKeys = { alt: false, wheeled: false };

export function useMeasureKeys(): MeasureKeys {
  const [keys, setKeys] = useState<MeasureKeys>(UP);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key !== "Alt" || e.defaultPrevented || isTextField(e.target)) return;
      setKeys((k) => (k.alt ? k : { alt: true, wheeled: false }));
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === "Alt" || !e.altKey) setKeys((k) => (k.alt || k.wheeled ? UP : k));
    };
    const blur = () => setKeys(UP);
    const wheel = (e: WheelEvent) => {
      if (e.altKey) setKeys((k) => (k.alt && !k.wheeled ? { alt: true, wheeled: true } : k));
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    window.addEventListener("wheel", wheel, { capture: true, passive: true });
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
      window.removeEventListener("wheel", wheel, { capture: true });
    };
  }, []);
  return keys;
}
