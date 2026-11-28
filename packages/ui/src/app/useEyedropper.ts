import { useState } from "react";
import type { AppCommandContext } from "../palette/index.js";
import type { Selection, StyleChange } from "../protocol.js";
import type { RightTab } from "../shell/RightPanel.js";
import type { ShortcutHandlers } from "./dispatch.js";

/** Eyedropper (#382): pick a colour on the canvas for the selection. */
export function useEyedropper({
  appUrl,
  selection,
  setInspected,
  showRight,
}: {
  appUrl: string | null | undefined;
  selection: Selection | null;
  /** The Inspector's setter: the pick becomes a pending change on the selection. */
  setInspected: (prop: string, raw: StyleChange | null) => void;
  showRight: (t: RightTab) => void;
}) {
  // Eyedropper (#382): the panel is open (pick mode while it says so).
  const [eyedropper, setEyedropper] = useState(false);
  const toggleEyedropper = () => setEyedropper((on) => !on && !!appUrl);
  /** The eyedropper's pick → a pending Inspector change on the selection (Apply makes the edit). */
  const takeEyedropperPick = (change: StyleChange) => {
    if (!selection) return;
    setInspected(change.prop, change);
    setEyedropper(false);
    showRight("inspector");
  };
  const shortcuts = {
    "eyedropper": () => {
      if (!appUrl && !eyedropper) return false;
      toggleEyedropper();
      return true;
    },
  } satisfies ShortcutHandlers;
  const commands = {
    eyedropperOn: eyedropper,
    toggleEyedropper,
  } satisfies Partial<AppCommandContext>;
  return { eyedropper, setEyedropper, toggleEyedropper, takeEyedropperPick, shortcuts, commands };
}
