/**
 * The project's tokens as the drawn layers' custom properties (DX-20, #1997): what the source says, with any value
 * still being previewed on top (TK-2's instant preview), so a drawn layer filled with `{ token: "--brand-500" }`
 * follows a token edit as the live screens do: at once while it is typed, from the source once it is written, and
 * back again when the edit is undone. Pure, so the merge is tested without a canvas.
 */

/** The project's custom properties by name (`--brand-500` → its value); tokens without `--` aren't CSS properties. */
export function tokenVars(tokens: readonly { name: string; value: string }[]): Record<string, string> {
  return Object.fromEntries(tokens.filter((t) => t.name.startsWith("--")).map((t) => [t.name, t.value]));
}

/** `base` with each previewed value in place of the source's. The same object when nothing is previewed. */
export function withPreviews(base: Readonly<Record<string, string>>, previews: ReadonlyMap<string, string>): Readonly<Record<string, string>> {
  if (!previews.size) return base;
  const out: Record<string, string> = { ...base };
  for (const [name, value] of previews) out[name] = value;
  return out;
}

/** The session's place in its history, as one key: a new step, an undo or a redo each change it. */
export const historyKey = (s: { steps: readonly unknown[]; cur: number }): string => `${s.steps.length}:${s.cur}`;
