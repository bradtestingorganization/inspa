/**
 * Token JSON round trip (#1505): read a W3C design-token JSON file (or a flat / nested
 * `tokens.json`) with the offset of every value, and write edits back as splices, so the
 * file keeps its key order, indentation, spacing and escapes byte for byte. A write that
 * changes nothing returns the input string itself.
 *
 * Token names follow `parseJsonTokens` (context.ts): the path of keys joined with `-`,
 * as a custom property: `{"color": {"accent": {"$value": "#2b59ff"}}}` is `--color-accent`.
 * Modes are `$extensions.mode.<id>` (or `.modes`), as `parseJsonTokens` reads them.
 * Aliases are W3C references: `"{color.brand}"` points at the token at that path.
 */
import { BASE_MODE } from "../token-themes.js";

/** One string or number value in the JSON text, with where it sits. */
interface JsonLeaf {
  /** Keys from the root to this value. */
  path: string[];
  /** Offsets of the value as written (quotes included for a string). */
  start: number;
  end: number;
  value: string;
  kind: "string" | "number";
}

/** One object in the JSON text: its path, braces and members (key spans and value ends). */
interface JsonObject {
  path: string[];
  open: number;
  close: number;
  members: Array<{ key: string; keyStart: number; keyEnd: number; valueEnd: number }>;
}

/** Where one mode of a JSON token is written. */
export interface JsonTokenDeclaration {
  /** `--color-accent`. */
  name: string;
  /** The path of the token's node: `["color", "accent"]`. */
  path: string[];
  /** {@link BASE_MODE} or a theme id. */
  mode: string;
  value: string;
  start: number;
  end: number;
  /** 1-based line. */
  line: number;
}

export interface JsonTokenScan {
  declarations: JsonTokenDeclaration[];
  /** Every object, keyed by its path joined with `\u0000`. */
  objects: Map<string, JsonObject>;
}

export class JsonTokenError extends Error {
  constructor(
    message: string,
    readonly reason: "invalid" | "not-found" | "no-mode" | "unsupported",
  ) {
    super(message);
    this.name = "JsonTokenError";
  }
}

const key = (p: readonly string[]) => p.join("\u0000");

/** Parse `text` as JSON, recording every leaf value and object with offsets. Throws on bad JSON. */
function scanJson(text: string): { leaves: JsonLeaf[]; objects: Map<string, JsonObject> } {
  const leaves: JsonLeaf[] = [];
  const objects = new Map<string, JsonObject>();
  let i = 0;
  const ws = () => {
    while (i < text.length && " \t\n\r".includes(text[i]!)) i++;
  };
  const fail = (what: string): never => {
    throw new JsonTokenError(`Invalid JSON at offset ${i}: ${what}`, "invalid");
  };
  const str = (): string => {
    if (text[i] !== '"') fail("expected a string");
    const start = i++;
    while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    if (i >= text.length) fail("unterminated string");
    i++;
    return JSON.parse(text.slice(start, i)) as string;
  };
  const value = (path: string[]): void => {
    ws();
    const c = text[i];
    if (c === "{") {
      const obj: JsonObject = { path, open: i, close: -1, members: [] };
      objects.set(key(path), obj);
      i++;
      ws();
      if (text[i] === "}") {
        obj.close = i++;
        return;
      }
      for (;;) {
        ws();
        const keyStart = i;
        const k = str();
        const keyEnd = i;
        ws();
        if (text[i] !== ":") fail("expected :");
        i++;
        value([...path, k]);
        obj.members.push({ key: k, keyStart, keyEnd, valueEnd: i });
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] !== "}") fail("expected , or }");
        obj.close = i++;
        return;
      }
    }
    if (c === "[") {
      i++;
      ws();
      let n = 0;
      if (text[i] === "]") {
        i++;
        return;
      }
      for (;;) {
        value([...path, String(n++)]);
        ws();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] !== "]") fail("expected , or ]");
        i++;
        return;
      }
    }
    if (c === '"') {
      const start = i;
      const v = str();
      leaves.push({ path, start, end: i, value: v, kind: "string" });
      return;
    }
    const m = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|^(?:true|false|null)/.exec(text.slice(i, i + 64));
    if (!m) fail("unexpected character");
    const start = i;
    i += m![0].length;
    if (/^-?\d/.test(m![0])) leaves.push({ path, start, end: i, value: m![0], kind: "number" });
  };
  value([]);
  ws();
  if (i < text.length) fail("trailing characters");
  return { leaves, objects };
}

/** 1-based line of offset `at`. */
function lineOf(text: string, at: number): number {
  let n = 1;
  for (let i = 0; i < at; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

const isModeKey = (k: string | undefined) => k === "mode" || k === "modes";

/**
 * Every token declaration in a tokens JSON text, the way `parseJsonTokens` reads the file:
 * a `$value` / `value` (string or number) makes its object a token (base mode), its
 * `$extensions.mode.<id>` leaves its other modes; any other leaf whose path has no `$` key
 * is a flat token. Throws JsonTokenError("invalid") on bad JSON.
 */
export function scanJsonTokens(text: string): JsonTokenScan {
  const { leaves, objects } = scanJson(text);
  const tokenNodes = new Set<string>();
  const declarations: JsonTokenDeclaration[] = [];
  const nameOf = (p: readonly string[]) => `--${p.join("-").replace(/^-+/, "")}`;
  // Token nodes first: `$value` wins over `value`, as in parseJsonTokens.
  for (const obj of objects.values()) {
    const own = (k: string) =>
      leaves.find((l) => l.path.length === obj.path.length + 1 && l.path[l.path.length - 1] === k && key(l.path.slice(0, -1)) === key(obj.path));
    const v = own("$value") ?? own("value");
    if (!v || obj.path.some((k) => k.startsWith("$")) || obj.path.length === 0) continue;
    // A token node inside another token node is not read (parseJsonTokens stops at the outer one).
    if ([...tokenNodes].some((t) => key(obj.path).startsWith(`${t}\u0000`))) continue;
    tokenNodes.add(key(obj.path));
    declarations.push({ name: nameOf(obj.path), path: obj.path, mode: BASE_MODE, value: v.value, start: v.start, end: v.end, line: lineOf(text, v.start) });
  }
  for (const l of leaves) {
    const owner = [...tokenNodes].find((t) => key(l.path).startsWith(`${t}\u0000`));
    if (owner !== undefined) {
      // A mode value: <token>.$extensions.mode.<id>
      const node = owner.split("\u0000");
      const rest = l.path.slice(node.length);
      if (rest.length === 3 && rest[0] === "$extensions" && isModeKey(rest[1])) {
        declarations.push({ name: nameOf(node), path: node, mode: rest[2]!, value: l.value, start: l.start, end: l.end, line: lineOf(text, l.start) });
      }
      continue;
    }
    if (l.path.length === 0 || l.path.some((k) => k.startsWith("$"))) continue;
    // Inside an array: parseJsonTokens skips arrays.
    if (!objects.has(key(l.path.slice(0, -1)))) continue;
    declarations.push({ name: nameOf(l.path), path: l.path, mode: BASE_MODE, value: l.value, start: l.start, end: l.end, line: lineOf(text, l.start) });
  }
  declarations.sort((a, b) => a.start - b.start);
  return { declarations, objects };
}

/** The value as it goes back into the file, in the kind it had (a number stays a number). */
function encode(value: string, kind: "string" | "number"): string {
  if (kind === "number" && /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) return value;
  return JSON.stringify(value);
}

/** The indentation of the line holding offset `at`. */
function indentAt(text: string, at: number): string {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))![0];
}

/** The indentation one level in, guessed from the file (two spaces when it can't tell). */
function indentUnit(text: string): string {
  const m = /\n([ \t]+)\S/.exec(text);
  return m ? m[1]! : "  ";
}

/**
 * `text` with one mode of token `name` set to `value`: only that value's characters change.
 * A mode the token has no value for gets one, in its `$extensions.mode` object (created after
 * the token's last member when missing). The same value: `text` unchanged.
 * Throws JsonTokenError("not-found" | "no-mode").
 */
export function setJsonTokenValue(text: string, name: string, value: string, mode: string = BASE_MODE): string {
  const scan = scanJsonTokens(text);
  const decls = scan.declarations.filter((d) => d.name === name);
  if (!decls.length) throw new JsonTokenError(`${name} isn't declared in this tokens file`, "not-found");
  const target = decls.find((d) => d.mode === mode) ?? (mode === "light" ? decls.find((d) => d.mode === BASE_MODE) : undefined);
  if (target) {
    if (target.value === value) return text;
    const kind = text[target.start] === '"' ? "string" : "number";
    return text.slice(0, target.start) + encode(value, kind) + text.slice(target.end);
  }
  const base = decls.find((d) => d.mode === BASE_MODE)!;
  const node = scan.objects.get(key(base.path));
  // A flat token (`"color-bg": "#fff"`) has no object to hold modes.
  if (!node || !node.members.some((m) => m.key === "$value" || m.key === "value")) {
    throw new JsonTokenError(`${name} is a plain value in this tokens file, so it has no place for a ${mode} value; nothing was written`, "no-mode");
  }
  const modes = scan.objects.get(key([...base.path, "$extensions", "mode"])) ?? scan.objects.get(key([...base.path, "$extensions", "modes"]));
  const entry = `${JSON.stringify(mode)}: ${JSON.stringify(value)}`;
  const insertAfter = (obj: JsonObject, member: string): string => {
    const last = obj.members[obj.members.length - 1];
    if (!last) return `${text.slice(0, obj.open + 1)} ${member} ${text.slice(obj.close)}`;
    const oneLine = !text.slice(obj.open, obj.close).includes("\n");
    if (oneLine) return `${text.slice(0, last.valueEnd)}, ${member}${text.slice(last.valueEnd)}`;
    return `${text.slice(0, last.valueEnd)},\n${indentAt(text, last.keyStart)}${member}${text.slice(last.valueEnd)}`;
  };
  if (modes) return insertAfter(modes, entry);
  const ext = scan.objects.get(key([...base.path, "$extensions"]));
  if (ext) return insertAfter(ext, `"mode": { ${entry} }`);
  return insertAfter(node, `"$extensions": { "mode": { ${entry} } }`);
}

/** `"{color.brand}"` → `--color-brand`; anything else → null. */
export function jsonAliasTarget(value: string): string | null {
  const m = /^\{([^{}]+)\}$/.exec(value.trim());
  return m ? `--${m[1]!.split(".").join("-")}` : null;
}

/**
 * `text` with token `from` renamed to `to` in the JSON structure: the defining key when the
 * token is nested and the new name keeps its group (`--color-accent` → `--color-primary`
 * renames the `accent` key), and every `{color.accent}` alias. Returns `text` when nothing in
 * it names the token this way. Throws JsonTokenError("unsupported") when this file defines
 * `from` under a group the new name leaves (no rename by text can move a token between groups).
 */
export function renameJsonTokenInText(text: string, from: string, to: string): string {
  let scan: JsonTokenScan;
  try {
    scan = scanJsonTokens(text);
  } catch {
    return text;
  }
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const defs = scan.declarations.filter((d) => d.name === from && d.mode === BASE_MODE);
  let fromPath: string[] | undefined;
  let toPath: string[] | undefined;
  for (const d of defs) {
    if (d.path.length < 2) continue; // flat keys are renamed as quoted names by renameTokenInText
    const group = d.path.slice(0, -1);
    const prefix = `--${group.join("-")}-`;
    if (!to.startsWith(prefix) || to.length === prefix.length) {
      throw new JsonTokenError(`${from} sits in the "${group.join(".")}" group, and ${to} would move it out of it`, "unsupported");
    }
    const parent = scan.objects.get(key(group));
    const member = parent?.members.find((m) => m.key === d.path[d.path.length - 1]);
    if (!member) continue;
    const newKey = to.slice(prefix.length);
    if (parent!.members.some((m) => m.key === newKey)) throw new JsonTokenError(`The "${group.join(".")}" group already has ${newKey}`, "unsupported");
    edits.push({ start: member.keyStart, end: member.keyEnd, text: JSON.stringify(newKey) });
    fromPath = d.path;
    toPath = [...group, newKey];
  }
  // Aliases: `{a.b}` whose path names `from`. Use the defining path when this file has it;
  // otherwise any alias whose dotted path joins to the old name.
  for (const d of scan.declarations) {
    const target = jsonAliasTarget(d.value);
    if (target !== from) continue;
    const dotted = /^\{([^{}]+)\}$/.exec(d.value.trim())![1]!;
    let next: string;
    if (fromPath && toPath && dotted === fromPath.join(".")) next = toPath.join(".");
    else {
      const parts = dotted.split(".");
      const group = parts.slice(0, -1);
      const prefix = `--${group.join("-")}${group.length ? "-" : ""}`;
      if (!to.startsWith(prefix) || to.length === prefix.length) continue;
      next = [...group, to.slice(prefix.length)].join(".");
    }
    const raw = text.slice(d.start, d.end);
    edits.push({ start: d.start, end: d.end, text: raw.replace(`{${dotted}}`, `{${next}}`) });
  }
  if (!edits.length) return text;
  let out = text;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/**
 * `text` with a new token at `name` (base value `value`, more `modes` optional), added at the end
 * of its group when the group exists (`--color-brand-2` goes in `color.brand` or `color`), in the
 * W3C shape the group's other tokens use (`{"$value": …}` or a plain value). Throws
 * JsonTokenError("invalid") when the name is already declared.
 */
export function addJsonToken(text: string, name: string, value: string): string {
  const scan = scanJsonTokens(text);
  if (scan.declarations.some((d) => d.name === name)) throw new JsonTokenError(`The design system already has ${name}`, "invalid");
  const bare = name.slice(2);
  // The deepest object whose path joined with `-` prefixes the name.
  let best: JsonObject | undefined;
  for (const obj of scan.objects.values()) {
    if (obj.path.some((k) => k.startsWith("$"))) continue;
    if (scan.declarations.some((d) => key(d.path) === key(obj.path))) continue; // a token node
    const p = obj.path.join("-");
    if (obj.path.length && !bare.startsWith(`${p}-`)) continue;
    if (!best || obj.path.length > best.path.length) best = obj;
  }
  if (!best) throw new JsonTokenError("This tokens file has no top-level object", "invalid");
  const k = best.path.length ? bare.slice(best.path.join("-").length + 1) : bare;
  const sibling = scan.declarations.find((d) => d.mode === BASE_MODE && key(d.path.slice(0, -1)) === key(best!.path));
  const w3c = sibling ? scan.objects.has(key(sibling.path)) : scan.declarations.some((d) => scan.objects.has(key(d.path)));
  const member = `${JSON.stringify(k)}: ${w3c ? `{ "$value": ${JSON.stringify(value)} }` : JSON.stringify(value)}`;
  const last = best.members[best.members.length - 1];
  if (!last) {
    const indent = indentAt(text, best.open);
    return `${text.slice(0, best.open + 1)}\n${indent}${indentUnit(text)}${member}\n${indent}${text.slice(best.close)}`;
  }
  return `${text.slice(0, last.valueEnd)},\n${indentAt(text, last.keyStart)}${member}${text.slice(last.valueEnd)}`;
}
