/**
 * Caps for user-supplied values quoted back in MCP tool results (#1062). A tool result goes
 * straight into the calling agent's context, so an error like "No tokens match <query>" must
 * never echo a 10 MB argument (or a core error message that embeds one) in full.
 */

/** Longest user-supplied value quoted in a result, in characters. */
export const QUOTE_MAX = 200;
/** Longest error message (from core, git, gh, …) passed through to a result. */
export const MESSAGE_MAX = 2000;

/** `s`, cut to `max` characters with a note saying how much was left out. */
export function clip(s: string, max = MESSAGE_MAX): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max)}… (${s.length - max} more characters)`;
}

/** A user-supplied value as a JSON string literal, cut to `max` characters first. */
export function quote(v: unknown, max = QUOTE_MAX): string {
  const s = typeof v === "string" ? v : String(JSON.stringify(v));
  if (s.length <= max) return JSON.stringify(s);
  return `${JSON.stringify(s.slice(0, max))}… (${s.length} characters)`;
}
