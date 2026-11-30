/**
 * SY-2 (master doc › E14 System, "Focus and screen readers"): the selection is announced with the frame it is on, that
 * frame's size and its theme: "StatusPill, component, on Invoices, md, light. 3 like this."
 *
 * The words are the frame header's own (FR-5's size chip, FR-6's theme chip), so what is said and what is shown agree:
 * the size is the chip's name without the width ("md" for "md · 1280", "Tablet" for a preset, the device in Simple,
 * "1100 px" when no breakpoint names the width); the theme is said only where the theme chip shows (the app has a dark
 * mode, and the frame is not a draft). Nothing is said for a frame the host has no facts about yet.
 */
import type { AppViewports, FrameFacts } from "../frames/facts.js";
import { hasThemeChip, sizeLabel, themeLabel } from "../frames/sizes.js";

export function frameWords(facts: FrameFacts | null, viewports: AppViewports, opts: { simple: boolean; draft?: boolean | undefined }): string[] {
  if (!facts) return [];
  const words: string[] = [];
  const w = facts.viewport;
  if (Number.isFinite(w) && w > 0) {
    const name = sizeLabel(w, viewports, opts.simple).split(" · ")[0]!;
    words.push(name === String(w) ? `${w} px` : name);
  }
  if (hasThemeChip(viewports) && !opts.draft) words.push(facts.theme === "system" ? "system theme" : themeLabel(facts.theme).toLowerCase());
  return words;
}
