import { ORIGINAL_APP, type Design, type DesignComparison, type DesignsList } from "@inspa/protocol";
import type { Frame } from "../doc.js";
import { relativeTime } from "../history/turns.js";
import { plainName } from "../inspector/context.js";

/** The next change starts a new design: the original app is open, and it is not a project Inspa started, which takes changes itself. */
export const startsDesign = (d: DesignsList | null | undefined): boolean => d?.open === ORIGINAL_APP && !d.original.direct;

/** What the original app is called: a project Inspa started is the work itself. */
export const originalName = (d: DesignsList | null | undefined): string => (d?.original.direct ? "Main" : "Original app");

/** The same in a sentence: "Put it in your app", "Put it in Main". */
export const inApp = (d: DesignsList | null | undefined): string => (d?.original.direct ? "Main" : "your app");

/** A page's address without its query. */
export const bare = (route: string) => route.split("?")[0]!;

export const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** The app's pages on the canvas: not a drawing, a prototype, or another size or state of a page. */
export const pagesOf = (frames: readonly Frame[]) => frames.filter((f) => f.route && !f.draft && !f.stateOf && !f.id.startsWith("proto:"));

/** A page's name on the canvas, else its address. */
export const pageName = (frames: readonly Frame[], route: string) => pagesOf(frames).find((f) => f.route.split("?")[0] === route)?.name ?? route;

const PR = { draft: "open", "in-review": "open", approved: "approved", shipped: "merged", closed: "closed", "handed-off": "open" } as const;

/** A design's second line in the menu: its pull request, else what is in it. */
export function designLine(d: Design, frames: readonly Frame[]): { text: string; tone: "ok" | "sel" | "component" | null } {
  if (d.pr) return { text: `Pull request ${d.pr.number}, ${PR[d.status]}`, tone: "ok" };
  if (d.inApp) return { text: "Everything in it is in your app", tone: "ok" };
  if (d.changes === 0 && d.prototypes > 0) return { text: `${plural(d.prototypes, "prototype")}, not in your app`, tone: "component" };
  if (d.changes === 0) return { text: "No changes yet", tone: null };
  const { length } = d.changedPages;
  const where = length === 0 ? "" : length === 1 ? ` on ${pageName(frames, d.changedPages[0]!)}` : ` on ${length} pages`;
  return { text: plural(d.changes, "change") + where, tone: "sel" };
}

export const when = (d: Design, now?: number) => relativeTime(Date.parse(d.lastUsed), now);

/** "main" → "Main", at the start of a sentence. */
export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const why = (e: unknown, otherwise: string) => (e instanceof Error && e.message ? e.message : otherwise);

/** What a difference is about, in words: "Heading", "Status pill". */
export const whatOf = ({ what }: DesignComparison["pages"][number]["differences"][number]): string =>
  /^[\w.]+$/.test(what) ? plainName(what, /^[A-Z]/.test(what)) : what;

/** What deleting a design takes, and what stays. */
export function deleteWords(d: Pick<Design, "changes" | "prototypes" | "pr">, open: boolean): string {
  const parts = [...(d.changes ? [plural(d.changes, "change")] : []), ...(d.prototypes ? [plural(d.prototypes, "prototype")] : []), "chats"];
  const what = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]!;
  return `Its ${what} go with it and can't be brought back. Your original app stays as it is.${d.pr ? ` Pull request ${d.pr.number} stays on GitHub.` : ""}${open ? " The original app opens." : ""}`;
}
