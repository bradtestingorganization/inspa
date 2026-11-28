/**
 * Show edits (#272): what each option changed, as marks the option's overlay outlines.
 *
 * Each changed file's diff gives the new-side lines the agent touched; the overlay
 * outlines every element stamped (source or call site) on those lines and answers
 * `inspa:edits` with their computed styles. The UI reads the same elements'
 * styles in the original app (`inspa:inspect`) and sends each badge its
 * before → after lines (`inspa:edit-details`).
 *
 * The FakeAgent (`INSPA_AGENT=fake`) edits the opening tag of the selected element
 * (adds `data-inspa-edit` and a `backgroundColor`), so its diff changes exactly that
 * tag's line(s) and the overlay outlines the selected element with badge 1, with
 * `background-color` before → after on hover. On a multi-line tag the change is below
 * the stamped line; the overlay then takes the nearest element opened above it.
 */
import type { EditedElement, EditMark, InspaStyles } from "./protocol.js";
import { styleChanges } from "./styleDiff.js";
import type { VariantInfo } from "./variantsApi.js";

/** Changed line ranges on the new side of a unified diff, merged. A pure deletion marks the line above it. */
export function changedRanges(diff: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const add = (s: number, e: number) => {
    const start = Math.max(1, s);
    const end = Math.max(start, e);
    const last = out.at(-1);
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  };
  let line = 0;
  let inHunk = false;
  /** Removed lines not (yet) replaced by added ones: a pure deletion. */
  let deleted = false;
  let added = false;
  const endBlock = () => {
    if (deleted && !added) add(line - 1, line - 1);
    deleted = added = false;
  };
  for (const raw of diff.split(/\r?\n/)) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (h) {
      endBlock();
      line = Number(h[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk || raw.startsWith("\\")) continue;
    if (raw.startsWith("+")) {
      added = true;
      add(line, line);
      line++;
    } else if (raw.startsWith("-")) deleted = true;
    else {
      endBlock();
      line++;
    }
  }
  endBlock();
  return out;
}

/** The marks for one option: one per changed file with a usable diff, outside-scope files flagged. */
export function marksFor(v: VariantInfo): EditMark[] {
  const outside = new Set(v.outsideScope ?? []);
  const marks: EditMark[] = [];
  for (const d of v.diffs ?? []) {
    if (d.status === "deleted" || d.binary) continue;
    const lines = changedRanges(d.diff);
    if (!lines.length && d.line) lines.push([d.line, d.line]);
    if (!lines.length) continue;
    marks.push({ file: d.file, lines, ...(outside.has(d.file) ? { outside: true } : {}) });
  }
  return marks;
}

const LAYOUT_ONLY = new Set(["width", "height"]);

/** `<Component> file:line` for an edited element. */
export function editLabel(e: Pick<EditedElement, "src" | "component" | "tag">): string {
  const m = /^(.+):(\d+):\d+$/.exec(e.src);
  const where = m ? `${m[1]}:${m[2]}` : e.src;
  return `<${e.component || e.tag}> ${where}`;
}

/** What a badge says on hover: the element, then one line per changed property (or why there is none). */
export function editDetailLines(e: EditedElement, before: InspaStyles | null | undefined, reading = false): string[] {
  const head = `${editLabel(e)}${e.outside ? "  ⚠ also changed" : ""}${e.count > 1 ? `  (×${e.count})` : ""}`;
  if (!e.styles) return [head, "No styles read."];
  if (!before) return [head, reading ? "Reading the original…" : "Not on the original page: new or moved element."];
  // Width and height are layout results: the original is read in a frame of another size.
  const changes = styleChanges(before, e.styles).filter((c) => !LAYOUT_ONLY.has(c.prop));
  if (!changes.length) return [head, "No style changes (markup or text changed)."];
  return [head, ...changes.map((c) => `${c.prop}: ${c.before} → ${c.after}`)];
}
