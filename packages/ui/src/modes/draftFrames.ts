/**
 * Drafts as canvas frames, the drafts side (#315; master doc › E04 FR-9 "Draft frame", E11 RN-8 "Options set",
 * Decisions › "Losing options"). Plain data the editor host spreads into `@inspa/editor`'s doc and frame facts:
 *
 * - A **screen draft** (`inspa/drafts/<slug>/A.tsx`, from `GET /api/prototypes`) renders through inspa's harness at
 *   its route (`/__inspa/proto/<slug>`) on the app, and its header shows the draft's file, not a route.
 * - An **explore draft** (`GET /api/explore-drafts`, FR-19) is a frame of kind `explore`. One that lost a pick
 *   carries a Rejected chip, drawn at 60%, with the vote's reasons and its metrics, and is hidden unless the Screens
 *   panel's Drafts is on.
 *
 * Every visible word follows Decisions › "No git words": no refs, branches or commits, whatever the file's depth.
 * Whether Drafts is on is the editor's view state; the host passes it in.
 */
import type { FrameFacts } from "@inspa/editor";
import type { ExploreDraftRecord, OptionMetrics } from "@inspa/protocol";
import type { PrototypeInfo } from "../api/prototypes.js";
import { routeLabel } from "./screenPages.js";

/** How much a rejected option's frame shows (RN-8: "a Rejected chip at 60%"). */
export const REJECTED_OPACITY = 0.6;
/** The chip's word. */
export const REJECTED_LABEL = "Rejected";
/** The longest name a frame takes from an explore draft's ask before it is cut with "…". */
export const DRAFT_NAME_MAX = 40;

/** The Rejected chip on an option that lost a pick. */
export interface RejectedChip {
  label: typeof REJECTED_LABEL;
  opacity: typeof REJECTED_OPACITY;
  /** One plain line for the chip's tooltip: "Lost to B: too busy; weak on phone". */
  title: string;
  /** The vote's reasons, as the pick recorded them. */
  reasons: readonly string[];
  /** What the check pass measured, in plain words ("92% on-system", "2 contrast issues"); empty when nothing was. */
  metrics: readonly string[];
}

/** One draft as the editor draws it: what goes in the doc's frame and in its frame facts. */
export interface DraftFrame {
  id: string;
  name: string;
  /** What the frame loads: the harness page on the app, or null when the app isn't running or there is no page yet. */
  src: string | null;
  /** The facts the header reads: `draft` or `explore`, and the file shown in place of a route. */
  facts: Required<Pick<FrameFacts, "kind" | "file">>;
  /** Set on an option that lost a pick. */
  rejected?: RejectedChip;
  /** Off the canvas until Screens › Drafts is on (rejected options only). */
  hidden: boolean;
  /** An explore draft's badge (#1935, FR-19): its set and take letter, "Pricing · B". Explore drafts only. */
  badge?: ExploreBadgeInfo;
}

/**
 * The Explore badge's words on an explore draft's frame header (#1935; PF-Features FR-19): the set it belongs to (the
 * screen it was explored from, else the ask) and its take letter when it is one of a ×3 set, so at fit zoom a draft
 * never reads as a real screen.
 */
export interface ExploreBadgeInfo {
  /** The set's name: the screen's label ("Invoices"), else the ask's first line, else the draft's id as words. */
  set: string;
  /** The take's letter in a ×3 set ("B"); none for a single draft. */
  take?: string;
  /** What the badge reads: "Invoices · B", or just the set for a single draft. */
  label: string;
}

/** The badge an explore draft's frame carries: its set's name and its take's letter. */
export function exploreBadge(record: Pick<ExploreDraftRecord, "id" | "parent" | "intent">): ExploreBadgeInfo {
  const take = /\(take ([A-Z])\)\s*$/.exec(record.intent.asked)?.[1];
  const route = record.parent?.route;
  const asked = nameOf(record.intent.asked.replace(/\s*\(take [A-Z]\)\s*$/, ""));
  const stem = take && record.id.endsWith(`-${take.toLowerCase()}`) ? record.id.slice(0, -2) : record.id;
  const set = route && route.startsWith("/") && !route.startsWith("/__inspa/") ? routeLabel(route) : asked || titleOf(stem);
  return { set, ...(take ? { take } : {}), label: take ? `${set} · ${take}` : set };
}

/** `route` on the running app, or null with no app (or a route the URL parser refuses). */
export function harnessSrc(appUrl: string | null, route: string): string | null {
  if (!appUrl || !route) return null;
  try {
    return new URL(route, appUrl).toString();
  } catch {
    return null;
  }
}

/** A screen draft's frame: it renders through the harness at its route, and its header names its file. */
export function screenDraftFrame(proto: PrototypeInfo, appUrl: string | null): DraftFrame {
  return {
    id: `draft:${proto.slug}`,
    name: titleOf(proto.slug),
    src: harnessSrc(appUrl, proto.route),
    facts: { kind: "draft", file: proto.file },
    hidden: false,
  };
}

/** Plain words for an option's metrics, in the order the run card shows them; none for what wasn't measured. */
export function metricWords(m: OptionMetrics | undefined): string[] {
  if (!m) return [];
  const out: string[] = [];
  if (m.onSystem !== undefined) out.push(`${Math.round(m.onSystem * 100)}% on-system`);
  if (m.contrastIssues) out.push(plural(m.contrastIssues, "contrast issue"));
  if (m.a11yFindings) out.push(plural(m.a11yFindings, "accessibility finding"));
  if (m.blocking) out.push(plural(m.blocking, "blocking finding"));
  return out;
}

/** The Rejected chip for an explore draft that lost a pick, or undefined for one that didn't. */
export function rejectedChip(record: Pick<ExploreDraftRecord, "rejected">): RejectedChip | undefined {
  const r = record.rejected;
  if (!r) return undefined;
  const reasons = r.reasons.map((s) => s.trim()).filter(Boolean);
  const lost = r.won ? `Lost to ${r.won}` : "Lost the pick";
  return {
    label: REJECTED_LABEL,
    opacity: REJECTED_OPACITY,
    title: reasons.length ? `${lost}: ${reasons.join("; ")}` : lost,
    reasons,
    metrics: metricWords(r.metrics),
  };
}

/**
 * An explore draft's frame. Its file is the first take's, written as it will land (`inspa/drafts/<id>/A.tsx`), so
 * the header reads the same before and after Make it real. `src` comes from the draft's render (`pages` in
 * `GET /api/explore-drafts/<id>/render`), which the host asks for; null until it has.
 */
export function exploreDraftFrame(record: ExploreDraftRecord, opts: { showDrafts: boolean; src?: string | null }): DraftFrame {
  const rejected = rejectedChip(record);
  const take = record.files.find((f) => /\.tsx$/.test(f)) ?? record.files[0];
  const frame: DraftFrame = {
    id: `explore:${record.id}`,
    name: stateNameOf(record) ?? (nameOf(record.intent.asked) || titleOf(record.id)),
    src: opts.src ?? null,
    facts: { kind: "explore", file: take ? `inspa/drafts/${record.id}/${take}` : `inspa/drafts/${record.id}` },
    hidden: !!rejected && !opts.showDrafts,
    badge: exploreBadge(record),
  };
  if (rejected) frame.rejected = rejected;
  return frame;
}

/**
 * DX-11 (#1539): the name of a take explored from a screen pinned to a state, the screen then the state
 * ("Invoices · empty"), with its take's letter when it is one of a set ("Invoices · empty · B"). Undefined for a draft
 * made from a screen's default state, or with no screen.
 */
export function stateNameOf(record: Pick<ExploreDraftRecord, "parent" | "intent">): string | undefined {
  const state = record.parent?.state;
  if (!record.parent || !state) return undefined;
  const take = /\(take ([A-Z])\)\s*$/.exec(record.intent.asked)?.[1];
  return [routeLabel(record.parent.route), state, ...(take ? [take] : [])].join(" · ");
}

export interface DraftFramesInput {
  /** Screen drafts, from `GET /api/prototypes`. */
  prototypes: readonly PrototypeInfo[];
  /** Explore drafts, from `GET /api/explore-drafts`, oldest first. */
  exploreDrafts: readonly ExploreDraftRecord[];
  appUrl: string | null;
  /** Screens › Drafts: rejected options show only when it is on. */
  showDrafts: boolean;
  /** Each explore draft's rendered page, by draft id, once the host has it. */
  exploreSrc?: Readonly<Record<string, string | null>>;
}

/** Every draft as a frame: screen drafts first, then explore drafts oldest first. Hidden ones stay in the list. */
export function draftFrames(input: DraftFramesInput): DraftFrame[] {
  return [
    ...input.prototypes.map((p) => screenDraftFrame(p, input.appUrl)),
    ...input.exploreDrafts.map((r) => exploreDraftFrame(r, { showDrafts: input.showDrafts, src: input.exploreSrc?.[r.id] ?? null })),
  ];
}

/** The frames the canvas draws now: those not hidden. */
export const shownDraftFrames = (frames: readonly DraftFrame[]): DraftFrame[] => frames.filter((f) => !f.hidden);

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** `stat-card-dense` → `Stat card dense`. */
function titleOf(slug: string): string {
  const words = slug.replace(/[-_]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "Draft";
}

/** The first line of the ask, cut at DRAFT_NAME_MAX on a word where it can be. */
function nameOf(asked: string): string {
  const line = asked
    .replace(/^["“]|["”]$/g, "")
    .split(/\r?\n/)[0]!
    .trim();
  if (line.length <= DRAFT_NAME_MAX) return line;
  const cut = line.slice(0, DRAFT_NAME_MAX - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > DRAFT_NAME_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
