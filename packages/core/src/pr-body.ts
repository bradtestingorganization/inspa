/**
 * PR-body safety (#1294), shared by the single-prompt ({@link prBody}) and session
 * ({@link sessionPrBody}) handoff bodies.
 *
 * - {@link capPrBody}: GitHub rejects PR bodies over 65,536 characters, which would fail a
 *   long session at the very last step of Hand off. The body is built as parts: fixed
 *   lines (header, summary, design check, screenshots) are always kept, and cuttable lists
 *   (steps, pinned notes) are shortened from the end, each closed with a "…and N more" line.
 *   A body that already fits is returned exactly as `parts.flat().join("\n")`.
 * - {@link safeText}: designer free text (prompts, notes, session names) is pasted into
 *   markdown, so `<!--`, `</details>`, code fences and `@mentions` are neutralised and
 *   render as plain text instead of hiding, swallowing or pinging.
 */

/** Most characters in a handoff PR body; GitHub's hard limit is 65,536. */
export const MAX_PR_BODY = 65_000;

/** A list the cap may shorten from the end: one entry per item (its lines). */
export interface CutList {
  items: string[][];
  /** Lines that replace the `n` items left out, e.g. `["", "_…and 3 more steps_"]`. */
  more: (n: number) => string[];
}

export type PrBodyPart = string[] | CutList;

const isCut = (p: PrBodyPart): p is CutList => !Array.isArray(p);
const size = (lines: string[]) => lines.reduce((t, l) => t + l.length + 1, 0);

/** `text` cut to at most `max` characters, ending with `…` when cut. */
export function clipText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** Zero-width joiner put after `@` so a mention in designer text doesn't ping anyone. */
const ZWJ = "‍";

/**
 * Designer text made safe to paste into a markdown PR body: renders as the same text,
 * but can't open an HTML comment / tag (`<` → `&lt;`), a code span or fence (backticks
 * escaped, `~~~` fences escaped) or mention anyone (`@` + zero-width joiner).
 */
export function safeText(text: string): string {
  return text
    .replace(/&(?=[#A-Za-z0-9]+;)/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/`/g, "\\`")
    .replace(/^(\s*)~~~/gm, "$1\\~~~")
    .replace(/@(?=[A-Za-z0-9_-])/g, `@${ZWJ}`);
}

/** What the prototypes added to the app only look as if they do: left for a developer, so the pull request says it. */
export function pretendSection(steps: readonly { pretend?: ReadonlyArray<{ what: string; why?: string }> }[]): string[] {
  const all = new Map(steps.flatMap((s) => s.pretend ?? []).map((p) => [p.what, p.why]));
  if (!all.size) return [];
  const say = (t: string) => safeText(clipText(t.replace(/\s+/g, " ").trim(), 300));
  return [
    "## Still pretend",
    "",
    "These look finished but do nothing yet:",
    "",
    ...[...all].map(([what, why]) => `- ${say(what)}${why ? ` (${say(why)})` : ""}`),
    "",
  ];
}

/**
 * Join the body's parts, cutting lists so the result is at most `max` characters.
 * Lists share the room left by the fixed parts fairly: a list smaller than its share is
 * kept whole and the rest goes to the others. If the fixed parts alone are too long the
 * body is hard-cut with a note, so it never exceeds `max`.
 */
export function capPrBody(parts: PrBodyPart[], max = MAX_PR_BODY): string {
  const full = parts.flatMap((p) => (isCut(p) ? p.items.flat() : p)).join("\n");
  if (full.length <= max) return full;

  const lists = parts.filter(isCut);
  const fixed = parts.reduce((t, p) => t + (isCut(p) ? size(p.more(p.items.length)) : size(p)), 0);
  let room = Math.max(0, max - fixed);
  const allot = new Map<CutList, number>();
  const bySize = [...lists].sort((a, b) => size(a.items.flat()) - size(b.items.flat()));
  bySize.forEach((l, i) => {
    const share = Math.floor(room / (bySize.length - i));
    const give = Math.min(size(l.items.flat()), share);
    allot.set(l, give);
    room -= give;
  });

  const out = parts.flatMap((p) => {
    if (!isCut(p)) return p;
    let left = allot.get(p)!;
    let kept = 0;
    for (const item of p.items) {
      const s = size(item);
      if (s > left) break;
      left -= s;
      kept++;
    }
    const dropped = p.items.length - kept;
    return [...p.items.slice(0, kept).flat(), ...(dropped ? p.more(dropped) : [])];
  });
  const body = out.join("\n");
  if (body.length <= max) return body;
  const note = "\n\n_…the rest of this description was cut to fit GitHub's size limit._";
  return body.slice(0, max - note.length) + note;
}
