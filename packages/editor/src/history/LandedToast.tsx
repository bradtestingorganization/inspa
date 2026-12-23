/**
 * A landing's words (C11): the background notification and History say "Overdue rows louder landed". The landed toast
 * itself is gone: V3-09 says it on the run's own line, "Landed · See changes", for 4 s (runs/Runs.tsx).
 */
import { saidWords } from "@inspa/protocol";

/** "Overdue rows louder landed": the prompt, cut to a line. */
export function landedText(prompt: string): string {
  const p = saidWords(prompt).replace(/\s+/g, " ");
  return `${p.length > 48 ? `${p.slice(0, 47)}…` : p || "The run"} landed`;
}
