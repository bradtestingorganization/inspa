/**
 * Slots (Figma / Webflow slots, competitor audit gap #2): the JSX an instance puts in its
 * component's slot props, read and rewritten at the call site. No agent: every edit is a
 * deterministic, formatting-preserving splice, like Swap and instance props.
 *
 * A slot is the element's `children`, or a prop the component types as JSX (`ReactNode`,
 * `ReactElement`, `JSX.Element`, `*Slot`, a render prop; see `ComponentProp.slot` in
 * ../components.ts). At a call site:
 *
 *   <Card title={<Heading>Invoices</Heading>} footer={<><Button /><Button /></>}>
 *     Paid this month
 *     <Badge tone="success" />
 *   </Card>
 *
 *   readJsxSlots(code, file, line, col, card)
 *     → children: [text "Paid this month", element <Badge> at file:3:5]
 *       title: [element <Heading>], footer: [element <Button>, element <Button>]
 *
 * Edits ({@link SlotOp}):
 * - `fill`: the slot's whole content becomes the new JSX (an empty slot gets it; a self-closing
 *   `<Card />` gets a closing tag; an unset prop is added as `name={<X />}`).
 * - `insert`: the new JSX goes after the slot's last item (on its own line when the items are one
 *   per line). A prop holding one element becomes a fragment, `footer={<><A /><B /></>}`.
 * - `replace`: item `index` becomes the new JSX.
 * - `text`: item `index` (a text item), or the whole slot, becomes plain text.
 * - `clear`: item `index` is removed (its line too, when it had one), or the whole slot: the
 *   children go and the element closes itself (`<Card />`), or the prop is removed. A required slot
 *   is never cleared (`required`).
 * - `move`: item `index` and item `to` trade places; everything between them stays.
 *
 * Refused, with a reason, so the UI can hand the change to the agent with a precise instruction:
 * `code` (the slot is a render function or other code, not JSX), `not-text`, `required`,
 * `name-clash`, `not-found`, `invalid`.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import ts from "typescript";
import { type CatalogComponent, type ComponentProp, componentCatalog } from "../components.js";
import { loadConfig, resolveInsideRoot } from "../context.js";
import { buildFileDiff, type FileDiff } from "./diff.js";
import {
  bareSpecifier,
  importBinding,
  importSpecifier,
  importStatementEdit,
  type InsertImport,
  type InsertPropValue,
  isDefaultExport,
  jsxFor,
} from "./insert.js";
import { escapeJsxText, findJsxElement, renderedJsxText } from "./text.js";
import { showsChildren, type Splice } from "./swap.js";
import { assertInDesignerScope } from "../designer-scope.js";
import { commitSource, readResolved, resolveSource } from "../source-resolve.js";

export type SlotRefusal = "code" | "not-text" | "required" | "name-clash" | "not-found" | "invalid" | "unchanged";

/** Thrown when a slot edit can't be written in place. */
export class SlotEditError extends Error {
  readonly reason: SlotRefusal;
  constructor(reason: SlotRefusal, message: string) {
    super(message);
    this.name = "SlotEditError";
    this.reason = reason;
  }
}

/** Refusals the agent can still do (the UI then asks the agent, with a precise instruction). */
export function slotNeedsAgent(reason: string | undefined): boolean {
  return reason === "code" || reason === "name-clash" || reason === "not-text";
}

export interface SlotItem {
  /** `element` (a JSX element or fragment), `text` (plain text) or `expression` (code in braces). */
  kind: "element" | "text" | "expression";
  /** element: the tag as written (`Badge`, `span`; empty for a fragment `<>…</>`). */
  tag?: string;
  /** text: the text as it renders. expression: its source, on one line (cut at 80 characters). */
  text?: string;
  /** element: `file:line:col` of its tag, the overlay's `data-inspa-usage` / `data-inspa-src` stamp. */
  src?: string;
  /** element: a component (PascalCase tag). */
  component?: boolean;
}

export interface SlotInfo {
  /** `children`, or the prop's name. */
  name: string;
  kind: "children" | "prop";
  /** A render prop (`renderItem={(x) => <Row />}`): code, edited by the agent. */
  render: boolean;
  /** Declared by the component (its prop types, or children through HTML attributes / PropsWithChildren). */
  declared: boolean;
  /** The type as written in the component, when declared. */
  type?: string;
  description?: string;
  /** The component needs it (not optional, no default): Clear is refused. */
  required: boolean;
  /** How the call site writes it: nothing, JSX (elements and text), a string, or other code. */
  written: "empty" | "jsx" | "text" | "code";
  items: SlotItem[];
  /** Fill, Add, Replace, Edit text and Move are written in place (false: code, ask the agent). */
  editable: boolean;
  /** 1-based line of the attribute, or of the first child. */
  line?: number;
}

export interface JsxSlotsInfo {
  /** The instance's tag as written. */
  tag: string;
  slots: SlotInfo[];
}

/** One edit of one slot. `jsx` is built by the server from a catalog component (never sent by the client). */
export type SlotOp =
  | { op: "fill"; slot: string; jsx: string }
  | { op: "insert"; slot: string; jsx: string }
  | { op: "replace"; slot: string; index: number; jsx: string }
  | { op: "text"; slot: string; text: string; index?: number }
  | { op: "clear"; slot: string; index?: number }
  | { op: "move"; slot: string; index: number; to: number };

/** What the rewrite knows about the component (its declared props). */
export type SlotComponent = Pick<CatalogComponent, "props" | "extends">;

type JsxNode = ts.JsxElement | ts.JsxSelfClosingElement;

function scriptKind(file: string): ts.ScriptKind {
  if (/\.tsx$/i.test(file)) return ts.ScriptKind.TSX;
  if (/\.ts$/i.test(file)) return ts.ScriptKind.TS;
  return ts.ScriptKind.JSX;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const short = (s: string) => (s.length > 80 ? `${s.slice(0, 77)}…` : s);

function locate(code: string, file: string, line: number, column: number): { sf: ts.SourceFile; el: JsxNode } {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, scriptKind(file));
  const el = findJsxElement(sf, line, column);
  if (!el) throw new SlotEditError("not-found", `No JSX element starts at ${file}:${line}:${column}; the file may have changed. Reload the app and try again.`);
  return { sf, el };
}

function openingOf(el: JsxNode): ts.JsxOpeningElement | ts.JsxSelfClosingElement {
  return ts.isJsxElement(el) ? el.openingElement : el;
}

function lineStart(code: string, pos: number): number {
  return code.lastIndexOf("\n", pos - 1) + 1;
}

function lineEndAfterBreak(code: string, pos: number): number {
  const nl = code.indexOf("\n", pos);
  return nl < 0 ? code.length : nl + 1;
}

function ownLines(code: string, start: number, end: number): boolean {
  const before = code.slice(lineStart(code, start), start);
  const nl = code.indexOf("\n", end);
  const after = code.slice(end, nl < 0 ? code.length : nl);
  return /^[ \t]*$/.test(before) && /^[ \t]*\r?$/.test(after);
}

function indentOf(code: string, pos: number): string {
  return /^[ \t]*/.exec(code.slice(lineStart(code, pos)))![0];
}

function indentUnit(code: string): string {
  if (/^\t/m.test(code)) return "\t";
  let min = 0;
  for (const m of code.matchAll(/^( +)\S/gm)) if (!min || m[1]!.length < min) min = m[1]!.length;
  return " ".repeat(min || 2);
}

const eolOf = (code: string) => (code.includes("\r\n") ? "\r\n" : "\n");

function wsStart(code: string, pos: number): number {
  let i = pos;
  while (i > 0 && /[ \t\r\n]/.test(code[i - 1]!)) i--;
  return i;
}

/** An item of a JSX child list: the node and its range (text trimmed). */
interface Entry {
  node: ts.JsxChild;
  from: number;
  to: number;
  item: SlotItem;
}

function loc(sf: ts.SourceFile, file: string, pos: number): string {
  const p = sf.getLineAndCharacterOfPosition(pos);
  return `${file}:${p.line + 1}:${p.character + 1}`;
}

/** The items of a JSX child list (an element's or a fragment's children), whitespace and comments skipped. */
function entries(children: ts.NodeArray<ts.JsxChild>, sf: ts.SourceFile, file: string): Entry[] {
  const out: Entry[] = [];
  for (const c of children) {
    if (ts.isJsxText(c)) {
      if (c.containsOnlyTriviaWhiteSpaces) continue;
      const raw = c.getFullText(sf);
      const lead = raw.length - raw.trimStart().length;
      const trail = raw.length - raw.trimEnd().length;
      out.push({ node: c, from: c.pos + lead, to: c.end - trail, item: { kind: "text", text: renderedJsxText(raw).trim() } });
    } else if (ts.isJsxExpression(c)) {
      const e = c.expression;
      if (!e) continue; // `{/* a comment */}`
      const from = c.getStart(sf);
      if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) out.push({ node: c, from, to: c.end, item: { kind: "text", text: e.text } });
      else out.push({ node: c, from, to: c.end, item: { kind: "expression", text: short(oneLine(e.getText(sf))) } });
    } else {
      const from = c.getStart(sf);
      const tag = ts.isJsxFragment(c) ? "" : openingOf(c as JsxNode).tagName.getText(sf);
      out.push({ node: c, from, to: c.end, item: { kind: "element", tag, src: loc(sf, file, from), ...(/^[A-Z]/.test(tag) ? { component: true } : {}) } });
    }
  }
  return out;
}

function unparen(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

/** The last attribute named `name` (the one React uses). */
function attrOf(open: ts.JsxOpeningElement | ts.JsxSelfClosingElement, name: string): ts.JsxAttribute | undefined {
  let found: ts.JsxAttribute | undefined;
  for (const p of open.attributes.properties) if (ts.isJsxAttribute(p) && p.name.getText() === name) found = p;
  return found;
}

/** What a prop slot holds, as the edits need it. */
type PropContent =
  | { shape: "empty" }
  | { shape: "text"; attr: ts.JsxAttribute; text: string }
  | { shape: "element"; attr: ts.JsxAttribute; node: ts.JsxElement | ts.JsxSelfClosingElement; entry: Entry }
  | { shape: "fragment"; attr: ts.JsxAttribute; node: ts.JsxFragment; entries: Entry[] }
  | { shape: "code"; attr: ts.JsxAttribute; render: boolean; text: string };

function propContent(open: ts.JsxOpeningElement | ts.JsxSelfClosingElement, name: string, sf: ts.SourceFile, file: string): PropContent {
  const attr = attrOf(open, name);
  if (!attr) return { shape: "empty" };
  const init = attr.initializer;
  if (!init) return { shape: "code", attr, render: false, text: "true" };
  if (ts.isStringLiteral(init)) return { shape: "text", attr, text: init.text };
  if (ts.isJsxExpression(init) && init.expression) {
    const e = unparen(init.expression);
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return { shape: "text", attr, text: e.text };
    if (ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e)) {
      const [entry] = entries(ts.factory.createNodeArray([e as ts.JsxChild]), sf, file);
      return { shape: "element", attr, node: e, entry: entry! };
    }
    if (ts.isJsxFragment(e)) return { shape: "fragment", attr, node: e, entries: entries(e.children, sf, file) };
    const render = ts.isArrowFunction(e) || ts.isFunctionExpression(e);
    return { shape: "code", attr, render, text: short(oneLine(e.getText(sf))) };
  }
  // `name=<A />` (JSX element as an attribute value, rare) or anything else: code.
  return { shape: "code", attr, render: false, text: short(oneLine(init.getText(sf))) };
}

function isRequired(p: ComponentProp | undefined): boolean {
  return !!p && !p.optional && !p.inherited && p.default === undefined;
}

/** The slots of the instance at `file:line:column`: its children and the slot props its component declares or it writes as JSX. */
export function readJsxSlots(code: string, file: string, line: number, column: number, component?: SlotComponent): JsxSlotsInfo {
  const { sf, el } = locate(code, file, line, column);
  const open = openingOf(el);
  const slots: SlotInfo[] = [];
  const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(pos).line + 1;

  // children
  const childProp = component?.props.find((p) => p.name === "children");
  const kids = ts.isJsxElement(el) ? entries(el.children, sf, file) : [];
  const childrenDeclared = !!component && (!!childProp || showsChildren(component));
  if (childrenDeclared || kids.length || !component) {
    const render = childProp?.slot === "render";
    const written = kids.length === 0 ? "empty" : render || kids.every((k) => k.item.kind === "expression") ? "code" : "jsx";
    slots.push({
      name: "children",
      kind: "children",
      render,
      declared: childrenDeclared,
      ...(childProp?.type ? { type: childProp.type } : {}),
      ...(childProp?.description ? { description: childProp.description } : {}),
      required: isRequired(childProp),
      written,
      items: kids.map((k) => k.item),
      // Children that are only code (`{loading ? <A /> : <B />}`) hold logic a fill would delete: the agent's job.
      editable: !render && written !== "code",
      ...(kids[0] ? { line: lineOf(kids[0].from) } : {}),
    });
  }

  // declared slot props, in declaration order
  const seen = new Set<string>(["children"]);
  for (const p of component?.props ?? []) {
    if (!p.slot || seen.has(p.name)) continue;
    seen.add(p.name);
    slots.push(propSlot(open, p.name, p, sf, file));
  }
  // props written as JSX that the component's types don't show (e.g. they come from an imported type)
  for (const a of open.attributes.properties) {
    if (!ts.isJsxAttribute(a)) continue;
    const name = a.name.getText(sf);
    if (seen.has(name) || name === "key" || name === "ref") continue;
    const c = propContent(open, name, sf, file);
    if (c.shape === "element" || c.shape === "fragment" || (c.shape === "code" && c.render && c.text.includes("<"))) {
      seen.add(name);
      slots.push(propSlot(open, name, undefined, sf, file));
    }
  }
  return { tag: open.tagName.getText(sf), slots };
}

function propSlot(
  open: ts.JsxOpeningElement | ts.JsxSelfClosingElement,
  name: string,
  p: ComponentProp | undefined,
  sf: ts.SourceFile,
  file: string,
): SlotInfo {
  const c = propContent(open, name, sf, file);
  const render = p?.slot === "render" || (c.shape === "code" && c.render);
  const items: SlotItem[] =
    c.shape === "empty"
      ? []
      : c.shape === "text"
        ? [{ kind: "text", text: c.text }]
        : c.shape === "element"
          ? [c.entry.item]
          : c.shape === "fragment"
            ? c.entries.map((e) => e.item)
            : [{ kind: "expression", text: c.text }];
  const written = c.shape === "empty" ? "empty" : c.shape === "text" ? "text" : c.shape === "code" ? "code" : "jsx";
  return {
    name,
    kind: "prop",
    render,
    declared: !!p,
    ...(p?.type ? { type: p.type } : {}),
    ...(p?.description ? { description: p.description } : {}),
    required: isRequired(p),
    written,
    items,
    editable: !render && c.shape !== "code",
    ...(c.shape !== "empty" ? { line: sf.getLineAndCharacterOfPosition(c.attr.getStart(sf)).line + 1 } : {}),
  };
}

/** Text as a JSX child: escaped, or `{"…"}` when it has edge spaces or line breaks. */
function childText(text: string): string {
  if (!text) return '{""}';
  if (/[\r\n]/.test(text) || text !== text.trim()) return `{${JSON.stringify(text)}}`;
  return escapeJsxText(text);
}

/** A string attribute value: `"…"`, or `{"…"}` when JSX can't hold it as-is. */
function attrString(text: string): string {
  if (/[\r\n\\"]/.test(text)) return `{${JSON.stringify(text)}}`;
  return `"${text}"`;
}

function checkIndex(n: number, index: number | undefined, what: string): number {
  if (index === undefined || !Number.isInteger(index) || index < 0 || index >= n) {
    throw new SlotEditError("invalid", `${what} has no item ${index === undefined ? "" : index + 1}; reload and try again.`);
  }
  return index;
}

/** Splices that set a JSX child list (between `open` and `close`) to `text`, keeping one-per-line layout. */
function setChildList(code: string, from: number, to: number, ownLine: boolean, baseIndent: string, text: string): Splice {
  if (!ownLine) return { from, to, text };
  const eol = eolOf(code);
  return { from, to, text: `${eol}${baseIndent}${indentUnit(code)}${text}${eol}${baseIndent}` };
}

/** Insert `text` after the last of `list` (on its own line when the last one has its own). */
function appendAfter(code: string, last: Entry, text: string): Splice {
  if (ownLines(code, last.from, last.to)) {
    return { from: last.to, to: last.to, text: `${eolOf(code)}${indentOf(code, last.from)}${text}` };
  }
  return { from: last.to, to: last.to, text };
}

/** Remove one item: its whole line when it has one, else just its text. */
function removeEntry(code: string, e: Entry): Splice {
  if (ownLines(code, e.from, e.to)) return { from: lineStart(code, e.from), to: lineEndAfterBreak(code, e.to), text: "" };
  return { from: e.from, to: e.to, text: "" };
}

function swapEntries(code: string, list: Entry[], index: number, to: number, what: string): Splice[] {
  const a = list[checkIndex(list.length, index, what)]!;
  const b = list[checkIndex(list.length, to, what)]!;
  if (index === to) throw new SlotEditError("unchanged", "That item is already there.");
  return [
    { from: a.from, to: a.to, text: code.slice(b.from, b.to) },
    { from: b.from, to: b.to, text: code.slice(a.from, a.to) },
  ];
}

function textOfEntry(code: string, e: Entry, text: string, what: string): Splice {
  if (e.item.kind !== "text")
    throw new SlotEditError("not-text", `${what}'s item is ${e.item.kind === "element" ? `<${e.item.tag || ">"}…` : "code"}, not text.`);
  if (ts.isJsxText(e.node)) return { from: e.from, to: e.to, text: childText(text) };
  // `{"…"}`
  return { from: e.from, to: e.to, text: `{${JSON.stringify(text)}}` };
}

/** Overwriting code (`{loading ? <A /> : <B />}`, `{items.map(…)}`) would delete logic: that is the agent's job. */
function noCodeLost(list: Entry[], what: string): void {
  if (list.some((e) => e.item.kind === "expression"))
    throw new SlotEditError("code", `${what} include code (${list.find((e) => e.item.kind === "expression")!.item.text}), which a fill would delete.`);
}

/** The splices of a `children` edit. */
function childrenSplices(code: string, sf: ts.SourceFile, file: string, el: JsxNode, op: SlotOp, required: boolean): { splices: Splice[]; summary: string } {
  const open = openingOf(el);
  const tag = open.tagName.getText(sf);
  const what = `<${tag}>'s children`;
  if (ts.isJsxSelfClosingElement(el)) {
    // `<Card a="1" />` → `<Card a="1">…</Card>`
    const content = op.op === "fill" || op.op === "insert" ? op.jsx : op.op === "text" && op.index === undefined ? childText(op.text) : null;
    if (content === null) {
      if (op.op === "clear" && op.index === undefined) throw new SlotEditError("unchanged", `${what} are already empty.`);
      throw new SlotEditError("invalid", `${what} are empty; reload and try again.`);
    }
    const end = el.end;
    const closeAt = code.lastIndexOf("/>", end);
    const from = wsStart(code, closeAt);
    return { splices: [{ from, to: end, text: `>${content}</${tag}>` }], summary: summaryOf(op, "children", tag) };
  }
  const list = entries(el.children, sf, file);
  const inner = { from: el.openingElement.end, to: el.closingElement.getStart(sf) };
  const ownLine = /\n/.test(code.slice(inner.from, inner.to));
  const base = indentOf(code, el.getStart(sf));
  let splices: Splice[];
  switch (op.op) {
    case "fill":
      noCodeLost(list, what);
      splices = [setChildList(code, inner.from, inner.to, ownLine, base, op.jsx)];
      break;
    case "insert":
      splices = list.length ? [appendAfter(code, list[list.length - 1]!, op.jsx)] : [setChildList(code, inner.from, inner.to, ownLine, base, op.jsx)];
      break;
    case "replace": {
      const e = list[checkIndex(list.length, op.index, what)]!;
      noCodeLost([e], what);
      splices = [{ from: e.from, to: e.to, text: op.jsx }];
      break;
    }
    case "text":
      if (op.index === undefined) noCodeLost(list, what);
      splices =
        op.index === undefined
          ? [setChildList(code, inner.from, inner.to, ownLine, base, childText(op.text))]
          : [textOfEntry(code, list[checkIndex(list.length, op.index, what)]!, op.text, what)];
      break;
    case "clear": {
      if (op.index !== undefined && list.length > 1) {
        splices = [removeEntry(code, list[checkIndex(list.length, op.index, what)]!)];
        break;
      }
      if (op.index !== undefined) checkIndex(list.length, op.index, what);
      if (required) throw new SlotEditError("required", `<${tag}> needs its children, so they can't be cleared; replace them instead.`);
      // `<Card a="1">…</Card>` → `<Card a="1" />`
      const gt = el.openingElement.end - 1;
      const from = wsStart(code, gt);
      // `>` on its own line (one attribute per line) stays there as `/>`.
      splices = /\n/.test(code.slice(from, gt)) ? [{ from: gt, to: el.end, text: "/>" }] : [{ from, to: el.end, text: " />" }];
      break;
    }
    case "move":
      splices = swapEntries(code, list, op.index, op.to, what);
      break;
  }
  return { splices, summary: summaryOf(op, "children", tag) };
}

/** The splices of a prop slot edit. */
function propSplices(
  code: string,
  sf: ts.SourceFile,
  file: string,
  el: JsxNode,
  op: SlotOp,
  required: boolean,
  render: boolean,
): { splices: Splice[]; summary: string } {
  const open = openingOf(el);
  const tag = open.tagName.getText(sf);
  const name = op.slot;
  const what = `<${tag}>'s ${name}`;
  const c = propContent(open, name, sf, file);
  const summary = summaryOf(op, name, tag);
  const setValue = (attr: ts.JsxAttribute, value: string): Splice =>
    attr.initializer
      ? { from: attr.initializer.getStart(sf), to: attr.initializer.end, text: value }
      : { from: attr.name.end, to: attr.name.end, text: `=${value}` };
  const removeAttr = (attr: ts.JsxAttribute): Splice => ({ from: wsStart(code, attr.getStart(sf)), to: attr.end, text: "" });

  if (render || c.shape === "code") {
    if (op.op === "clear" && op.index === undefined && c.shape !== "empty") {
      if (required) throw new SlotEditError("required", `<${tag}> needs \`${name}\`, so it can't be cleared.`);
      return { splices: [removeAttr(c.attr)], summary };
    }
    throw new SlotEditError("code", `${what} is ${render ? "a render function" : "code"}, not JSX it can rewrite in place.`);
  }

  const addAttr = (value: string): Splice => {
    const attrs = open.attributes.properties;
    const last = attrs[attrs.length - 1];
    const anchor = last ? last.end : open.typeArguments ? code.indexOf(">", open.typeArguments.end) + 1 : open.tagName.end;
    let sep = " ";
    if (last) {
      const lastStart = last.getStart(sf);
      const before = code.slice(wsStart(code, lastStart), lastStart);
      const nl = before.lastIndexOf("\n");
      if (nl >= 0) sep = (before.includes("\r\n") ? "\r" : "") + before.slice(nl).replace(/^\r?\n/, "\n");
    }
    return { from: anchor, to: anchor, text: `${sep}${name}=${value}` };
  };

  switch (op.op) {
    case "fill":
      return { splices: [c.shape === "empty" ? addAttr(`{${op.jsx}}`) : setValue(c.attr, `{${op.jsx}}`)], summary };
    case "insert":
      if (c.shape === "empty") return { splices: [addAttr(`{${op.jsx}}`)], summary };
      if (c.shape === "fragment") {
        const last = c.entries[c.entries.length - 1];
        if (last) return { splices: [appendAfter(code, last, op.jsx)], summary };
        return { splices: [{ from: c.node.openingFragment.end, to: c.node.closingFragment.getStart(sf), text: op.jsx }], summary };
      }
      if (c.shape === "element") return { splices: [setValue(c.attr, `{<>${code.slice(c.entry.from, c.entry.to)}${op.jsx}</>}`)], summary };
      return { splices: [setValue(c.attr, `{<>${childText(c.text)}${op.jsx}</>}`)], summary };
    case "replace": {
      if (c.shape === "empty") throw new SlotEditError("invalid", `${what} is empty; reload and try again.`);
      if (c.shape === "fragment") {
        const e = c.entries[checkIndex(c.entries.length, op.index, what)]!;
        return { splices: [{ from: e.from, to: e.to, text: op.jsx }], summary };
      }
      checkIndex(1, op.index, what);
      if (c.shape === "element") return { splices: [{ from: c.entry.from, to: c.entry.to, text: op.jsx }], summary };
      return { splices: [setValue(c.attr, `{${op.jsx}}`)], summary };
    }
    case "text": {
      if (op.index === undefined || c.shape === "text" || c.shape === "empty") {
        if (op.index !== undefined && c.shape === "empty") checkIndex(0, op.index, what);
        if (c.shape === "text" && c.text === op.text) throw new SlotEditError("unchanged", `${what} already says that.`);
        return { splices: [c.shape === "empty" ? addAttr(attrString(op.text)) : setValue(c.attr, attrString(op.text))], summary };
      }
      if (c.shape === "fragment") return { splices: [textOfEntry(code, c.entries[checkIndex(c.entries.length, op.index, what)]!, op.text, what)], summary };
      checkIndex(1, op.index, what);
      throw new SlotEditError("not-text", `${what} is an element, not text.`);
    }
    case "clear": {
      if (c.shape === "empty") throw new SlotEditError("unchanged", `${what} is already empty.`);
      if (op.index !== undefined && c.shape === "fragment" && c.entries.length > 1) {
        return { splices: [removeEntry(code, c.entries[checkIndex(c.entries.length, op.index, what)]!)], summary };
      }
      if (op.index !== undefined) checkIndex(c.shape === "fragment" ? c.entries.length : 1, op.index, what);
      if (required) throw new SlotEditError("required", `<${tag}> needs \`${name}\`, so it can't be cleared; replace it instead.`);
      return { splices: [removeAttr(c.attr)], summary };
    }
    case "move":
      if (c.shape !== "fragment") throw new SlotEditError("invalid", `${what} has one item; there is nothing to reorder.`);
      return { splices: swapEntries(code, c.entries, op.index, op.to, what), summary };
  }
}

function summaryOf(op: SlotOp, slot: string, tag: string): string {
  const where = `<${tag}> ${slot}`;
  const jsxTag = (jsx: string) => /^<([A-Za-z][\w.]*)/.exec(jsx)?.[1] ?? "element";
  switch (op.op) {
    case "fill":
      return `${where}: filled with <${jsxTag(op.jsx)}>`;
    case "insert":
      return `${where}: added <${jsxTag(op.jsx)}>`;
    case "replace":
      return `${where}: item ${op.index + 1} → <${jsxTag(op.jsx)}>`;
    case "text":
      return `${where}: text ${JSON.stringify(op.text.length > 40 ? `${op.text.slice(0, 39)}…` : op.text)}`;
    case "clear":
      return op.index === undefined ? `${where}: cleared` : `${where}: removed item ${op.index + 1}`;
    case "move":
      return `${where}: moved item ${op.index + 1} ${op.to < op.index ? "up" : "down"}`;
  }
}

export interface SlotRewrite {
  code: string;
  /** Where the instance starts afterwards (1-based). */
  line: number;
  column: number;
  /** The step's line: `<Card> footer: added <Button>`. */
  summary: string;
  importAdded?: string;
}

function applySplices(code: string, splices: Splice[], start: number): { code: string; at: number } {
  const sorted = [...splices].sort((a, b) => b.from - a.from || b.to - a.to);
  let next = code;
  let at = start;
  for (const s of sorted) {
    next = next.slice(0, s.from) + s.text + next.slice(s.to);
    if (s.to <= start) at += s.text.length - (s.to - s.from);
  }
  return { code: next, at };
}

/**
 * Apply `op` to the instance at `target` (1-based line/column in `file`) and return the new file
 * text, importing `imp` (the component the new JSX uses) when the file lacks it. Throws {@link SlotEditError}.
 */
export function rewriteSlot(
  code: string,
  file: string,
  target: { line: number; column: number },
  op: SlotOp,
  component?: SlotComponent,
  imp?: InsertImport,
): SlotRewrite {
  const { sf, el } = locate(code, file, target.line, target.column);
  const decl = component?.props.find((p) => p.name === op.slot);
  const required = isRequired(decl);
  const start = el.getStart(sf);
  if (op.slot === "children" && decl?.slot === "render" && !(op.op === "clear" && op.index === undefined)) {
    throw new SlotEditError("code", `<${openingOf(el).tagName.getText(sf)}>'s children are a render function, not JSX it can rewrite in place.`);
  }
  const { splices, summary } =
    op.slot === "children" ? childrenSplices(code, sf, file, el, op, required) : propSplices(code, sf, file, el, op, required, decl?.slot === "render");
  let importAdded: string | undefined;
  if (imp) {
    const has = importBinding(sf, imp.name);
    if (has?.kind === "import") {
      const same = bareSpecifier(has.from) === bareSpecifier(imp.from) || bareSpecifier(imp.from).startsWith(`${bareSpecifier(has.from)}/`);
      if (!same) throw new SlotEditError("name-clash", `${file} already imports a different \`${imp.name}\` (from "${has.from}").`);
    } else if (has?.kind === "declared") {
      throw new SlotEditError("name-clash", `${file} already declares its own \`${imp.name}\`.`);
    } else {
      const ie = importStatementEdit(code, sf, imp);
      if (ie.at > start) throw new SlotEditError("invalid", "The element sits before the file's imports.");
      splices.push({ from: ie.at, to: ie.at, text: ie.text });
      importAdded = ie.text.trim();
    }
  }
  const out = applySplices(code, splices, start);
  if (out.code === code) throw new SlotEditError("unchanged", "Nothing to change.");
  const before = out.code.slice(0, out.at);
  return {
    code: out.code,
    line: before.split("\n").length,
    column: out.at - (before.lastIndexOf("\n") + 1) + 1,
    summary,
    ...(importAdded ? { importAdded } : {}),
  };
}

/** `variant` → the first of its values; strings and nodes → a stand-in; `false`; `0`. Others are left to the designer. */
export function requiredDefaults(c: Pick<CatalogComponent, "name" | "props">): { props: Record<string, InsertPropValue>; missing: string[] } {
  const props: Record<string, InsertPropValue> = {};
  const missing: string[] = [];
  for (const p of c.props) {
    if (p.optional || p.inherited || p.default !== undefined || p.name === "children" || p.name === "key") continue;
    const t = p.type.replace(/\s+/g, " ").trim();
    if (p.values?.length) {
      const v = p.values.find((x) => x !== "null") ?? p.values[0]!;
      props[p.name] = v === "true" ? true : v === "false" ? false : /^-?\d+(\.\d+)?$/.test(v) && !/(^|\| ?)string/.test(t) && !/"/.test(t) ? Number(v) : v;
    } else if (/^boolean$/.test(t)) props[p.name] = false;
    else if (/^number$/.test(t)) props[p.name] = 0;
    else if (/(^|\| ?)string( ?\||$)/.test(t) || (p.slot === "node" && !/^(?:React\.)?ReactElement|JSX\.Element/.test(t))) props[p.name] = placeholder(p.name);
    else missing.push(p.name);
  }
  return { props, missing };
}

/** `cardTitle` → `Card title`. */
function placeholder(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : name;
}

/** The JSX a slot gets for catalog component `c`: required props defaulted, stand-in children when it shows them. */
export function slotJsx(c: Pick<CatalogComponent, "name" | "props" | "extends">): { jsx: string; missing: string[] } {
  const { props, missing } = requiredDefaults(c);
  const kids = showsChildren(c) && !c.props.some((p) => p.name === "children" && p.slot === "render") ? placeholder(c.name) : undefined;
  return { jsx: jsxFor(c.name, props, kids), missing };
}

/** What the API takes: a structured edit; fill/insert/replace name a catalog component, never raw JSX. */
export type SlotRequestOp =
  | { op: "fill" | "insert"; slot: string; component: { name: string; file: string } }
  | { op: "replace"; slot: string; index: number; component: { name: string; file: string } }
  | { op: "text"; slot: string; text: string; index?: number }
  | { op: "clear"; slot: string; index?: number }
  | { op: "move"; slot: string; index: number; to: number };

const SLOT_NAME = /^[A-Za-z_$][\w$]*$/;

/** Parse a slot edit from untrusted JSON (the API body). Returns null when it's malformed. */
export function parseSlotOp(v: unknown): SlotRequestOp | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.slot !== "string" || !SLOT_NAME.test(o.slot)) return null;
  const slot = o.slot;
  const int = (x: unknown) => typeof x === "number" && Number.isInteger(x) && x >= 0 && x < 10_000;
  const comp = o.component as Record<string, unknown> | null | undefined;
  const component =
    comp && typeof comp === "object" && typeof comp.name === "string" && typeof comp.file === "string" && comp.name && comp.file
      ? { name: comp.name, file: comp.file }
      : null;
  switch (o.op) {
    case "fill":
    case "insert":
      return component ? { op: o.op, slot, component } : null;
    case "replace":
      return component && int(o.index) ? { op: "replace", slot, index: o.index as number, component } : null;
    case "text":
      if (typeof o.text !== "string" || o.text.length > 2000) return null;
      if (o.index !== undefined && !int(o.index)) return null;
      return { op: "text", slot, text: o.text, ...(o.index !== undefined ? { index: o.index as number } : {}) };
    case "clear":
      if (o.index !== undefined && !int(o.index)) return null;
      return { op: "clear", slot, ...(o.index !== undefined ? { index: o.index as number } : {}) };
    case "move":
      return int(o.index) && int(o.to) && Math.abs((o.index as number) - (o.to as number)) === 1
        ? { op: "move", slot, index: o.index as number, to: o.to as number }
        : null;
    default:
      return null;
  }
}

/** The instance's component in the catalog: the one named like its tag (shared ones first, as the catalog lists them). */
function catalogFor(catalog: CatalogComponent[], tag: string): CatalogComponent | undefined {
  const name = tag.includes(".") ? tag.slice(tag.lastIndexOf(".") + 1) : tag;
  return catalog.find((c) => c.name === name);
}

/** The instance's slots, read from disk, with its component's declared slot props. */
export async function inspectSlots(root: string, src: string): Promise<JsxSlotsInfo & { src: string; component?: { name: string; file: string } }> {
  const loc = resolveSource(root, src);
  const code = await readResolved(loc);
  const col = loc.column ?? 1;
  const { el, sf } = locate(code, loc.file, loc.line, col);
  const tag = openingOf(el).tagName.getText(sf);
  const comp = /^[A-Z]/.test(tag) ? catalogFor(componentCatalog(root, loadConfig(root)), tag) : undefined;
  return { ...readJsxSlots(code, loc.file, loc.line, col, comp), src, ...(comp ? { component: { name: comp.name, file: comp.file } } : {}) };
}

export interface SlotEditResult {
  /** Repo-root-relative file that changed (forward slashes). */
  file: string;
  /** Where the instance starts afterwards (`file:line:col`). */
  src: string;
  tag: string;
  slot: string;
  summary: string;
  /** Required props of the inserted component that couldn't be defaulted (the designer sets them in Props). */
  missing: string[];
  importAdded?: string;
  diff: FileDiff;
}

/** Apply a slot edit to the instance at `src` on disk, as one formatting-preserving edit of its file. */
export async function editSlot(root: string, opts: { src: string; op: SlotRequestOp }): Promise<SlotEditResult> {
  const loc = resolveSource(root, opts.src);
  const code = await readResolved(loc).catch(() => {
    throw new SlotEditError("not-found", `${loc.file} doesn't exist.`);
  });
  const col = loc.column ?? 1;
  const abs = resolveInsideRoot(root, loc.file);
  const catalog = componentCatalog(root, loadConfig(root));
  const { el, sf } = locate(code, loc.file, loc.line, col);
  const tag = openingOf(el).tagName.getText(sf);
  const owner = /^[A-Z]/.test(tag) ? catalogFor(catalog, tag) : undefined;

  let op: SlotOp;
  let imp: InsertImport | undefined;
  let missing: string[] = [];
  const req = opts.op;
  if (req.op === "fill" || req.op === "insert" || req.op === "replace") {
    const compFile = req.component.file.replace(/\\/g, "/");
    const comp = catalog.find((c) => c.name === req.component.name && c.file === compFile);
    if (!comp) throw new SlotEditError("invalid", `<${req.component.name}> isn't a component in ${compFile}.`);
    const built = slotJsx(comp);
    missing = built.missing;
    const compAbs = resolveInsideRoot(root, compFile);
    if (path.resolve(compAbs) !== path.resolve(abs)) {
      const compCode = await readFile(compAbs, "utf8").catch(() => {
        throw new SlotEditError("invalid", `${compFile} doesn't exist.`);
      });
      imp = {
        name: comp.name,
        from: importSpecifier(code, loc.file, compFile, root),
        ...(isDefaultExport(compCode, compFile, comp.name) ? { default: true } : {}),
      };
    }
    op = req.op === "replace" ? { op: "replace", slot: req.slot, index: req.index, jsx: built.jsx } : { op: req.op, slot: req.slot, jsx: built.jsx };
  } else op = req as Extract<SlotOp, { op: "text" | "clear" | "move" }>;

  const r = rewriteSlot(code, loc.file, { line: loc.line, column: col }, op, owner, imp);
  assertInDesignerScope(root, [abs]);
  commitSource(loc, r.code);
  const dir = await mkdtemp(join(tmpdir(), "inspa-slot-diff-"));
  let diff: FileDiff;
  try {
    diff = await buildFileDiff(dir, loc.file, Buffer.from(code), Buffer.from(r.code));
  } catch {
    diff = { file: loc.file, status: "modified", diff: "", added: 0, removed: 0 };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  return {
    file: loc.file,
    src: `${loc.file}:${r.line}:${r.column}`,
    tag,
    slot: req.slot,
    summary: r.summary,
    missing,
    ...(r.importAdded ? { importAdded: r.importAdded } : {}),
    diff,
  };
}
