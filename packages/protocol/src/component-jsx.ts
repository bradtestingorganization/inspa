/**
 * The code of a component as it is set in the Library: a small use of it with some props and words changed. The editor
 * shows it and the daemon writes it, so both come from here.
 */

export type JsxPropValue = string | number | boolean;

const attr = (name: string, v: JsxPropValue): string => {
  if (typeof v === "number") return `${name}={${v}}`;
  if (typeof v === "boolean") return v ? name : `${name}={false}`;
  return /[\r\n\\"{}]/.test(v) ? `${name}={${JSON.stringify(v)}}` : `${name}="${v}"`;
};

/** Past the string or `{…}` that starts at `i`. */
function pastValue(code: string, i: number): number {
  const open = code[i];
  if (open === '"' || open === "'") return code.indexOf(open, i + 1) + 1;
  let depth = 0;
  for (; i < code.length; i++) {
    const c = code[i]!;
    if (c === '"' || c === "'" || c === "`") i = code.indexOf(c, i + 1);
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i + 1;
    if (i < 0) break;
  }
  return code.length;
}

/** `jsx` with `props` set on its first `<tag>`, and `words` inside it when only words were there. */
export function componentJsx(jsx: string, tag: string, props: Readonly<Record<string, JsxPropValue>>, words?: string): string {
  const at = new RegExp(`<${tag.replace(/\./g, "\\.")}(?=[\\s/>])`).exec(jsx);
  if (!at) return jsx;
  const start = at.index + at[0].length;
  const left = { ...props };
  let out = jsx.slice(0, start);
  let i = start;
  for (;;) {
    const space = /^\s*/.exec(jsx.slice(i))![0];
    const name = /^[\w-]+/.exec(jsx.slice(i + space.length))?.[0];
    if (!name) break;
    let end = i + space.length + name.length;
    if (jsx[end] === "=") end = pastValue(jsx, end + 1);
    out += space + (name in left ? attr(name, left[name]!) : jsx.slice(i + space.length, end));
    delete left[name];
    i = end;
  }
  for (const [name, v] of Object.entries(left)) out += ` ${attr(name, v)}`;
  const rest = jsx.slice(i);
  if (words !== undefined) {
    const inside = new RegExp(`^(\\s*>)([^<{]*)(</${tag.replace(/\./g, "\\.")}>)`).exec(rest);
    const text = /[{}<>\r\n]/.test(words) || words !== words.trim() ? `{${JSON.stringify(words)}}` : words;
    if (inside) return out + inside[1] + text + inside[3] + rest.slice(inside[0].length);
  }
  return out + rest;
}
