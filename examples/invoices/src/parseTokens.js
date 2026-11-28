/**
 * Parse CSS custom properties (`--name: value;`) into `{ name: value }`.
 * The first declaration of a name wins (like Inspa's token discovery), so a
 * theme block later in the file (`[data-theme="dark"]`) doesn't override it.
 * Plain JS so both the Node script and the TS tests can import it.
 * @param {string} css
 * @returns {Record<string, string>}
 */
export function parseTokens(css) {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  /** @type {Record<string, string>} */
  const out = {};
  for (const m of withoutComments.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    if (!(m[1] in out)) out[m[1]] = m[2].trim().replace(/\s+/g, " ");
  }
  return out;
}
