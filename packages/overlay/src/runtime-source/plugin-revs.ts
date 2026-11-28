/**
 * Build plugin pages (#1586): which text of each file the page runs.
 *
 * The runtime lookup learns a file's text from the local proxy (./versions.ts). A page of the build
 * plugin has no proxy, so the plugin tells it instead: each module it stamps ends with one statement
 * that records, when the module runs, the identity (`hashSource`) of the text it was compiled from.
 * A hot update that applies runs the new module and so records the new text; one that fails (a
 * syntax error) runs nothing, and the page goes on saying the old one. So the page can say which
 * text its stamps are true of, and the server can tell a page that is behind its files from one that
 * is not (a shared selection is re-bound only to a text the page has shown, packages/cli/src/selection-proof.ts).
 */
import { hashSource, sourceMark, type SourceMark } from "./hash.js";

/** The window property: `{ "src/A.tsx": "<hash>" }`. */
export const PLUGIN_REVS = "__INSPA_REVS__";
/**
 * The window property (#1754): `{ "src/A.tsx": { "r<rev>": { "16:9": ["h1", "<mark>"] } } }`, the mark
 * (./hash.ts `sourceMark`) of each element a module stamped, by the text it was compiled from (the
 * last few texts of each file). With the text's hash, the page makes the same selection token for a
 * stamp as the runtime lookup does (`file:line:column#rev.mark`, packages/core/src/source-resolve.ts).
 */
export const PLUGIN_MARKS = "__INSPA_MARKS__";
/**
 * The window property the overlay puts a function in (`pluginRevHook`): a module calls it with its file
 * just before it records a new text, while the page still shows what the old text rendered.
 */
export const PLUGIN_REV_HOOK = "__INSPA_REV_HOOK__";
/** How many texts of a file keep their marks. */
export const MARKS_KEPT = 8;

/**
 * The statement the plugin appends to a stamped module (`file` relative to the root, as in the
 * stamps): the hash of `text`, and the mark of each `stamped` place (`[line, column]`) in it.
 */
export function pluginRevStatement(file: string, text: string, stamped: readonly (readonly [number, number])[] = []): string {
  const marks: Record<string, [string, string]> = {};
  for (const [line, column] of stamped) {
    const mark = sourceMark(text, line, column);
    if (mark) marks[`${line}:${column}`] = [mark.tag, mark.text];
  }
  const rev = hashSource(text);
  return (
    `\n;if (typeof window !== "undefined") { (function (w, f, r, m) { ` +
    `try { var h = w[${JSON.stringify(PLUGIN_REV_HOOK)}]; if (typeof h === "function") h(f, r); } catch (e) {} ` +
    `var revs = w[${JSON.stringify(PLUGIN_REVS)}] = w[${JSON.stringify(PLUGIN_REVS)}] || {}; revs[f] = r; ` +
    `var all = w[${JSON.stringify(PLUGIN_MARKS)}] = w[${JSON.stringify(PLUGIN_MARKS)}] || {}; var byRev = all[f] = all[f] || {}; ` +
    `delete byRev["r" + r]; byRev["r" + r] = m; var keys = Object.keys(byRev); ` +
    `for (var i = 0; i < keys.length - ${MARKS_KEPT}; i++) delete byRev[keys[i]]; ` +
    `})(window, ${JSON.stringify(file)}, ${JSON.stringify(rev)}, ${JSON.stringify(marks)}); }\n`
  );
}

const HASH = /^[0-9a-f]{16}$/;
const table = (win: Window, name: string): Record<string, unknown> | undefined => {
  const value = (win as unknown as Record<string, unknown>)[name];
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
};

/** The hash of the latest text of `file` a plugin module ran, if one recorded it. */
export function pluginRevOf(win: Window, file: string): string | undefined {
  const rev = table(win, PLUGIN_REVS)?.[file];
  return typeof rev === "string" && HASH.test(rev) ? rev : undefined;
}

/** The mark the module of `file` compiled from the text `rev` recorded for the element written at `line`:`column`, if any. */
export function pluginMarkOf(win: Window, file: string, rev: string, line: number, column: number): SourceMark | undefined {
  const byRev = table(win, PLUGIN_MARKS)?.[file];
  if (typeof byRev !== "object" || byRev === null) return undefined;
  const marks = (byRev as Record<string, unknown>)[`r${rev}`];
  if (typeof marks !== "object" || marks === null) return undefined;
  const mark = (marks as Record<string, unknown>)[`${line}:${column}`];
  if (!Array.isArray(mark) || typeof mark[0] !== "string" || typeof mark[1] !== "string" || !HASH.test(mark[1])) return undefined;
  return { tag: mark[0], text: mark[1] };
}

// ── which text an element's stamps were rendered from ──
//
// A module that runs again records its new text at once, but the page shows what the old one rendered
// until React renders again, and an element React keeps (in state, in a ref, under a component that
// skipped its render) keeps its old stamp for good. A stamp is only ever paired with the text it was
// rendered from: when a module runs again, the overlay notes, for each element stamped from its file,
// the props object React holds for it and the text it was rendered from. While React holds that same
// props object, the element was not rendered again: its stamps are of that text. A new props object
// means a new render, by the module as it is now.

interface Rendered {
  props: object;
  rev: string;
}
const rendered = new WeakMap<Element, Map<string, Rendered>>();

/** The props object React holds for the DOM element `el` (`__reactProps$…`), or undefined. */
function reactProps(el: Element): object | undefined {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  const props = key ? (el as unknown as Record<string, unknown>)[key] : undefined;
  return typeof props === "object" && props !== null ? props : undefined;
}

const stampedFrom = (doc: Document, file: string): Element[] => {
  const prefix = CSS.escape(`${file}:`);
  return [...doc.querySelectorAll(`[data-inspa-src^="${prefix}"], [data-inspa-usage^="${prefix}"]`)];
};

/** Put the hook in `win`: before a module of `file` records a new text, note what the old one rendered. Returns the remover. */
export function installPluginRevHook(win: Window): () => void {
  const hook = (file: unknown) => {
    if (typeof file !== "string") return;
    const was = pluginRevOf(win, file);
    if (!was) return; // the module's first run: nothing on the page is from another text of it
    for (const el of stampedFrom(win.document, file)) {
      const props = reactProps(el);
      if (!props) continue;
      let byFile = rendered.get(el);
      if (!byFile) rendered.set(el, (byFile = new Map()));
      const known = byFile.get(file);
      // Not rendered since an even older text: it is still that one's.
      if (known && known.props === props) continue;
      byFile.set(file, { props, rev: was });
    }
  };
  (win as unknown as Record<string, unknown>)[PLUGIN_REV_HOOK] = hook;
  return () => {
    const w = win as unknown as Record<string, unknown>;
    if (w[PLUGIN_REV_HOOK] === hook) delete w[PLUGIN_REV_HOOK];
  };
}

/**
 * The text of `file` that `el`'s stamps were rendered from: the one noted for it when the module ran
 * again, while React still holds the same props object, else the module's latest. Undefined when that
 * cannot be told (no React props on the element after the module ran again, no recorded text).
 */
export function renderedRevOf(win: Window, el: Element, file: string): string | undefined {
  const latest = pluginRevOf(win, file);
  if (!latest) return undefined;
  const known = rendered.get(el)?.get(file);
  if (!known) return latest;
  const props = reactProps(el);
  if (!props) return undefined;
  return props === known.props ? known.rev : latest;
}
