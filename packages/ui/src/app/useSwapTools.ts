import { useEffect, useMemo, useState } from "react";
import type { InspaApi } from "../api.js";
import type { ComponentView } from "../components.js";
import type { AppCommandContext } from "../palette/index.js";
import type { Selection } from "../protocol.js";

/** Swap component (#405) and Replace image (#410): their pickers, for the one selected element. */
export function useSwapTools({
  api,
  selection,
  multiOn,
  componentView,
}: {
  api: InspaApi;
  selection: Selection | null;
  multiOn: boolean;
  componentView: ComponentView | null;
}) {
  /** Swap component (#405): the Library picker for the selected element. */
  const [swapOpen, setSwapOpen] = useState(false);
  /** Replace image (#410): the image picker for the selected `<img>`. */
  const [imageOpen, setImageOpen] = useState(false);
  // Swap component (#405): the selected element at its call site (an instance's `usage`, never a shared definition).
  const swapTarget = useMemo(
    () => (selection && !multiOn ? { src: selection.usage ?? selection.src, tag: selection.tag, ...(selection.usage && selection.component ? { component: selection.component } : {}) } : null),
    [selection, multiOn],
  );
  const canSwap = !!swapTarget && !!api.planSwap && !!api.swap && !componentView;
  useEffect(() => {
    if (!swapTarget) setSwapOpen(false);
  }, [swapTarget]);
  // Replace image (#410): the selected <img> itself (its src attribute lives there, not at a component's call site).
  const imageTarget = useMemo(() => (selection && !multiOn && /^(img|image)$/i.test(selection.tag) ? { src: selection.src, tag: selection.tag } : null), [selection, multiOn]);
  const canReplaceImage = !!imageTarget && !!api.imageSource && !!api.listImages && !!api.imageUrl && !!api.replaceImage && !componentView;
  useEffect(() => {
    if (!imageTarget) setImageOpen(false);
  }, [imageTarget]);
  const commands = {
    canSwap,
    openSwap: () => setSwapOpen(true),
    canReplaceImage,
    openReplaceImage: () => setImageOpen(true),
  } satisfies Partial<AppCommandContext>;
  return { swapOpen, setSwapOpen, imageOpen, setImageOpen, swapTarget, canSwap, imageTarget, canReplaceImage, commands };
}
