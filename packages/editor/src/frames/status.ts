/**
 * Frame status words (FR-8; master doc › Canvas screens › E04 Frames › "FR-8 Frame status"). A frame that can't show
 * its screen says so inside itself, in inspa's own voice, with the next step. This file is the pure part: what the
 * card, the header chip and the live-region announcement say for each status, in Pro words or in Simple ones (plain
 * sentences: no stack trace, no file path, one action, Ask to fix), plus the snapshot age. `FrameStatus.tsx` draws it.
 * Loading is not here: FrameBody already shows nothing for 300 ms and then a skeleton (SH-3, `lod.ts` `showSkeleton`).
 */

import type { Depth } from "../session.js";
import type { FrameFix, FrameStatusFact } from "./facts.js";

/** What a crashed draft frame says while the agent tries its one fix by itself (E04 FR-8 Simple). */
export const FIXING_LINE = "Trying one fix by itself…";
/** What it says once that fix didn't bring the screen back (the runs' own words, E11 RN-10). */
export const FIX_TRIED_LINE = "It tried one fix by itself, and that didn't work either.";

/**
 * A card action. `slot` names the `FrameCommands` slot it calls; the frame disables it when the host lacks it.
 * "askToFix" is the frame's own (V3-02 design 6): it puts the error into the composer for the designer to send.
 */
export interface StatusAction {
  slot: "fixError" | "openFile" | "signIn" | "askToFix";
  label: string;
  primary?: boolean;
}

/** What Ask to fix puts into the composer: the screen and its error (in Simple, the screen only: no messages). */
export function askToFixText(screen: string, message: string, depth: Depth = "repo"): string {
  return depth === "draft" ? `Fix the problem that stops ${screen} from showing.` : `Fix the error on ${screen}: ${message}`;
}

/** What a frame's status card says. `null` from {@link statusCard} means the frame shows its live content. */
export interface StatusCard {
  kind: "crashed" | "sign-in" | "snapshot";
  title: string;
  /** A plain sentence under the title. */
  body?: string;
  /** Mono lines (the error message, then `file:line`). Never in Simple. */
  detail?: string[];
  actions: StatusAction[];
}

/** The status chip in the frame's header, when the status has one. */
export interface StatusChip {
  label: string;
  tone: "err" | "off";
}

/** `InvoiceTable.tsx:42`: the file's base name and the line, as the card prints it. */
export function sourceLabel(source: { file: string; line: number }): string {
  const base = source.file.split("/").pop() || source.file;
  return `${base}:${source.line}`;
}

/** A snapshot's age, short: "now", "5 min", "2 h", "3 d". A time in the future reads "now". */
export function snapshotAge(takenAt: string | number, now: number = Date.now()): string {
  const at = typeof takenAt === "number" ? takenAt : Date.parse(takenAt);
  if (!Number.isFinite(at)) return "";
  const min = Math.floor(Math.max(0, now - at) / 60_000);
  if (min < 1) return "now";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h`;
  return `${Math.floor(h / 24)} d`;
}

/** The card drawn over a frame's body for its status, or null when it shows live content (live, loading). */
export function statusCard(status: FrameStatusFact, depth: Depth = "repo", fix?: FrameFix): StatusCard | null {
  const simple = depth === "draft";
  switch (status.kind) {
    case "crashed": {
      if (simple) {
        // A draft file: the agent tries one fix by itself before the designer is asked (E04 FR-8, Simple column).
        if (fix === "trying") return { kind: "crashed", title: "This screen ran into a problem", body: FIXING_LINE, actions: [] };
        return {
          kind: "crashed",
          title: "This screen ran into a problem",
          body: fix === "tried" ? FIX_TRIED_LINE : "Something in the app stopped this screen from showing.",
          // One fix action (PM-Specs-AU › States, AU-4 #1193): Ask to fix, which puts the problem into the composer.
          actions: [{ slot: "askToFix", label: "Ask to fix", primary: true }],
        };
      }
      const detail = [status.message];
      if (status.source) detail.push(sourceLabel(status.source));
      // One fix action (PM-Specs-AU › States, AU-4 #1193): Ask to fix fills the composer with the screen and its error
      // (FR-8); "Fix it" beside it did the same with no chance to edit, and the two read alike. Open file is not a fix.
      const actions: StatusAction[] = [{ slot: "askToFix", label: "Ask to fix", primary: true }];
      if (status.source) actions.push({ slot: "openFile", label: "Open file" });
      return { kind: "crashed", title: "This screen crashed", detail, actions };
    }
    case "sign-in":
      return {
        kind: "sign-in",
        title: "This page needs a sign-in",
        body: "Sign in once here; inspa keeps the session for this project only.",
        actions: [{ slot: "signIn", label: "Sign in in this frame" }],
      };
    case "snapshot":
      return {
        kind: "snapshot",
        title: simple ? "Paused" : status.reason === "relay-lost" ? "Relay lost" : "App stopped",
        body: simple ? "This is the last picture of this screen." : "Showing the last picture of this screen.",
        actions: [],
      };
    default:
      return null;
  }
}

/** The header chip for a status: "Crashed" in danger, "Sign in", "Snapshot · 2 h". None for live or loading. */
export function statusChip(status: FrameStatusFact, depth: Depth = "repo", now: number = Date.now(), fix?: FrameFix): StatusChip | null {
  const simple = depth === "draft";
  switch (status.kind) {
    case "crashed":
      if (simple && fix === "trying") return { label: "Working…", tone: "off" };
      return { label: simple ? "Problem" : "Error", tone: "err" };
    case "sign-in":
      return { label: "Sign in", tone: "off" };
    case "snapshot": {
      const word = simple ? "Paused" : "Snapshot";
      const age = status.at ? snapshotAge(status.at, now) : "";
      return { label: age ? `${word} · ${age}` : word, tone: "off" };
    }
    default:
      return null;
  }
}

/**
 * The polite live-region line for a status change (SY-2): "Invoices crashed". Null when nothing worth saying changed
 * (loading, or the same kind as before).
 */
export function statusAnnouncement(
  name: string,
  status: FrameStatusFact,
  previous: FrameStatusFact["kind"] | null = null,
  depth: Depth = "repo",
): string | null {
  if (status.kind === previous) return null;
  const simple = depth === "draft";
  switch (status.kind) {
    case "crashed":
      return simple ? `${name} ran into a problem` : `${name} crashed`;
    case "sign-in":
      return `${name} needs a sign-in`;
    case "snapshot":
      return simple ? `${name} is paused` : `${name} shows a snapshot`;
    case "live":
      return previous === null || previous === "loading" ? null : `${name} is back`;
    default:
      return null;
  }
}

/** The one banner for a broken build (project level; every frame dims to 40% and none repeats it). */
export function buildBannerText(depth: Depth = "repo"): string {
  return depth === "draft"
    ? "The app can't be shown right now. Your screens are paused until it works again."
    : "The build is broken. Frames are dimmed until it compiles again.";
}

/** How much a frame dims under a broken build. */
export const BUILD_BROKEN_OPACITY = 0.4;
/** How a snapshot frame draws its last picture. */
export const SNAPSHOT_OPACITY = 0.6;
