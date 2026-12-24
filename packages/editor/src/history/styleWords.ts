/** A project token, as `getTokens` lists it (only what naming needs). */
export interface NamedToken {
  name: string;
  value: string;
}

const WORDS: Record<string, string> = {
  background: "Background",
  "background-color": "Background",
  color: "Text color",
  "border-color": "Border color",
  "border-radius": "Corner radius",
  "font-size": "Text size",
  "font-weight": "Weight",
  "line-height": "Line height",
  "letter-spacing": "Letter spacing",
  "box-shadow": "Shadow",
  "row-gap": "Row gap",
  "column-gap": "Column gap",
  "min-height": "Min height",
  "max-width": "Max width",
  "min-width": "Min width",
  "max-height": "Max height",
};

/** `backgroundColor` → `background-color`; `--x` and kebab names stay as they are. */
const kebab = (p: string) => (p.startsWith("--") ? p : p.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).toLowerCase());

/** A property's name in words: `background-color` → "Background", `padding-top` → "Padding top". */
export function propWords(prop: string): string {
  const k = kebab(prop.trim());
  if (k.startsWith("--")) return k.slice(2);
  const known = WORDS[k];
  if (known) return known;
  const s = k.replace(/-/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const norm = (v: string) => v.trim().toLowerCase().replace(/\s+/g, " ");

/** A value by token name: `var(--space-2, 8px)` → `space-2`; a raw value matching a token → its name; else itself. */
export function valueWords(raw: string, tokens: readonly NamedToken[] = []): string {
  const v = raw
    .trim()
    .replace(/^(["'`])(.*)\1$/, "$2")
    .trim();
  const ref = /^var\(\s*--([\w-]+)\s*(?:,.*)?\)$/.exec(v);
  if (ref) return ref[1]!;
  const n = norm(v);
  const hit = tokens.find((t) => norm(t.value) === n);
  if (hit) return hit.name.replace(/^--/, "");
  return v;
}
