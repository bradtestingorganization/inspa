/**
 * Share link (master doc › E15 Trust › FR-17; E07 SH-16; Decisions › Sharing, 29 Nov): the three links in the Share
 * popover, for the selected frames (or every screen of the app when none is selected).
 *
 * - **Live link** (free): the running frames through the relay while inspa is open (`commands.liveLink`).
 * - **Snapshot link** (GitHub Pages, free): a static copy of the frames on the project's own Pages site
 *   (`commands.shareSupport` / `publishSnapshot`, the host's `/api/share/snapshot`). A Pages site is public by URL, so
 *   the first snapshot of a project shows the notice and asks once; the host remembers the answer per project.
 * - **Private link** (Cloud): the same snapshot kept by inspa Cloud behind sign-in (`commands.privateLink`).
 *
 * Nothing is asked of the host until a link is chosen. A draft frame (a screen draft or an explore draft) has no
 * route in the built app, so it goes in as a draft the host takes a picture of at its harness page, and the link shows
 * the drafts side by side at a lo-fi look: an explore set of three is a crit link of three options (DX-3, #1197;
 * master doc › PF-Explore 03 Crit). No git words (Decisions › No git words): a reason from the host that has one is replaced by a plain sentence unless
 * "I ship code" is on.
 *
 * A draft file (SY-3 › Trust and explore, draft column: "Share a link (live or snapshot, no Pages or branch words)")
 * shows Live and Snapshot only; Private is a repo file's (its column adds "Live, Snapshot and Private links"). Nothing
 * there names GitHub, Pages or a repo: a host sentence that does becomes a plain one, and the first-snapshot notice
 * keeps its warning (anyone with the link can open it) in plain words.
 */
import { useEffect, useState } from "react";
import type { Frame } from "../doc.js";
import { overlayLink } from "../layers/overlayLink.js";
import type { PinNote } from "../panels/commands.js";
import { frameAnchor, frameOfNote } from "../people/place.js";
import { useThreads } from "../people/threads.js";
import {
  useCommands,
  useDoc,
  useSession,
  useView,
  useViewApi,
  type SnapshotDraft,
  type SnapshotFrame,
  type SnapshotNote,
  type SnapshotRequest,
} from "../stores.js";

const CLOUD = "Needs inspa Cloud";
const NO_RELAY = "Live links come with the relay; not in this editor yet";
const GIT_WORDS = /\b(PRs?|MRs?|pull requests?|branch(es)?|commits?|push(ed|es)?|pull(ed)?|merge[sd]?|rebase|diffs?)\b/i;
/** What a draft file never says either (SY-3): where a snapshot is hosted, or the repo a draft doesn't have. */
const HOST_WORDS = /\b(GitHub|GitLab|Pages|repos?|repositor(y|ies)|remotes?)\b/i;
/** The snapshot route takes at most 40 screens (protocol `share.snapshot.publish`). */
const MAX_FRAMES = 40;
/** And at most 12 drafts. */
const MAX_DRAFTS = 12;
/** A draft's harness page on the app: the only pages the host shoots for a draft (protocol `SnapshotDraftSchema`). */
const HARNESS = /^\/__inspa\/(proto\/|component\?)/;

/**
 * A reason to show as it is, or a plain one when it has git words and "I ship code" is off. In a draft file (`draft`)
 * a reason that names GitHub, Pages or a repo is replaced too, whatever "I ship code" says (a draft has no code).
 */
export function plainReason(message: string, shipCode: boolean, fallback = "Couldn't publish the snapshot. Try again in a moment.", draft = false): string {
  if (draft) return GIT_WORDS.test(message) || HOST_WORDS.test(message) ? fallback : message;
  return !shipCode && GIT_WORDS.test(message) ? fallback : message;
}

/** The words the Share popover uses, per file (SY-3): a draft file's never name GitHub, Pages or a repo. */
export interface ShareWords {
  /** The Snapshot row's right-hand note. */
  snapshotNote: string;
  /** The Snapshot row's title when there is something to snapshot. */
  snapshotTitle: (what: string) => string;
  /** The Snapshot row's title when every picked frame is a draft. */
  noTargets: string;
  /** Why snapshots can't be published here, when the host's reason can't be shown as it is. */
  unsupported: string;
  /** What follows that reason: the links that still work. */
  stillWorks: string;
  /** A snapshot published while the site isn't on yet. */
  notLiveYet: string;
  /** Whether the Private link (inspa Cloud) is listed. */
  privateLink: boolean;
  /**
   * Whether the popover lists Session rules (approve guest runs). A draft file's Share is a link, live or snapshot,
   * only (SY-3, Trust row); guest approval and roles come with the Cloud extension (Decisions › Cloud code, 30 Nov).
   */
  sessionRules: boolean;
}

/** The first-snapshot warning in plain words: a snapshot is public by link (Decisions › Sharing; E15 FR-17 "Public"). */
export const DRAFT_PUBLIC_NOTICE =
  "A snapshot link is public: anyone with the link can open it. It shows the frames you pick with sample data, never your data, session or keys.";

export function shareWords(draft: boolean): ShareWords {
  if (draft) {
    return {
      snapshotNote: "free",
      snapshotTitle: (what) => `A copy of ${what} that anyone with the link can open`,
      noTargets: "Nothing on this canvas can be snapshotted yet; share a Live link",
      unsupported: "Snapshot links can't be published for this file yet.",
      stillWorks: "Live links still work.",
      notLiveYet: "The link works once sharing is turned on for this project.",
      privateLink: false,
      sessionRules: false,
    };
  }
  return {
    snapshotNote: "GitHub Pages · free",
    snapshotTitle: (what) => `A static copy of ${what} on your GitHub Pages`,
    noTargets: "Nothing picked can be snapshotted yet; select a screen or a draft",
    unsupported: "Snapshot links can't be published for this project.",
    stillWorks: "Live and Private links still work.",
    notLiveYet: PAGES_OFF,
    privateLink: true,
    sessionRules: true,
  };
}

/** The first-snapshot notice: the host's, unless a draft file would read GitHub, Pages or a repo in it. */
export function shareNotice(notice: string, draft: boolean): string {
  if (!draft) return notice;
  return !notice.trim() || HOST_WORDS.test(notice) || GIT_WORDS.test(notice) ? DRAFT_PUBLIC_NOTICE : notice;
}

/** The screens a snapshot carries: the selected ones, else every screen; drafts (no route yet) are left out. */
export function snapshotFrames(frames: readonly Frame[], selection: readonly string[]): SnapshotFrame[] {
  const picked = selection.length ? frames.filter((f) => selection.includes(f.id)) : frames;
  return picked
    .filter((f) => !f.draft && f.route.startsWith("/") && !f.route.startsWith("//"))
    .slice(0, MAX_FRAMES)
    .map((f) => {
      const q = f.route.indexOf("?");
      const size = (n: number) => Math.min(10_000, Math.max(1, Math.round(n)));
      return {
        name: f.name,
        route: q < 0 ? f.route : f.route.slice(0, q),
        ...(q >= 0 && q < f.route.length - 1 ? { search: f.route.slice(q) } : {}),
        width: size(f.w),
        height: size(f.h),
      };
    });
}

/**
 * The draft frames a snapshot carries: the selected ones, else every one, that show a harness page on the app (a draft
 * the app isn't serving yet has nothing to take a picture of), at most 12. Its id is the frame's, in file-name letters.
 */
export function snapshotDrafts(
  frames: readonly Frame[],
  selection: readonly string[],
  /** Include my notes: the designer's notes on each draft (`draftNotesOf`). */
  notesOf?: (f: Frame) => SnapshotNote[],
): SnapshotDraft[] {
  const picked = selection.length ? frames.filter((f) => selection.includes(f.id)) : frames;
  const used = new Set<string>();
  const out: SnapshotDraft[] = [];
  for (const f of picked) {
    // A screen draft's take and an explore draft carry their file where a screen has its route; a blank draft has
    // no page yet. What makes it a draft here is the harness page it shows.
    if (!f.src || out.length >= MAX_DRAFTS || (!f.draft && f.route.startsWith("/"))) continue;
    let route: string;
    try {
      const u = new URL(f.src);
      route = `${u.pathname}${u.search}`;
    } catch {
      continue;
    }
    if (!HARNESS.test(route) || route.length > 2000) continue;
    let id =
      f.id
        .replace(/[^A-Za-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 120) || "draft";
    for (let n = 2; used.has(id); n++) id = `${id.replace(/-\d+$/, "")}-${n}`;
    used.add(id);
    const size = (n: number) => Math.min(10_000, Math.max(1, Math.round(n)));
    const notes = notesOf?.(f) ?? [];
    out.push({ id, name: f.name.trim().slice(0, 200) || "Draft", route, width: size(f.w), height: size(f.h), ...(notes.length ? { notes } : {}) });
  }
  return out;
}

/** Where an element sits in its frame (the overlay's box), or null while the frame's page doesn't show it. */
export type BoxOf = (frameId: string, src: string, nth: number) => { x: number; y: number } | null;

/**
 * The designer's open notes on draft frame `f`, for Include my notes (DX-3, #1197; master doc › Decisions › Comments:
 * local comments are the designer's own): each element note at its element's top-left in the frame, a note on the
 * whole frame at its corner, in marker order. A note whose element the page no longer shows sits at the corner too, so
 * nothing the designer wrote goes missing from the link. Notes on drawn layers aren't on the picture and stay out.
 */
export function draftNotesOf(f: Frame, frames: readonly Frame[], notes: readonly PinNote[], boxOf: BoxOf): SnapshotNote[] {
  const out: SnapshotNote[] = [];
  for (const n of notes) {
    const text = n.text.trim();
    if (n.resolved || !text || n.src.startsWith("layer:")) continue;
    if (n.src.startsWith("frame:")) {
      if (n.src === frameAnchor(f.id)) out.push({ n: n.n, text, x: 0, y: 0 });
      continue;
    }
    if (frameOfNote(frames, n)?.id !== f.id) continue;
    const box = boxOf(f.id, n.src, n.nth ?? 0);
    const at = (v: number | undefined, max: number) => Math.min(Math.max(0, Math.round(v ?? 0)), Math.max(0, Math.round(max) - 1));
    out.push({ n: n.n, text: text.slice(0, 2000), x: at(box?.x, f.w), y: at(box?.y, f.h) });
  }
  return out.sort((a, b) => a.n - b.n).slice(0, 50);
}

type Snap =
  | { at: "idle" }
  | { at: "checking" }
  | { at: "notice"; notice: string }
  | { at: "publishing" }
  | { at: "done"; url: string | null; note?: string; copied?: boolean }
  | { at: "error"; message: string };

export function ShareLinks() {
  const c = useCommands();
  const project = useSession((s) => s.project);
  const frames = useDoc((d) => d.frames);
  const selection = useView((v) => v.selection);
  const shipCode = useView((v) => v.shipCode);
  const draft = useView((v) => v.depth === "draft");
  const words = shareWords(draft);
  const [snap, setSnap] = useState<Snap>({ at: "idle" });
  const [live, setLive] = useState<string | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const view = useViewApi();
  const notes = useThreads((t) => t.notes);
  const [withNotes, setWithNotes] = useState(false);
  // The notes are the Comments' store: fetch them once if no pin on the canvas has yet.
  useEffect(() => {
    if (useThreads.getState().status !== "ready") void useThreads.getState().load();
  }, []);

  const targets = snapshotFrames(frames, selection);
  const boxOf: BoxOf = (frameId, src, nth) => overlayLink(view)?.resolve(frameId, src, nth)?.box ?? null;
  const noted = snapshotDrafts(frames, selection, (f) => draftNotesOf(f, frames, notes, boxOf));
  const hasNotes = noted.some((d) => d.notes?.length);
  const drafts = withNotes ? noted : noted.map(({ notes: _, ...d }) => d);
  const count = targets.length + drafts.length;
  const only = targets[0] ?? drafts[0];
  const title = count === 1 && only ? only.name : (project ?? "Snapshot");
  const canSnapshot = !!c.publishSnapshot && count > 0;
  const busy = snap.at === "checking" || snap.at === "publishing";

  const publish = async (acceptNotice: boolean) => {
    if (!c.publishSnapshot) return;
    setSnap({ at: "publishing" });
    const req: SnapshotRequest = {
      title,
      frames: targets,
      ...(drafts.length ? { drafts } : {}),
      ...(acceptNotice ? { acceptNotice: true } : {}),
    };
    try {
      const r = await c.publishSnapshot(req);
      if (r.ok) setSnap({ at: "done", url: r.url, ...(r.note ? { note: plainReason(r.note, shipCode, words.notLiveYet, draft) } : {}) });
      else if (r.needsNotice) setSnap({ at: "notice", notice: shareNotice(r.notice ?? r.message, draft) });
      else setSnap({ at: "error", message: plainReason(r.message, shipCode, undefined, draft) });
    } catch (e) {
      setSnap({ at: "error", message: plainReason(e instanceof Error ? e.message : String(e), shipCode, undefined, draft) });
    }
  };

  const startSnapshot = async () => {
    if (!canSnapshot || busy) return;
    if (!c.shareSupport) return publish(false);
    setSnap({ at: "checking" });
    try {
      const s = await c.shareSupport();
      if (!s.snapshot) {
        const why = plainReason(s.reason ?? words.unsupported, shipCode, words.unsupported, draft);
        setSnap({ at: "error", message: `${why} ${words.stillWorks}` });
      } else if (!s.noticeAccepted) setSnap({ at: "notice", notice: shareNotice(s.notice, draft) });
      else await publish(false);
    } catch (e) {
      setSnap({ at: "error", message: plainReason(e instanceof Error ? e.message : String(e), shipCode, undefined, draft) });
    }
  };

  const copy = (url: string) => {
    void navigator.clipboard?.writeText(url).then(
      () => setSnap((s) => (s.at === "done" ? { ...s, copied: true } : s)),
      () => undefined,
    );
  };

  const snapshotTitle = !c.publishSnapshot
    ? "Not wired in this editor yet (#312)"
    : count === 0
      ? words.noTargets
      : words.snapshotTitle(count === 1 ? title : drafts.length && !targets.length ? `${count} drafts` : `${count} screens`);

  return (
    <div role="group" data-testid="editor-share-links" aria-label="Share a link" style={LIST}>
      <button
        type="button"
        className="ed-li ed-press"
        aria-disabled={!c.liveLink || undefined}
        title={c.liveLink ? "The running screens, from this computer while inspa is open" : NO_RELAY}
        data-testid="editor-share-live"
        onClick={() => {
          if (!c.liveLink) return;
          setLiveError(null);
          void c.liveLink().then(
            (url) => {
              setLive(url);
              void navigator.clipboard?.writeText(url).catch(() => undefined);
            },
            (e) => setLiveError(e instanceof Error ? e.message : "Needs inspa Cloud"),
          );
        }}
      >
        <span className="ed-li-t">{live ? "Live link copied" : "Live link"}</span>
        <span className="ed-li-r">free</span>
      </button>
      {liveError ? (
        <span role="alert" data-testid="editor-share-live-error" style={BOX}>
          {liveError}
        </span>
      ) : null}
      <button
        type="button"
        className="ed-li ed-press"
        aria-disabled={!canSnapshot || busy || undefined}
        aria-busy={busy || undefined}
        title={snapshotTitle}
        data-testid="editor-share-snapshot"
        onClick={() => void startSnapshot()}
      >
        <span className="ed-li-t">{snap.at === "publishing" ? "Publishing snapshot…" : snap.at === "checking" ? "Snapshot link…" : "Snapshot link"}</span>
        <span className="ed-li-r">{words.snapshotNote}</span>
      </button>
      {hasNotes ? (
        <label className="ed-li" data-testid="editor-share-notes" title="Your notes on the drafts show on the link as pins anyone can read; no one can reply">
          <span className="ed-li-t">Include my notes</span>
          <span className="ed-li-r">
            <input
              type="checkbox"
              role="switch"
              className="ed-switch"
              checked={withNotes}
              disabled={busy}
              data-testid="editor-share-notes-toggle"
              onChange={(e) => setWithNotes(e.target.checked)}
            />
          </span>
        </label>
      ) : null}
      {snap.at === "notice" && (
        <div className="ed-share-notice" role="alertdialog" aria-label="Snapshot links are public" data-testid="editor-share-notice" style={BOX}>
          <span>{snap.notice}</span>
          <span className="ed-row">
            <button
              type="button"
              className="ip-kit-btn ip-kit-btn--sm ip-kit-btn--primary"
              data-testid="editor-share-notice-ok"
              onClick={() => void publish(true)}
            >
              Publish snapshot
            </button>
            <button type="button" className="ip-kit-btn ip-kit-btn--sm" data-testid="editor-share-notice-cancel" onClick={() => setSnap({ at: "idle" })}>
              Cancel
            </button>
          </span>
        </div>
      )}
      {snap.at === "done" && (
        <div className="ed-share-done" data-testid="editor-share-result" style={BOX}>
          {snap.url ? (
            <span className="ed-row">
              <input
                className="ip-kit-input ip-kit-input--sm ed-grow"
                readOnly
                value={snap.url}
                aria-label="Snapshot link"
                data-testid="editor-share-link"
                onFocus={(e) => e.currentTarget.select()}
              />
              <button type="button" className="ip-kit-btn ip-kit-btn--sm" data-testid="editor-share-link-copy" onClick={() => copy(snap.url!)}>
                {snap.copied ? "Copied" : "Copy"}
              </button>
            </span>
          ) : null}
          {snap.note ? <span data-testid="editor-share-note">{snap.note}</span> : null}
        </div>
      )}
      {snap.at === "error" && (
        <span role="alert" data-testid="editor-share-error" style={BOX}>
          {snap.message}
        </span>
      )}
      {words.privateLink ? (
        <button
          type="button"
          className="ed-li ed-press"
          aria-disabled={!c.privateLink || undefined}
          title={CLOUD}
          data-testid="editor-share-private"
          onClick={() => {
            setLiveError(null);
            void Promise.resolve(c.privateLink?.()).catch((e) => setLiveError(e instanceof Error ? e.message : "Needs inspa Cloud"));
          }}
        >
          <span className="ed-li-t">Private link</span>
          <span className="ed-li-r">
            <span className="ed-cloud">Cloud</span>
          </span>
        </button>
      ) : null}
    </div>
  );
}

/** What a snapshot published while Pages is off says, in plain words. */
const PAGES_OFF = "The link works once GitHub Pages is turned on for this project.";

/** The rows line up with the popover's other rows (Session rules), not the people list's wider ones. */
const LIST = { display: "flex", flexDirection: "column", gap: 2 } as const;

/** The notice, link and reason sit inside the list, aligned with its rows (no stylesheet of its own: CSS is kit's). */
const BOX = { display: "flex", flexDirection: "column", gap: 8, padding: "6px 8px 8px" } as const;
