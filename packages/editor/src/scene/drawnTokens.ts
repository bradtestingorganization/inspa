/**
 * The project's tokens as the drawn layers' custom properties (DX-20, #1997): what the source says, with any value
 * still being previewed on top (TK-2's instant preview), so a drawn layer filled with `{ token: "--brand-500" }`
 * follows a token edit as the live screens do: at once while it is typed, from the source once it is written, and
 * back again when the edit is undone. Pure, so the merge is tested without a canvas.
 */

/** A token as `/api/tokens` lists it: per-theme values (`{ dark: "#5b7cff" }`) when a theme overrides it. */
export type ThemedToken = { name: string; value: string; themes?: Readonly<Record<string, string>> };

/**
 * The project's custom properties by name (`--brand-500` → its value); tokens without `--` aren't CSS properties. With
 * `theme` (the editor's own, `dark`), a token's value for that theme is drawn where the project gives one, so a
 * dark-mode edit shows on drawn layers in a dark editor as it does on dark screens.
 */
export function tokenVars(tokens: readonly ThemedToken[], theme?: string): Record<string, string> {
  return Object.fromEntries(tokens.filter((t) => t.name.startsWith("--")).map((t) => [t.name, (theme && t.themes?.[theme]) || t.value]));
}

/** The editor's theme as drawn layers read tokens for it: `dark` when the editor is dark, else none (the base values). */
export function editorTheme(doc: Document = document): "dark" | undefined {
  const attr = doc.documentElement.getAttribute("data-theme");
  if (attr === "dark") return "dark";
  if (attr === "light") return undefined;
  return doc.defaultView?.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : undefined;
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
