/**
 * MCP tool `get_selection` (#591): what the designer has selected in the running Inspa
 * window, resolved to source. Reads `.inspa/server.json` (written by `inspa` on start),
 * GETs `/api/selection`, then answers like `resolve_element` (file, line, enclosing component,
 * surrounding source, tokens via core's `buildContext`) plus the selection's `also` list.
 * No server / nothing selected is a plain text hint, not an error.
 *
 * A selection whose file changed since the designer selected it (#1586) is never answered as one:
 * the server answers `stale` instead, and so does this tool (`previewBehind`, with what to do). The
 * source is read with the location's selection token, so a file that changes between the server's
 * answer and this read is refused by the one resolver too, not read at the wrong lines.
 *
 * In the master doc's set (#143): its input schema comes from `@inspa/protocol`.
 */
import { buildContext, PathOutsideRootError, StaleSourceError } from "@inspa/core";
import { readServerInfo, type SharedSelection, type StaleSelection } from "../../selection-api.js";
import { protocolTool } from "../protocol-tool.js";
import { clip, quote } from "../quote.js";
import type { McpTool, McpToolResult } from "../types.js";
import { inspaHere } from "../../inspa-command.js";

export const NOT_RUNNING = `Inspa isn't running here: run \`${inspaHere()}\` and click an element.`;
export const NOTHING_SELECTED = "Nothing is selected in Inspa: click an element in the Inspa window, then ask again.";

const FETCH_TIMEOUT_MS = 3000;

/** The sentence an agent gets instead of a selection whose file changed since it was selected. */
export function previewBehind(file: string | undefined, at: string): string {
  return (
    `The Inspa preview is behind ${file ?? "the selected element's file"}: it changed since the designer selected the element at ${at}, ` +
    "so that location no longer points at what they selected. Don't edit from it. Ask the designer to reload the Inspa preview " +
    "(fixing any build error first) and select the element again, then call get_selection again."
  );
}

/** The sentence for a selection Inspa could not prove at all (no proof from the page, or its file is gone). */
export function selectionUnproven(at: string): string {
  return (
    `Inspa can't tell which element the designer selected at ${at}: the location can't be proven against the project's files as they are now. ` +
    "Don't edit from it. Ask the designer to select the element again in Inspa, then call get_selection again."
  );
}

/** Refusals that mean the file changed under the location (the rest: it was never proven). */
const BEHIND = new Set(["rev", "mark", "changed"]);

/** The answer for a selection that does not hold: fields an agent can test, and the sentence. No location is given as the selection. */
const stale = (refusal: Pick<StaleSelection, "at" | "file" | "why">): McpToolResult => {
  const isBehind = BEHIND.has(refusal.why);
  return text(
    JSON.stringify(
      {
        stale: true,
        previewBehind: isBehind,
        ...(refusal.file ? { file: refusal.file } : {}),
        why: refusal.why,
        message: isBehind ? previewBehind(refusal.file, refusal.at) : selectionUnproven(refusal.at),
      },
      null,
      2,
    ),
  );
};

const text = (t: string): McpToolResult => ({ content: [{ type: "text", text: t }] });
const fail = (t: string): McpToolResult => ({ isError: true, content: [{ type: "text", text: t }] });

type Read = (SharedSelection & { tokens?: Record<string, string> }) | { stale: StaleSelection } | null;

async function fetchSelection(url: string): Promise<Read | undefined> {
  try {
    const res = await fetch(new URL("/api/selection", url), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { selection?: SharedSelection | null; stale?: StaleSelection };
    if (body.stale && typeof body.stale === "object" && typeof body.stale.at === "string") return { stale: body.stale };
    return body.selection ?? null;
  } catch {
    return undefined; // not reachable: a stale server.json
  }
}

export const tool: McpTool = protocolTool({
  name: "get_selection",
  description:
    "Get the UI element the designer has selected in the running Inspa window (what they mean by \"this\"). " +
    "Returns its source like resolve_element: file (relative to the project root), line, column, enclosing component, " +
    "surrounding source and the project's design tokens, plus the data-inspa-component/usage, the page URL and " +
    "`also` (the other elements of a multi-selection). Says so in plain text when Inspa isn't running or nothing is selected, " +
    "and answers `stale: true` with a message instead of a location when the selection can't be proven against the files as they are " +
    "(`previewBehind: true`: its file changed since it was selected, so the old location points at other code): then ask the designer to reload the preview and select it again.",
  async run(_args, ctx) {
    const info = readServerInfo(ctx.root);
    if (!info) return text(NOT_RUNNING);
    const selection = await fetchSelection(info.url);
    if (selection === undefined) return text(NOT_RUNNING);
    if (!selection) return text(NOTHING_SELECTED);
    if ("stale" in selection) return stale(selection.stale);
    let context;
    try {
      const src = selection.tokens?.[selection.src] ?? selection.src;
      context = buildContext({ root: ctx.root, src, ...(selection.component ? { component: selection.component } : {}) });
    } catch (e) {
      if (e instanceof StaleSourceError) return stale({ at: selection.src, why: e.why });
      if (e instanceof PathOutsideRootError) return fail(`${clip(e.message)}. Only files inside ${ctx.root} can be resolved.`);
      return fail(`The selected element ${quote(selection.src)} couldn't be resolved: ${clip((e as Error).message)}`);
    }
    const result = {
      src: selection.src,
      file: context.file,
      line: context.line,
      ...(context.column !== undefined ? { column: context.column } : {}),
      component: context.componentSource
        ? { name: context.componentSource.name, startLine: context.componentSource.startLine, endLine: context.componentSource.endLine }
        : null,
      ...(selection.component ? { dataComponent: selection.component } : {}),
      ...(selection.usage ? { usage: selection.usage } : {}),
      ...(selection.page ? { page: selection.page } : {}),
      also: selection.also ?? [],
      surroundingSource: context.surroundingSource,
      surroundingStartLine: context.surroundingStartLine,
      tokens: context.tokens.tokens.map((t) => ({ name: t.name, value: t.value, file: t.file })),
      tokenFiles: context.tokens.files,
    };
    return text(JSON.stringify(result, null, 2));
  },
});
