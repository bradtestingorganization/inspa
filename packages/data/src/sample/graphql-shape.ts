/**
 * What a GraphQL request wants back, read out of the request itself: it names every field, so no type of the app is
 * needed. A name says whether it is a list (`products`, `edges`, `nodes`, or it is asked for `first: 10`).
 */
import type { Shape } from "../shape.js";

interface Field {
  name: string;
  /** The name it has in the answer. */
  as: string;
  args: string;
  sub: Field[] | null;
}

const TOKEN = /"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|#[^\n]*|\.\.\.|[A-Za-z_]\w*|-?\d[\d.eE+-]*|[{}()[\]:$!=@|&]/g;

/** The fields each operation and fragment of the text asks for. */
function parse(text: string): { operations: Array<{ name: string | null; fields: Field[] }> } | null {
  const tokens = [...text.matchAll(TOKEN)].map((m) => m[0]).filter((t) => !t.startsWith("#"));
  let i = 0;
  const fragments = new Map<string, () => Field[]>();
  const operations: Array<{ name: string | null; at: number }> = [];
  const skip = (open: string, close: string): string => {
    const from = i;
    let depth = 0;
    do {
      if (tokens[i] === open) depth++;
      else if (tokens[i] === close) depth--;
      i++;
    } while (depth > 0 && i < tokens.length);
    return tokens.slice(from, i).join(" ");
  };
  const directives = () => {
    while (tokens[i] === "@") {
      i += 2;
      if (tokens[i] === "(") skip("(", ")");
    }
  };
  const selection = (seen: readonly string[]): Field[] => {
    const out: Field[] = [];
    i++; // {
    while (i < tokens.length && tokens[i] !== "}") {
      if (tokens[i] === "...") {
        i++;
        if (tokens[i] === "on" || tokens[i] === "{" || tokens[i] === "@") {
          if (tokens[i] === "on") i += 2;
          directives();
          out.push(...selection(seen));
          continue;
        }
        const name = tokens[i++]!;
        directives();
        const back = i;
        if (!seen.includes(name)) out.push(...(fragments.get(name)?.() ?? []));
        i = back;
        continue;
      }
      let name = tokens[i++]!;
      const as = name;
      if (tokens[i] === ":") {
        name = tokens[i + 1]!;
        i += 2;
      }
      const args = tokens[i] === "(" ? skip("(", ")") : "";
      directives();
      out.push({ name, as, args, sub: tokens[i] === "{" ? selection(seen) : null });
    }
    i++; // }
    return out;
  };
  // Where everything starts first: a fragment can come after the operation that uses it.
  while (i < tokens.length) {
    if (tokens[i] === "fragment") {
      const name = tokens[i + 1]!;
      i += 4;
      directives();
      const at = i;
      let busy = false;
      fragments.set(name, () => {
        if (busy) return [];
        busy = true;
        i = at;
        const fields = selection([name]);
        busy = false;
        return fields;
      });
      skip("{", "}");
    } else if (/^(?:query|mutation|subscription)$/.test(tokens[i]!)) {
      i++;
      const name = /^\w+$/.test(tokens[i] ?? "") ? tokens[i++]! : null;
      if (tokens[i] === "(") skip("(", ")");
      directives();
      if (tokens[i] !== "{") return null;
      operations.push({ name, at: i });
      skip("{", "}");
    } else if (tokens[i] === "{") {
      operations.push({ name: null, at: i });
      skip("{", "}");
    } else return null;
  }
  return { operations: operations.map((o) => ((i = o.at), { name: o.name, fields: selection([]) })) };
}

const LIST = /^(?:edges|nodes|items|results)$|(?:[^s]s|ies|sses|[Ll]ist|People|people|Children|children)$/;
const ONE =
  /(?:address|status|details|settings|options|preferences|stats|analytics|news|totals|canvas|metrics|progress|access|business|process|class|previous|has|is)$/i;

function shapeOf(fields: Field[]): Shape {
  const props: Record<string, Shape> = {};
  for (const f of fields) {
    if (f.name === "__typename") continue;
    if (!f.sub) {
      props[f.as] = /^(?:has|is|can)[A-Z]|^(?:available|enabled|active)/.test(f.name) ? { type: "boolean" } : { type: "any" };
      continue;
    }
    const inner = shapeOf(f.sub);
    const connection = f.sub.some((s) => s.name === "edges" || s.name === "nodes");
    // `selectedOptions { name value }`: a list of pairs, whatever it is called.
    const pairs = f.sub.some((s) => s.name === "value") && f.sub.some((s) => /^(?:name|key|label)$/.test(s.name));
    const list = !connection && ((LIST.test(f.name) && (pairs || !ONE.test(f.name))) || /\b(?:first|last|limit|take)\s*:/.test(f.args));
    const had = props[f.as];
    const whole: Shape = list ? { type: "array", items: inner } : inner;
    // The same field asked for in two fragments: both halves.
    if (had?.type === "object" && whole.type === "object")
      props[f.as] = { ...had, props: { ...had.props, ...whole.props }, required: [...new Set([...had.required, ...whole.required])] };
    else props[f.as] = whole;
  }
  return { type: "object", props, required: Object.keys(props) };
}

/** The shape of `data` for the operation `name` of a request (its only one when it has no name), or null when it can't be read. */
export function graphqlShape(query: string, name: string | null): Shape | null {
  try {
    const all = parse(query)?.operations ?? [];
    const op = all.find((o) => o.name === name) ?? (all.length === 1 ? all[0] : undefined);
    return op ? shapeOf(op.fields) : null;
  } catch {
    return null;
  }
}
