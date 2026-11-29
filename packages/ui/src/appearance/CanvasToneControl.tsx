/**
 * Canvas tone control (#249; master doc > Designer panel actions > P1-7 Neutral canvas): Warm / Neutral, the ground
 * behind the frames. The store is the kit's `kit/appearance.ts` (per viewer, localStorage, `<html data-canvas>`);
 * this is only its React face, kept out of Settings.tsx so the new editor shell (E00) can mount the same control.
 * Warm is the default. Boot applies the stored tone before the first render (main.tsx), so the canvas never
 * shows warm first.
 */
import { useCallback, useState } from "react";
import { getCanvasTone, setCanvasTone, ToggleGroup, type CanvasTone, type ToggleOption } from "../kit/index.js";

const OPTIONS: ReadonlyArray<ToggleOption<CanvasTone>> = [
  { value: "warm", label: "Warm" },
  { value: "neutral", label: "Neutral" },
];

/** The viewer's canvas tone and a setter that shows it at once and remembers it. */
export function useCanvasTone(): [CanvasTone, (tone: CanvasTone) => void] {
  const [tone, setTone] = useState<CanvasTone>(getCanvasTone);
  const choose = useCallback((next: CanvasTone) => {
    setCanvasTone(next);
    setTone(getCanvasTone());
  }, []);
  return [tone, choose];
}

/** The Warm / Neutral segmented control. */
export function CanvasToneControl({ className }: { className?: string }) {
  const [tone, choose] = useCanvasTone();
  return (
    <ToggleGroup<CanvasTone>
      aria-label="Canvas"
      value={tone}
      onValueChange={choose}
      options={OPTIONS}
      {...(className ? { className } : {})}
    />
  );
}
