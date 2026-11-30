/**
 * SY-2 (master doc › E14 System, "Focus and screen readers"): the selection is announced with the frame it is on, that
 * frame's size and its theme: "StatusPill, component, on Invoices, md, light. 3 like this."
 *
 * The words are the frame header's own (FR-5's size chip, FR-6's theme chip), read the way those chips read them, so
 * what is said and what is shown agree: the size is the chip's name without the width ("md" for "md · 1280", "Tablet"
 * for a preset, the device in Simple, "1100 px" when no breakpoint names the width), from the frame's viewport or,
 * before the host has said, its width on the canvas; the theme is said only where the theme chip shows (the app has a
 * dark mode, and the frame is not a draft), System until the host has said otherwise.
 */
import type { Frame } from "../doc.js";
import type { AppViewports, FrameFacts } from "../frames/facts.js";
import { hasThemeChip, sizeLabel, themeLabel } from "../frames/sizes.js";

export function frameWords(frame: Pick<Frame, "w" | "draft">, facts: FrameFacts | null, viewports: AppViewports, simple: boolean): string[] {
  const words: string[] = [];
  const w = facts?.viewport ?? frame.w;
  if (Number.isFinite(w) && w > 0) {
    const name = sizeLabel(w, viewports, simple).split(" · ")[0]!;
    words.push(name === String(w) ? `${w} px` : name);
  }
  if (hasThemeChip(viewports) && !frame.draft) {
    const theme = facts?.theme ?? "system";
    words.push(theme === "system" ? "system theme" : themeLabel(theme).toLowerCase());
  }
  return words;
}
