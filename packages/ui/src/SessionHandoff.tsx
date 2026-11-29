/**
 * Session handoff review sheet (#221). The top-bar **Hand off** opens it once the design
 * session has steps: every step up to the current one is listed with a checkbox (all
 * ticked), the files the ticked steps change, and the designer's notes. **Hand off**
 * sends `POST /api/session/handoff` with the unticked steps as `exclude`; the result is
 * the same PR link / manual-steps box as a variant handoff ({@link HandoffSummary}).
 *
 * Unticking a step that a later one builds on answers 409 `conflict`: the sheet shows the
 * server's message and the files, and nothing is handed off. The working tree and the
 * session are never changed by a handoff.
 *
 * **View diff** (#241), next to the file list, opens the diff viewer (#213) on what the
 * ticked steps change together (`GET /api/session/diff?exclude=…`).
 *
 * **Design check** (#452), below the files: the PR body's design-system check for the
 * ticked steps ({@link HandoffCheck}), re-run when steps are unticked. It never blocks the
 * handoff; clicking a finding closes the sheet and selects its element on the canvas.
 *
 * **New screens** (#437): each prototype screen (a screen draft, `inspa/drafts/<slug>/A.tsx`, #28) is listed,
 * unticked. Ticking one promotes it to a real page file in the branch, at the place shown
 * (picked from the repo's conventions; the designer can change the file and the route).
 * Unticked prototypes stay local and never reach the branch.
 *
 * **Pull request** (#1510): once the session has been handed off, the sheet shows its PR's state,
 * checks and review ({@link SessionPrStatus}): under the result right after a handoff, and at the
 * top whenever the sheet is opened on a handed-off session. It is read when the sheet opens and
 * on **Refresh**, never in the background.
 *
 * **Without gh** (#1454): the server still pushes the branch with git and answers with
 * `compareUrl`, the Git host's "new pull request" page with the title and body prefilled where
 * the URL allows. The result is then {@link CompareHandoff}: one **Open draft PR** button for
 * that page, and the PR body to copy. The PR status card sits beneath those buttons.
 */
import { Icon } from "./Icon.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { burst } from "./motion.js";
import {
  ApiError,
  createApi,
  type DesignerNoteInfo,
  type FileDiff,
  type PrototypeInfo,
  type PrototypePromotion,
  type SessionCheck,
  type SessionHandoffRequest,
  type SessionHandoffResponse,
  type SessionInfo,
} from "./api.js";
import { HandoffSummary } from "./Board.js";
import { DiffDialog } from "./DiffViewer.js";
import { HandoffCheck } from "./HandoffCheck.js";
import { elementChip, stepTitle } from "./History.js";
import { handedOffInfo, SessionPrStatus, type PrStatusInfo } from "./PrStatusCard.js";
import { leavingCopy, MadeReal, useDepthFlags, type LeavingOutcome } from "./modes/index.js"; // Simple's sheet says Make it real, with no paths (#136)

export interface SessionHandoffSheetProps {
  session: SessionInfo;
  onHandoff: (req: SessionHandoffRequest) => Promise<SessionHandoffResponse>;
  onClose: () => void;
  /** Diff of the ticked steps (session start → current, without `exclude`); shows **View diff**. */
  onLoadDiff?: (exclude: number[]) => Promise<FileDiff[]>;
  /** Designer notes pinned to elements (#290); each gets a checkbox (all ticked) and goes in the PR's "Designer notes". */
  pinnedNotes?: DesignerNoteInfo[];
  /** Design check of the ticked steps (#452, `GET /api/session/check`); shows the "Design check" section. */
  onLoadCheck?: (exclude: number[]) => Promise<SessionCheck>;
  /** Select a finding's element on the canvas (the sheet closes first). */
  onSelectFinding?: (src: string) => void;
  /** Prototype screens in the project (#437); shows the "New screens" section. */
  onLoadPrototypes?: () => Promise<PrototypeInfo[]>;
  /**
   * The session's handoff status (#1510): its PR's state, checks and review, or undefined when it
   * was never handed off. Default: the session's card from `GET /api/session/overview`. `null`
   * leaves the card out.
   */
  onLoadPrStatus?: ((sessionId: string) => Promise<PrStatusInfo | undefined>) | null;
  /** The scratch the handoff leaves out (Ink): "Not included: 1 proposal and 2 notes in Scratch" (`scratchLeftOut`). */
  leftOut?: string | null | undefined;
}

/** The default {@link SessionHandoffSheetProps.onLoadPrStatus}: the session's own card of the Sessions view. */
async function loadPrStatus(sessionId: string): Promise<PrStatusInfo | undefined> {
  if (typeof fetch !== "function") return undefined;
  return (await createApi().sessionCards?.())?.find((c) => c.id === sessionId);
}

/**
 * What a hand-off without gh adds to the result (core's `HandoffResult`, #1454): the branch is
 * pushed, the PR is one click away on `compareUrl`.
 */
interface CompareFields {
  compareUrl?: string;
  prTitle?: string;
  prBody?: string;
}

/** The "new pull request" page of a pushed hand-off, when the server sent one (http or https only). */
export function compareLink(result: SessionHandoffResponse): (CompareFields & { compareUrl: string }) | null {
  const h = result.handoff as SessionHandoffResponse["handoff"] & CompareFields;
  if (h.prUrl || typeof h.compareUrl !== "string" || !/^https?:\/\//i.test(h.compareUrl)) return null;
  return {
    compareUrl: h.compareUrl,
    ...(typeof h.prTitle === "string" && h.prTitle ? { prTitle: h.prTitle } : {}),
    ...(typeof h.prBody === "string" && h.prBody ? { prBody: h.prBody } : {}),
  };
}

/**
 * Result of a hand-off that pushed the branch without gh (#1454): one **Open draft PR** button
 * for the host's page, and the PR body to copy (the page has it prefilled unless it was too
 * long for a URL, or the host takes no body from the URL).
 */
function CompareHandoff({ result, link }: { result: SessionHandoffResponse; link: CompareFields & { compareUrl: string } }) {
  const { handoff, kept } = result;
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link.prBody ?? "");
      setCopied("yes");
    } catch {
      // No clipboard access: the body is in the box below, to select and copy by hand.
      setCopied("failed");
    }
  };
  return (
    <div data-testid="handoff-compare">
      <p>
        Pushed <code>{kept}</code>. One click left: open the draft PR.
      </p>
      {link.prTitle && (
        <p className="ip-note" data-testid="handoff-compare-title">
          {link.prTitle}
        </p>
      )}
      <div className="ip-compare-bar ip-sheet-foot">
        {link.prBody && (
          <button type="button" className="ip-sheet-cancel" data-testid="handoff-copy-body" onClick={() => void copy()}>
            {copied === "yes" ? "Copied" : "Copy PR body"}
          </button>
        )}
        <a className="ip-handoff" href={link.compareUrl} target="_blank" rel="noreferrer" data-testid="handoff-open-pr">
          <Icon name="pr" />
          Open draft PR
        </a>
      </div>
      <span role="status" className="ip-note" data-testid="handoff-copy-status">
        {copied === "yes" ? "PR body copied." : copied === "failed" ? "Couldn't copy. Select the PR body below." : ""}
      </span>
      {handoff.manualReason && (
        <p className="ip-note" data-testid="manual-reason">
          {handoff.manualReason}
        </p>
      )}
      {handoff.screenshotsSkipped && (
        <p className="ip-note" data-testid="handoff-compare-skipped">
          Screenshots were skipped: {handoff.screenshotsSkipped}.
        </p>
      )}
      {link.prBody && (
        <details className="ip-manual-details" data-testid="handoff-compare-body" open={copied === "failed"}>
          <summary>PR body</summary>
          <pre className="ip-manual">{link.prBody}</pre>
        </details>
      )}
    </div>
  );
}

/** How a finished hand-off ended: a PR opened, the branch pushed with the PR one click away, or kept here. */
function doneOutcome(result: SessionHandoffResponse): LeavingOutcome {
  return compareLink(result) ? "pushed" : result.handoff.prUrl ? "pr" : "kept";
}

/** The drafts folder (#28): no file in it reaches the branch, except a ticked screen as its page file. */
const PROTO_DIR = "inspa/drafts/";

/** Promotion row state: ticked, plus the editable target. */
type ProtoRow = { slug: string; on: boolean; file: string; route: string };

/** `src/Table.tsx:42:5` → `src/Table.tsx:42`. */
const noteWhere = (src: string) => src.replace(/:(\d+):\d+$/, ":$1");

type DiffState = { kind: "closed" } | { kind: "loading" } | { kind: "open"; diffs: FileDiff[] };

type State =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "done"; result: SessionHandoffResponse }
  | { kind: "error"; message: string; files?: string[]; conflict: boolean };

/** Sorted union of the files the ticked steps change. */
export function handoffFiles(session: SessionInfo, unticked: ReadonlySet<number>): string[] {
  const out = new Set<string>();
  for (const s of session.steps) if (s.n >= 1 && s.n <= session.cur && !unticked.has(s.n)) for (const f of s.files ?? []) out.add(f);
  return [...out].sort();
}

export function SessionHandoffSheet({
  session,
  onHandoff,
  onClose,
  onLoadDiff,
  pinnedNotes = [],
  onLoadCheck,
  onSelectFinding,
  onLoadPrototypes,
  onLoadPrStatus = loadPrStatus,
  leftOut,
}: SessionHandoffSheetProps) {
  const sessionId = session.id;
  const { leaving, filePaths, diff: showDiff } = useDepthFlags();
  const copy = leavingCopy(leaving);
  const readPrStatus = useMemo(() => (onLoadPrStatus ? () => onLoadPrStatus(sessionId) : null), [onLoadPrStatus, sessionId]);
  const [protos, setProtos] = useState<ProtoRow[]>([]);
  useEffect(() => {
    if (!onLoadPrototypes) return;
    let live = true;
    onLoadPrototypes().then(
      (list) => {
        if (!live) return;
        setProtos(
          list.map((p) => ({
            slug: p.slug,
            on: false,
            file: p.promote?.file ?? `src/pages/${p.slug}.tsx`,
            route: p.promote?.route ?? `/${p.slug}`,
          })),
        );
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [onLoadPrototypes]);
  const setProto = (slug: string, patch: Partial<ProtoRow>) => setProtos((prev) => prev.map((p) => (p.slug === slug ? { ...p, ...patch } : p)));
  const [untickedNotes, setUntickedNotes] = useState<Set<string>>(() => new Set());
  const steps = useMemo(() => session.steps.filter((s) => s.n >= 1 && s.n <= session.cur).sort((a, b) => a.n - b.n), [session]);
  const [unticked, setUnticked] = useState<Set<number>>(() => new Set());
  const [notes, setNotes] = useState("");
  const [state, setState] = useState<State>({ kind: "idle" });
  // Ink v8: the PR is open, so the result gets the prototype's sparkle burst (once).
  const resultRef = useRef<HTMLDivElement>(null);
  const prOpened = state.kind === "done" && !!state.result.handoff.prUrl;
  useEffect(() => {
    const r = prOpened ? resultRef.current?.getBoundingClientRect() : undefined;
    if (r) burst(r.left + r.width / 2, r.top + 90, 16);
  }, [prOpened]);
  // Prototype files never reach the branch; promoted ones are listed as the page they become.
  const files = [
    ...new Set([...handoffFiles(session, unticked).filter((f) => !f.startsWith(PROTO_DIR)), ...protos.filter((p) => p.on).map((p) => p.file)]),
  ].sort();
  const ticked = steps.length - unticked.size;
  const pending = state.kind === "pending";
  const [diff, setDiff] = useState<DiffState>({ kind: "closed" });
  const diffOpen = diff.kind === "open";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pending && !diffOpen) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, pending, diffOpen]);

  const viewDiff = async () => {
    if (!onLoadDiff) return;
    setDiff({ kind: "loading" });
    try {
      const diffs = await onLoadDiff([...unticked].sort((a, b) => a - b));
      setDiff({ kind: "open", diffs });
    } catch (e) {
      setDiff({ kind: "closed" });
      const err = e instanceof ApiError ? e : undefined;
      setState({
        kind: "error",
        message: e instanceof Error ? e.message : String(e),
        ...(err?.files?.length ? { files: err.files } : {}),
        conflict: err?.reason === "conflict",
      });
    }
  };

  const toggle = (n: number) => {
    setUnticked((prev) => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });
    if (state.kind === "error") setState({ kind: "idle" });
  };

  const submit = async () => {
    setState({ kind: "pending" });
    try {
      const exclude = [...unticked].sort((a, b) => a - b);
      const promote: PrototypePromotion[] = protos.filter((p) => p.on).map(({ slug, file, route }) => ({ slug, file: file.trim(), route: route.trim() }));
      const excludeNotes = pinnedNotes.filter((x) => untickedNotes.has(x.id)).map((x) => x.id);
      const result = await onHandoff({
        exclude,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(excludeNotes.length ? { excludeNotes } : {}),
        ...(promote.length ? { prototypes: promote } : {}),
      });
      setState({ kind: "done", result });
    } catch (e) {
      const err = e instanceof ApiError ? e : undefined;
      setState({
        kind: "error",
        message: e instanceof Error ? e.message : String(e),
        ...(err?.files?.length ? { files: err.files } : {}),
        conflict: err?.reason === "conflict",
      });
    }
  };

  return (
    <div className="ip-compare-backdrop" onClick={(e) => e.target === e.currentTarget && !pending && onClose()}>
      <section className="ip-compare ip-sheet" role="dialog" aria-modal="true" aria-label={copy.dialogLabel} data-testid="session-handoff">
        <div className="ip-compare-bar">
          <strong className="ip-compare-title" data-testid="handoff-title">
            {state.kind === "done"
              ? copy.doneTitle(doneOutcome(state.result))
              : copy.title(ticked)}
            <span className="ip-sheet-session"> · {session.name}</span>
          </strong>
          <button type="button" className="ip-compare-close" onClick={onClose} disabled={pending} aria-label="Close">
            Close
          </button>
        </div>
        {state.kind === "done" ? (
          <div
            ref={resultRef}
            className={state.result.handoff.prUrl ? "ip-sheet-result ip-sweep" : "ip-sheet-result"}
            data-testid="session-handoff-result"
          >
            {/* #1335, #1342: a handoff that opened its PR ends with one spark sweep and a sticker. */}
            {state.result.handoff.prUrl && (
              <span className="ip-sticker" data-testid="handoff-sticker">
                {copy.sticker}
              </span>
            )}
            {/* #136: Simple says what happens next in one plain sentence; this body goes under its Details. */}
            <MadeReal outcome={doneOutcome(state.result)} href={state.result.handoff.prUrl ?? compareLink(state.result)?.compareUrl}>
              {compareLink(state.result) ? (
                <CompareHandoff result={state.result} link={compareLink(state.result)!} />
              ) : (
                <HandoffSummary result={state.result} />
              )}
              {/* #1510: the PR this handoff opened, beneath the result (and #1454's buttons). Until the read answers, and without `gh`, it says "Handed off" with the link. */}
              {readPrStatus && <SessionPrStatus key="after" load={readPrStatus} initial={handedOffInfo(state.result.handoff)} />}
            </MadeReal>
          </div>
        ) : (
          <>
            {/* #1510: a session that was handed off before shows where its PR stands. Nothing is drawn for a draft. */}
            {readPrStatus && <SessionPrStatus key="before" load={readPrStatus} />}
            <p className="ip-note">{copy.note}</p>
            {/* The design check comes first (ui-revamp §10.5): what is on system, before what is sent. */}
            {onLoadCheck && ticked > 0 && (
              <HandoffCheck
                exclude={[...unticked].sort((a, b) => a - b)}
                onLoad={onLoadCheck}
                {...(onSelectFinding
                  ? {
                      onSelect: (src: string) => {
                        if (pending) return;
                        onClose();
                        onSelectFinding(src);
                      },
                    }
                  : {})}
              />
            )}
            <fieldset className="ip-sheet-steps" disabled={pending}>
              <legend>Steps</legend>
              {steps.map((s) => {
                const chip = elementChip(s, filePaths);
                return (
                  <label key={s.n} className="ip-sheet-step" data-testid={`handoff-step-${s.n}`}>
                    <input type="checkbox" checked={!unticked.has(s.n)} onChange={() => toggle(s.n)} />
                    <span>
                      <span className="ip-sheet-step-n">{s.n}.</span> {stepTitle(s, { filePaths })}
                      {chip && <code className="ip-chip ip-sheet-chip">{chip}</code>}
                    </span>
                  </label>
                );
              })}
            </fieldset>
            {filePaths && (
              <div className="ip-sheet-files" data-testid="handoff-files">
                <div className="ip-sheet-files-head">
                  <strong>Files</strong>
                  {onLoadDiff && showDiff && (
                    <button
                      type="button"
                      className="ip-result-view"
                      data-testid="handoff-view-diff"
                      disabled={pending || ticked === 0 || diff.kind === "loading"}
                      onClick={() => void viewDiff()}
                    >
                      {diff.kind === "loading" ? "Loading diff…" : "View diff"}
                    </button>
                  )}
                </div>
                {files.length ? (
                  <ul>
                    {files.map((f) => (
                      <li key={f}>
                        <code>{f}</code>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="ip-note">No files listed for the ticked steps.</p>
                )}
              </div>
            )}
            {protos.length > 0 && (
              <fieldset className="ip-sheet-steps" disabled={pending} data-testid="handoff-prototypes">
                <legend>New screens</legend>
                <p className="ip-note">Tick a screen to add it to the branch as a real page. Unticked screens stay on your machine.</p>
                {protos.map((p) => (
                  <div key={p.slug} className="ip-sheet-proto" data-testid={`handoff-proto-${p.slug}`}>
                    <label className="ip-sheet-step">
                      <input type="checkbox" checked={p.on} onChange={() => setProto(p.slug, { on: !p.on })} />
                      <span>
                        {p.slug} <code className="ip-chip ip-sheet-chip">{PROTO_DIR + p.slug}/A.tsx</code>
                      </span>
                    </label>
                    {p.on && (
                      <div className="ip-sheet-proto-target">
                        <label>
                          Page file
                          <input type="text" value={p.file} onChange={(e) => setProto(p.slug, { file: e.target.value })} spellCheck={false} />
                        </label>
                        <label>
                          Route
                          <input type="text" value={p.route} onChange={(e) => setProto(p.slug, { route: e.target.value })} spellCheck={false} />
                        </label>
                      </div>
                    )}
                  </div>
                ))}
              </fieldset>
            )}
            {pinnedNotes.length > 0 && (
              <fieldset className="ip-sheet-steps" disabled={pending} data-testid="handoff-pinned-notes">
                <legend>Designer notes</legend>
                {pinnedNotes.map((note) => (
                  <label key={note.id} className="ip-sheet-step" data-testid={`handoff-note-${note.n}`}>
                    <input
                      type="checkbox"
                      checked={!untickedNotes.has(note.id)}
                      onChange={() =>
                        setUntickedNotes((prev) => {
                          const next = new Set(prev);
                          if (next.has(note.id)) next.delete(note.id);
                          else next.add(note.id);
                          return next;
                        })
                      }
                    />
                    <span>
                      <span className="ip-sheet-step-n">{note.n}.</span> {note.text}
                      {(filePaths || note.component || note.detached) && (
                        <code className="ip-chip ip-sheet-chip">
                          {filePaths ? `${note.component ? `${note.component} · ` : ""}${noteWhere(note.src)}` : elementChip(note, false)}
                          {note.detached ? " (detached)" : ""}
                        </code>
                      )}
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            {leftOut && (
              <p className="ip-note" data-testid="handoff-left-out">
                {leftOut}. They stay on the canvas; promote a proposal first to hand it off.
              </p>
            )}
            <label className="ip-sheet-notes">
              Notes for the engineer
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={3}
                disabled={pending}
                placeholder="What changed and why, anything to double-check…"
              />
            </label>
            {state.kind === "error" && (
              <div className="ip-warning" role="alert" data-testid="session-handoff-error" data-conflict={state.conflict || undefined}>
                <p>{state.message}</p>
                {state.files && filePaths && (
                  <ul>
                    {state.files.map((f) => (
                      <li key={f}>
                        <code>{f}</code>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <div className="ip-compare-bar ip-sheet-foot">
              <span className="ip-note">
                {ticked} of {steps.length} step{steps.length === 1 ? "" : "s"}
              </span>
              <button type="button" className="ip-sheet-cancel" onClick={onClose} disabled={pending}>
                Cancel
              </button>
              <button
                type="button"
                className="ip-handoff"
                data-testid="session-handoff-submit"
                disabled={pending || ticked === 0}
                onClick={() => void submit()}
              >
                {leaving === "hand-off" && <Icon name="pr" />}
                {pending ? copy.pending : copy.submit}
              </button>
            </div>
          </>
        )}
      </section>
      {diff.kind === "open" && (
        <DiffDialog
          diffs={diff.diffs}
          title={`Changes in ${ticked} step${ticked === 1 ? "" : "s"}`}
          onClose={() => setDiff({ kind: "closed" })}
        />
      )}
    </div>
  );
}
