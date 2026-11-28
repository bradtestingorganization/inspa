import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { runLabel } from "./Settings.js";
import { EditResult } from "./EditResult.js";
import { type A11yFacts, type InspaStyles, isInspaMessage, PROTOCOL_VERSION } from "./protocol.js";
import { isA11yFacts, regression } from "./a11yModel.js";
import { styleChanges } from "./styleDiff.js";
import {
  createVariantsClient,
  type ContinueResponse,
  type HandoffResponse,
  type RegenerateMode,
  type CombinePickInfo,
  type VariantInfo,
  type VariantsClient,
  type VariantState,
  variantLetter,
} from "./variantsApi.js";
import { type HighlightTarget, optionAt, VariantFullscreen } from "./VariantFullscreen.js";
import { headlineOf, ViewMore } from "./ViewMore.js";
import { VariantCompare } from "./VariantCompare.js";
import { CombineSheet } from "./CombineSheet.js";
import { combinedLabel } from "./combine.js";
import { marksFor } from "./editMarks.js";
import "./board.css";

export interface BoardProps {
  /** The live variants (from `POST /api/variants` or `GET /api/variants`). */
  variants: VariantInfo[];
  /** Called after **Pick and hand off** pushed the option and opened its own draft PR. */
  onPick?: (variant: VariantInfo, result: HandoffResponse) => void;
  /**
   * Called after **Pick** (#208, #335) applied an option to the working tree as a session step
   * (no push, no PR). Without `client.continueWith`, Pick falls back to the handoff.
   */
  onContinue?: (variant: VariantInfo, result: ContinueResponse) => void;
  /** Ink v8 (B9): an option picked from its frame on the canvas: pick it here as soon as the board is up. */
  pickLetter?: string;
  /** Variants/handoff client. Defaults to the local server (`createVariantsClient()`). */
  client?: VariantsClient;
  /** The designer's prompt, forwarded to the handoff (the server defaults to the last variants prompt). */
  prompt?: string;
  /**
   * The main app's URL (at the designer's route), for **Compare with original** in full screen (#187)
   * and the live **Original** tile shown first on the board (#336).
   */
  originalUrl?: string | null;
  /** The element the designer selected, outlined in each option in full screen (#187). */
  highlight?: HighlightTarget | null;
  /** The selected element's computed styles in the app before the options (#188). */
  beforeStyles?: InspaStyles;
  /** Which element to read "after" styles from in each option's preview (#188). */
  inspect?: InspectTarget;
  /** The selected element's accessibility facts before the options (#281): each option's contrast is compared with it. */
  beforeA11y?: A11yFacts;
  /** Shown above the tiles when planning fell back to "a distinct take" (#188). */
  planNote?: string;
  /** Shown above the tiles when the designer's uncommitted work isn't in the variants (#192). */
  uncommittedNote?: string;
}

/** The selected element as the overlay stamps it: what `inspa:inspect` asks each preview for. */
export interface InspectTarget {
  src: string;
  usage?: string;
  component?: string;
  tag?: string;
}

/** After-styles per variant: read, not found in the preview, or not read yet. */
type AfterStyles = { kind: "found"; styles: InspaStyles; a11y?: A11yFacts } | { kind: "missing" };

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

type PickState =
  | { kind: "idle" }
  | { kind: "pending"; id: string }
  | { kind: "continuing"; id: string }
  | { kind: "continue-error"; id: string; letter: string; message: string }
  | { kind: "done"; id: string; result: HandoffResponse }
  | { kind: "error"; id: string; message: string };

const STATE_LABEL: Record<VariantState, string> = {
  starting: "Starting",
  running: "Running",
  ready: "Ready",
  failed: "Failed",
};

/** Variant board: tiles each variant's live preview side by side, with notes and a Pick → handoff button. */
export function Board({
  variants: variantsProp,
  onPick,
  onContinue,
  client: clientProp,
  prompt,
  originalUrl,
  highlight,
  beforeStyles,
  beforeA11y,
  inspect,
  planNote,
  uncommittedNote,
  pickLetter,
}: BoardProps) {
  const client = useMemo(() => clientProp ?? createVariantsClient(), [clientProp]);
  // Retry / More like this (#444) swap tiles in place, so the board keeps its own copy of the set.
  const [variants, setVariants] = useState(variantsProp);
  useEffect(() => setVariants(variantsProp), [variantsProp]);
  /** Tiles being regenerated (#444), by id: what is running on them. */
  const [regen, setRegen] = useState<Record<string, RegenerateMode | "base">>({});
  /** Last Retry / More like this error, by the id of the tile it was asked on. */
  const [regenError, setRegenError] = useState<Record<string, string>>({});
  /** Combine sheet (#472): open, running, last error. */
  const [combineOpen, setCombineOpen] = useState(false);
  const [combining, setCombining] = useState(false);
  const [combineError, setCombineError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Record<string, boolean>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [pick, setPick] = useState<PickState>({ kind: "idle" });
  const [after, setAfter] = useState<Record<string, AfterStyles>>({});
  const frames = useRef(new Map<string, HTMLIFrameElement>());

  // Ask a variant's preview for the selected element's computed styles (#188).
  const askStyles = useCallback(
    (v: VariantInfo) => {
      const origin = originOf(v.url);
      const win = frames.current.get(v.id)?.contentWindow;
      if (!inspect || !origin || !win) return;
      win.postMessage({ type: "inspa:inspect", version: PROTOCOL_VERSION, requestId: v.id, ...inspect }, origin);
    },
    [inspect],
  );
  // Outline what the option changed in its tile and scroll the first edit into view (#168): the tile is
  // a cross-origin iframe, so its overlay does both (`inspa:mark-edits` from #272, with `scroll`).
  const markEdits = useCallback((v: VariantInfo) => {
    const origin = originOf(v.url);
    const win = frames.current.get(v.id)?.contentWindow;
    const marks = marksFor(v);
    if (!origin || !win || !marks.length) return;
    try {
      win.postMessage({ type: "inspa:mark-edits", version: PROTOCOL_VERSION, requestId: `tile:${v.id}`, marks, scroll: true }, origin);
    } catch {
      // Frame gone or still about:blank.
    }
  }, []);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const msg = event.data;
      if (!isInspaMessage(msg)) return;
      const v = variants.find((x) => frames.current.get(x.id)?.contentWindow === event.source);
      if (!v || event.origin !== originOf(v.url)) return;
      if (msg.type === "inspa:ready") {
        askStyles(v);
        markEdits(v);
      } else if (msg.type === "inspa:styles" && msg.requestId === v.id) {
        const next: AfterStyles =
          msg.found && msg.styles
            ? { kind: "found", styles: msg.styles, ...(isA11yFacts(msg.a11y) ? { a11y: msg.a11y } : {}) }
            : { kind: "missing" };
        setAfter((a) => ({ ...a, [v.id]: next }));
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [variants, askStyles, markEdits]);
  /** The option shown full screen (#187), by id. */
  const [openId, setOpenId] = useState<string | null>(null);
  /** Options ticked for full screen (#272), in board order; kept when going back to the board. */
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  /** Showing the selected options side by side (#272). */
  const [comparing, setComparing] = useState(false);
  /** The Original tile is ticked (#336): full screen / side by side open with the Original pane. */
  const [originalSelected, setOriginalSelected] = useState(false);
  /** The view being opened starts with the Original next to the option(s) (#336). */
  const [withOriginal, setWithOriginal] = useState(false);
  const closeViews = () => {
    setOpenId(null);
    setComparing(false);
    setWithOriginal(false);
  };

  const stateOf = (v: VariantInfo): VariantState => {
    if (v.state === "failed" || v.error) return "failed";
    if (v.state === "ready" || v.state === "running") return loaded[v.id] ? "ready" : v.state;
    return loaded[v.id] ? "ready" : (v.state ?? "starting");
  };

  const statusRef = useRef<HTMLDivElement>(null);
  // Bring the handoff result (PR URL / manual steps) into view once the pick finishes.
  useEffect(() => {
    if (pick.kind === "done" || pick.kind === "error") statusRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [pick.kind]);

  const busy = pick.kind === "pending" || pick.kind === "continuing";
  const canContinue = !!client.continueWith;
  const letterOf = (v: VariantInfo) => variantLetter(v, variants.indexOf(v));
  const pickLabelOf = (v: VariantInfo, idle: string) =>
    pick.kind === "continuing" && pick.id === v.id ? "Applying…" : pick.kind === "pending" && pick.id === v.id && !canContinue ? "Handing off…" : idle;
  const handoffLabelOf = (v: VariantInfo) => (pick.kind === "pending" && pick.id === v.id ? "Handing off…" : "Pick and hand off");
  /** The pick/handoff error for the option(s) in a full-screen view. */
  const viewError = (ids: string[]) =>
    pick.kind === "error" && ids.includes(pick.id)
      ? `Handoff failed${ids.length > 1 ? ` (${letterOf(variants.find((v) => v.id === pick.id)!)})` : ""}: ${pick.message}`
      : pick.kind === "continue-error" && ids.includes(pick.id)
        ? `Couldn't pick ${pick.letter}: ${pick.message}`
        : null;
  const handedOff = pick.kind === "done";

  /** **Pick and hand off**: push this option alone and open its own draft PR (the pre-#335 Pick). */
  const onHandoffClick = async (v: VariantInfo) => {
    if (busy || handedOff) return;
    setPick({ kind: "pending", id: v.id });
    try {
      const note = notes[v.id]?.trim();
      const result = await client.handoff({
        id: v.id,
        ...(note ? { notes: note } : {}),
        ...(prompt?.trim() ? { prompt: prompt.trim() } : {}),
      });
      setPick({ kind: "done", id: v.id, result });
      // Back to the board, where the PR link / manual steps are shown.
      closeViews();
      onPick?.(v, result);
    } catch (err) {
      setPick({ kind: "error", id: v.id, message: err instanceof Error ? err.message : String(err) });
    }
  };

  /** **Pick** (#335): apply the option to the session (one History step) and go back to the app. No push, no PR. */
  const onPickClick = async (v: VariantInfo) => {
    if (!client.continueWith) return onHandoffClick(v);
    if (busy || handedOff) return;
    const letter = letterOf(v);
    setPick({ kind: "continuing", id: v.id });
    try {
      const note = notes[v.id]?.trim();
      const result = await client.continueWith(v.id, note ? { notes: note } : undefined);
      setPick({ kind: "idle" });
      closeViews();
      onContinue?.(v, result);
    } catch (err) {
      setPick({ kind: "continue-error", id: v.id, letter, message: err instanceof Error ? err.message : String(err) });
    }
  };

  // Picked on the canvas (Ink v8, B9): the option's Pick, once.
  const pickedFromCanvas = useRef<string | null>(null);
  useEffect(() => {
    const want = pickLetter?.toLowerCase();
    if (!want || pickedFromCanvas.current === want) return;
    const v = variants.find((x) => letterOf(x).toLowerCase() === want);
    if (!v) return;
    pickedFromCanvas.current = want;
    void onPickClick(v);
  }, [pickLetter, variants]);
  const regenerating = Object.keys(regen).length > 0;
  const moreRunning = Object.values(regen).some((m) => m === "more" || m === "base");
  /**
   * **Retry** (#444): rebuild this option with its same direction; only its tile changes.
   * **More like this**: keep this option and replace every other tile with a close variation of it.
   * The rest of the board stays usable while it runs (Pick / Hand off wait for it).
   */
  const onRegenerate = async (v: VariantInfo, mode: RegenerateMode) => {
    if (!client.regenerate || busy || handedOff) return;
    const ids = mode === "retry" ? [v.id] : variants.map((x) => x.id);
    setRegen((r) => {
      const next = { ...r };
      for (const id of ids) next[id] = mode === "more" && id === v.id ? "base" : mode;
      return next;
    });
    setRegenError((e) => {
      const { [v.id]: _drop, ...rest } = e;
      return rest;
    });
    try {
      const result = await client.regenerate(v.id, mode);
      const fresh = new Map(result.variants.map((x) => [x.id, x]));
      // Swap only the tiles this request replaced: another tile's Retry may have finished meanwhile.
      setVariants((list) => list.map((x) => (result.replaced[x.id] ? (fresh.get(result.replaced[x.id]!) ?? x) : x)));
      const swap = (id: string) => result.replaced[id] ?? id;
      setSelectedIds((list) => list.map(swap));
      setOpenId((id) => (id ? swap(id) : id));
      if (result.failures.length) {
        setRegenError((e) => ({ ...e, [v.id]: `Some options couldn't be replaced and stay as they were: ${result.failures.join("; ")}` }));
      }
    } catch (err) {
      setRegenError((e) => ({ ...e, [v.id]: err instanceof Error ? err.message : String(err) }));
    } finally {
      setRegen((r) => {
        const next = { ...r };
        for (const id of ids) delete next[id];
        return next;
      });
    }
  };
  const canRegenerate = !!client.regenerate;

  /** **Combine** (#472): one new option from the ticked changes of the selected options, appended to the board. */
  const onCombine = async (picks: CombinePickInfo[], note: string) => {
    if (!client.combine || busy || handedOff || combining) return;
    setCombining(true);
    setCombineError(null);
    try {
      const result = await client.combine(picks, note);
      setVariants((list) => [...list, ...result.variants.filter((x) => !list.some((y) => y.id === x.id))]);
      setCombineOpen(false);
      setSelectedIds([]);
    } catch (err) {
      setCombineError(err instanceof Error ? err.message : String(err));
    } finally {
      setCombining(false);
    }
  };
  const canCombine = !!client.combine;

  if (variants.length === 0) {
    return (
      <section className="ip-board ip-board--empty" aria-label="Variants">
        <p>No variants yet. Ask for options, e.g. “Give me 3 options”.</p>
      </section>
    );
  }

  const openIndex = openId ? variants.findIndex((v) => v.id === openId) : -1;
  const open = openIndex >= 0 ? variants[openIndex]! : null;
  const canOpen = (v: VariantInfo) => stateOf(v) !== "failed";
  // Board order, usable options only (a failed one can't be viewed).
  const selected = variants.filter((v) => selectedIds.includes(v.id) && canOpen(v));
  const selectable = variants.filter(canOpen);
  const full = selected.length >= MAX_COMPARE;
  const toggleSelected = (id: string) =>
    setSelectedIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : ids.length >= MAX_COMPARE ? ids : [...ids, id]));
  const showOriginal = !!originalUrl && originalSelected;
  const viewSelected = () => {
    setWithOriginal(showOriginal);
    if (selected.length === 1) setOpenId(selected[0]!.id);
    else if (selected.length > 1) {
      setOpenId(null);
      setComparing(true);
    }
  };
  /** The Original tile's **Open** (#336): the first usable option full screen, with the Original next to it. */
  const openOriginal = () => {
    const first = selected[0] ?? selectable[0];
    if (!first) return;
    setWithOriginal(true);
    setComparing(false);
    setOpenId(first.id);
  };
  const removeFromView = (id: string) => {
    const rest = selected.filter((v) => v.id !== id);
    setSelectedIds(rest.map((v) => v.id));
    if (rest.length === 1) {
      setComparing(false);
      setOpenId(rest[0]!.id);
    } else if (rest.length === 0) closeViews();
  };

  return (
    <section className="ip-board" aria-label="Variants" data-count={variants.length + (originalUrl ? 1 : 0)}>
      {uncommittedNote && (
        <p className="ip-plan-note" role="status" data-testid="uncommitted-note">
          {uncommittedNote}
        </p>
      )}
      {planNote && (
        <p className="ip-plan-note" role="status" data-testid="plan-note">
          {planNote}
        </p>
      )}
      {comparing && selected.length > 1 && !open && (
        <VariantCompare
          panes={selected.map((v) => ({ v, letter: letterOf(v) }))}
          onClose={closeViews}
          onOpenAlone={(id) => {
            setComparing(false);
            setOpenId(id);
          }}
          onRemove={removeFromView}
          originalUrl={originalUrl}
          initialCompare={withOriginal}
          highlight={highlight}
          beforeStyles={beforeStyles}
          notes={notes}
          onNotes={(id, value) => setNotes((n) => ({ ...n, [id]: value }))}
          onPick={(v) => void onPickClick(v)}
          pickLabel={(v) => pickLabelOf(v, "Pick this one")}
          {...(canContinue ? { onHandoff: (v: VariantInfo) => void onHandoffClick(v), handoffLabel: handoffLabelOf } : {})}
          pickDisabled={busy || handedOff}
          notesDisabled={busy || handedOff}
          error={viewError(selected.map((v) => v.id))}
        />
      )}
      {combineOpen && selected.length > 1 && (
        <CombineSheet
          options={selected.map((v) => ({ v, letter: letterOf(v) }))}
          onCombine={(picks, note) => void onCombine(picks, note)}
          onClose={() => {
            setCombineOpen(false);
            setCombineError(null);
          }}
          pending={combining}
          error={combineError}
        />
      )}
      {open && (
        <VariantFullscreen
          variants={variants}
          index={openIndex}
          onIndex={(i) => setOpenId(variants[i]!.id)}
          onClose={closeViews}
          originalUrl={originalUrl}
          initialCompare={withOriginal}
          highlight={highlight}
          notes={notes[open.id] ?? ""}
          onNotes={(value) => setNotes((n) => ({ ...n, [open.id]: value }))}
          onPick={() => void onPickClick(open)}
          pickLabel={pickLabelOf(open, "Pick this one")}
          {...(canContinue ? { onHandoff: () => void onHandoffClick(open), handoffLabel: handoffLabelOf(open) } : {})}
          pickDisabled={busy || handedOff}
          notesDisabled={busy || handedOff}
          error={viewError([open.id])}
          details={
            <VariantChanges
              v={open}
              before={beforeStyles}
              beforeA11y={beforeA11y}
              after={inspect ? after[open.id] : undefined}
              inspecting={!!inspect}
            />
          }
        />
      )}
      <div className="ip-board-select" role="toolbar" aria-label="Select options">
        <span className="ip-board-selecthint">
          {selected.length
            ? `${selected.length} selected${showOriginal ? " + Original" : ""}`
            : "Tick options (or Shift/⌘-click a tile header) to view them full screen side by side"}
        </span>
        <button
          type="button"
          className="ip-tile-open"
          onClick={() => setSelectedIds(selectable.slice(0, MAX_COMPARE).map((v) => v.id))}
          disabled={selectable.length === 0}
          title={selectable.length > MAX_COMPARE ? `The first ${MAX_COMPARE}` : undefined}
        >
          Select all
        </button>
        {selected.length > 0 && (
          <>
            <button
              type="button"
              className="ip-tile-open"
              onClick={() => {
                setSelectedIds([]);
                setOriginalSelected(false);
              }}
            >
              Clear
            </button>
            <button type="button" className="ip-pick" onClick={viewSelected} data-testid="view-selected">
              View selected full screen ({selected.length})
            </button>
            {canCombine && (
              <button
                type="button"
                className="ip-continue"
                onClick={() => setCombineOpen(true)}
                disabled={selected.length < 2 || busy || handedOff || regenerating || combining}
                title={
                  selected.length < 2
                    ? "Select two or more options to combine parts of them"
                    : "Pick parts from the selected options and make one new option from them"
                }
                data-testid="combine-selected"
              >
                {combining ? "Combining…" : `Combine (${selected.length})`}
              </button>
            )}
          </>
        )}
      </div>
      <div className="ip-board-grid">
        {originalUrl ? (
          <OriginalTile
            url={originalUrl}
            selected={originalSelected}
            onSelect={() => setOriginalSelected((s) => !s)}
            onOpen={selectable.length ? openOriginal : undefined}
          />
        ) : null}
        {variants.map((v, i) => {
          const letter = variantLetter(v, i);
          const state = stateOf(v);
          const failed = state === "failed";
          const isPicked = pick.kind !== "idle" && pick.id === v.id;
          const notesId = `ip-notes-${v.id}`;
          const isSelected = selected.includes(v);
          const mine = regen[v.id];
          const pickWait = regenerating
            ? "Wait for the options being regenerated to finish"
            : combining
              ? "Wait for the combined option to finish"
              : undefined;
          const combinedName = v.combinedFrom?.length ? combinedLabel(v.combinedFrom) : null;
          return (
            <article
              key={v.id}
              className="ip-tile"
              data-testid={`variant-${v.id}`}
              data-state={state}
              data-picked={pick.kind === "done" && isPicked ? "true" : undefined}
              data-selected={isSelected ? "true" : undefined}
              data-regenerating={mine ?? undefined}
              aria-busy={mine && mine !== "base" ? "true" : undefined}
              aria-label={`Variant ${letter}`}
            >
              <header
                className="ip-tile-head"
                onDoubleClick={() => !failed && setOpenId(v.id)}
                onClick={(e) => {
                  if (failed || !(e.shiftKey || e.metaKey || e.ctrlKey)) return;
                  if ((e.target as HTMLElement).closest("button, input, a")) return;
                  e.preventDefault();
                  toggleSelected(v.id);
                }}
                title={failed ? undefined : "Double-click to open full screen; Shift/⌘-click to select"}
              >
                <input
                  type="checkbox"
                  className="ip-tile-select"
                  checked={isSelected}
                  onChange={() => toggleSelected(v.id)}
                  disabled={failed || (full && !isSelected)}
                  aria-label={`Select ${letter}`}
                  title={full && !isSelected ? `Up to ${MAX_COMPARE} side by side` : "Select for full screen"}
                />
                <span className="ip-chip ip-tile-chip" title={v.branch}>
                  <strong>{letter}</strong> · {v.branch}
                </span>
                <span className="ip-tile-state" data-state={state} data-testid={`state-${v.id}`}>
                  {state === "running" && <span className="ip-live" data-state="busy" aria-hidden="true" />}
                  {STATE_LABEL[state]}
                </span>
                {runLabel(letter, v.model, v.elapsedMs) && (
                  <span className="ip-tile-run" data-testid={`run-${v.id}`} title="The model this option ran on, and how long the agent took">
                    {runLabel(letter, v.model, v.elapsedMs)}
                  </span>
                )}
                {v.attempt && v.attempt > 1 ? (
                  <span className="ip-tile-attempt" data-testid={`attempt-${v.id}`} title="Retried: this is a fresh run of the same direction">
                    try {v.attempt}
                  </span>
                ) : null}
                <button
                  type="button"
                  className="ip-tile-open"
                  onClick={() => setOpenId(v.id)}
                  disabled={!canOpen(v)}
                  aria-label={`Open ${letter} full screen`}
                  title="Open full screen: real size, interactive"
                >
                  Open
                </button>
              </header>

              {combinedName && (
                <p className="ip-tile-combined" data-testid={`combined-${v.id}`}>
                  {combinedName}
                </p>
              )}
              {v.direction && v.direction.name !== combinedName && (
                <h3 className="ip-tile-direction" data-testid={`direction-${v.id}`}>
                  {v.direction.name}
                </h3>
              )}

              <div className="ip-tile-preview">
                {mine && mine !== "base" ? (
                  <div className="ip-tile-regen" role="status" data-testid={`regen-${v.id}`}>
                    {mine === "retry" ? `Retrying ${letter}…` : "Making a variation…"}
                  </div>
                ) : null}
                {failed ? (
                  <div className="ip-tile-error" role="alert">
                    {v.error ?? "This variant failed to start."}
                  </div>
                ) : (
                  <ScaledPreview
                    src={optionAt(v.url, originalUrl)}
                    title={`Variant ${letter} preview`}
                    frameRef={(el) => {
                      if (el) frames.current.set(v.id, el);
                      else frames.current.delete(v.id);
                    }}
                    onLoad={() => {
                      setLoaded((l) => (l[v.id] ? l : { ...l, [v.id]: true }));
                      askStyles(v);
                      markEdits(v);
                    }}
                  />
                )}
              </div>

              {v.summary || v.headline ? (
                <p className="ip-tile-summary" data-testid={`headline-${v.id}`} title={v.summary}>
                  {headlineOf(v.summary, v.headline)}
                </p>
              ) : null}

              {!failed && (
                <ViewMore testId={`more-${v.id}`}>
                  {v.summary ? <p className="ip-tile-fullsummary">{v.summary}</p> : null}
                  <VariantChanges
                    v={v}
                    before={beforeStyles}
                    beforeA11y={beforeA11y}
                    after={inspect ? after[v.id] : undefined}
                    inspecting={!!inspect}
                  />
                </ViewMore>
              )}

              <label className="ip-tile-noteslabel" htmlFor={notesId}>
                Notes for {letter}
              </label>
              <textarea
                id={notesId}
                className="ip-tile-notes"
                rows={2}
                placeholder={canContinue ? "Why this one? (kept as a session note for the PR)" : "Why this one? (goes in the PR)"}
                value={notes[v.id] ?? ""}
                onChange={(e) => setNotes((n) => ({ ...n, [v.id]: e.target.value }))}
                disabled={busy || handedOff}
              />

              <div className="ip-tile-actions">
                <button
                  type="button"
                  className="ip-pick"
                  onClick={() => void onPickClick(v)}
                  disabled={busy || handedOff || failed || regenerating || combining}
                  title={
                    pickWait ??
                    (canContinue
                      ? "Apply this option to your app as one step (Undo works) and go back to it. No push, no PR: Hand off makes the PR"
                      : "Push this option as a branch and open a draft PR")
                  }
                  data-testid={`pick-${v.id}`}
                >
                  {pickLabelOf(v, `Pick ${letter}`)}
                </button>
                {canContinue && (
                  <button
                    type="button"
                    className="ip-continue"
                    onClick={() => void onHandoffClick(v)}
                    disabled={busy || handedOff || failed || regenerating || combining}
                    title={pickWait ?? "Push this option alone as a branch and open its own draft PR"}
                    data-testid={`handoff-${v.id}`}
                  >
                    {handoffLabelOf(v)}
                  </button>
                )}
              </div>
              {canRegenerate && (
                <div className="ip-tile-actions ip-tile-regenactions">
                  <button
                    type="button"
                    className="ip-tile-open"
                    onClick={() => void onRegenerate(v, "retry")}
                    disabled={busy || handedOff || !!mine || moreRunning}
                    aria-label={`${mine === "retry" ? "Retrying…" : "Retry"} ${letter}`}
                    title="Run this option again with the same direction. Only this tile changes"
                    data-testid={`retry-${v.id}`}
                  >
                    {mine === "retry" ? "Retrying…" : "Retry"}
                  </button>
                  <button
                    type="button"
                    className="ip-tile-open"
                    onClick={() => void onRegenerate(v, "more")}
                    disabled={busy || handedOff || failed || regenerating || variants.length < 2}
                    aria-label={`${mine === "base" ? "Making more…" : "More like this"}: ${letter}`}
                    title={`Keep ${letter} and replace the other options with close variations of it`}
                    data-testid={`morelike-${v.id}`}
                  >
                    {mine === "base" ? "Making more…" : "More like this"}
                  </button>
                </div>
              )}
              {regenError[v.id] ? (
                <p className="ip-tile-error ip-tile-regenerror" role="alert" data-testid={`regen-error-${v.id}`}>
                  {regenError[v.id]}
                </p>
              ) : null}
            </article>
          );
        })}
      </div>

      <div ref={statusRef} className="ip-board-status" role="status" data-state={pick.kind}>
        {pick.kind === "pending" && "Pushing the branch and opening a draft PR…"}
        {pick.kind === "continuing" && "Applying the option to your app…"}
        {pick.kind === "continue-error" && (
          <span role="alert" data-testid="continue-error">
            Couldn&apos;t pick {pick.letter}: {pick.message}
          </span>
        )}
        {pick.kind === "error" && `Handoff failed: ${pick.message}`}
        {pick.kind === "done" && <HandoffSummary result={pick.result} />}
      </div>
    </section>
  );
}

/** At most this many options side by side in full screen (#272). */
export const MAX_COMPARE = 4;

/** Desktop viewport each preview renders at, so tiles show the layout the designer saw (#154). 4:3, like the tile. */
export const PREVIEW_VIEWPORT = { width: 1280, height: 960 } as const;

/** Scale factor that fits a `PREVIEW_VIEWPORT.width` page into a tile `tileWidth` px wide (never upscales). */
export function previewScale(tileWidth: number): number {
  if (!(tileWidth > 0)) return 1;
  return Math.min(1, tileWidth / PREVIEW_VIEWPORT.width);
}

interface ScaledPreviewProps {
  src: string;
  title: string;
  onLoad: () => void;
  frameRef?: (el: HTMLIFrameElement | null) => void;
}

/**
 * What one option planned and what it actually did (#188): the direction's change
 * list, per-property before → after on the selected element, files changed outside
 * the selected component, and the changed files with diffs and guardrail findings.
 */
export function VariantChanges({
  v,
  before,
  beforeA11y,
  after,
  inspecting,
}: {
  v: VariantInfo;
  before?: InspaStyles;
  beforeA11y?: A11yFacts | undefined;
  after?: AfterStyles;
  inspecting: boolean;
}) {
  const changes = after?.kind === "found" ? styleChanges(before, after.styles) : [];
  const contrast = after?.kind === "found" ? regression(beforeA11y, after.a11y) : null;
  const files = v.changedFiles ?? [];
  return (
    <div className="ip-tile-changes">
      {v.direction && v.direction.changes.length > 0 && (
        <div className="ip-tile-section">
          <div className="ip-tile-sectionhead">Planned</div>
          <ul className="ip-tile-plan" data-testid={`plan-${v.id}`}>
            {v.direction.changes.map((c, k) => (
              <li key={k}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      {inspecting && (
        <div className="ip-tile-section" data-testid={`styles-${v.id}`}>
          <div className="ip-tile-sectionhead">On the selected element</div>
          {!after ? (
            <p className="ip-tile-muted">Reading styles…</p>
          ) : after.kind === "missing" ? (
            <p className="ip-tile-muted">The selected element isn't on this option's page.</p>
          ) : !before ? (
            <p className="ip-tile-muted">No “before” styles to compare with.</p>
          ) : changes.length === 0 ? (
            <p className="ip-tile-muted">No style changes on the selected element.</p>
          ) : (
            <ul className="ip-tile-styles" aria-label="Style changes">
              {changes.map((c) => (
                <li key={c.prop}>
                  <code>{c.prop}</code> <span className="ip-style-before">{c.before}</span> →{" "}
                  <span className="ip-style-after">{c.after}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {v.outsideScope && v.outsideScope.length > 0 && (
        <div className="ip-tile-outside" role="alert" data-testid={`outside-${v.id}`}>
          {v.outsideScope.map((f) => (
            <div key={f}>
              ⚠ also changed: <code>{f}</code>
            </div>
          ))}
        </div>
      )}
      {(files.length > 0 || v.diffs || v.findings || contrast) && (
        <EditResult
          testId={`result-${v.id}`}
          contrast={contrast}
          outcome={{
            kind: "done",
            files,
            ...(v.diffs ? { diffs: v.diffs } : {}),
            ...(v.findings ? { findings: v.findings } : {}),
          }}
        />
      )}
    </div>
  );
}

/**
 * An iframe laid out at a desktop viewport (1280×960) and shrunk with a CSS transform to fit its tile.
 * A narrow iframe would make the app render its mobile layout, hiding what the variant changed.
 */
function ScaledPreview({ src, title, onLoad, frameRef }: ScaledPreviewProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const measure = () => setScale(previewScale(box.clientWidth));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={boxRef} className="ip-tile-viewport" data-scale={scale.toFixed(3)}>
      <iframe
        ref={frameRef}
        className="ip-tile-frame"
        src={src}
        title={title}
        onLoad={onLoad}
        style={{ width: PREVIEW_VIEWPORT.width, height: PREVIEW_VIEWPORT.height, transform: `scale(${scale})` }}
      />
    </div>
  );
}

function SkippedNote({ reason, details }: { reason?: string; details?: string }) {
  if (!reason) return null;
  return (
    <div className="ip-note" data-testid="screenshots-skipped">
      <p>Screenshots were skipped: {reason}. The PR says so too.</p>
      {details ? (
        <details>
          <summary>Details</summary>
          <code data-testid="screenshots-skipped-details">{details}</code>
        </details>
      ) : null}
    </div>
  );
}

/** The handoff result: PR link, or the manual steps (#192). Shared with the session handoff sheet (#221). */
export function HandoffSummary({ result }: { result: HandoffResponse }) {
  const { handoff, kept } = result;
  const uncommitted = result.uncommittedNote ? (
    <p className="ip-note" data-testid="handoff-uncommitted">
      {result.uncommittedNote}
    </p>
  ) : null;
  if (handoff.prUrl) {
    return (
      <div>
        <span>
          Handed off <code>{kept}</code>:{" "}
          <a href={handoff.prUrl} target="_blank" rel="noreferrer" data-testid="pr-url">
            {handoff.prUrl}
          </a>
        </span>
        <SkippedNote reason={handoff.screenshotsSkipped} details={handoff.screenshotsSkippedDetails} />
        {uncommitted}
      </div>
    );
  }
  // #192: lead with the steps; the raw error goes in a collapsed "Details" section.
  return (
    <div>
      {handoff.warning && (
        <p className="ip-warning" role="alert" data-testid="handoff-warning">
          {handoff.warning}
        </p>
      )}
      <p>
        Kept <code>{kept}</code>. No PR was opened. Finish it by hand:
      </p>
      <pre className="ip-manual" data-testid="manual-steps">
        {handoff.manualSteps ?? `git push -u origin ${kept}\ngh pr create --draft --head ${kept}`}
      </pre>
      {handoff.manualReason && (
        <p className="ip-note" data-testid="manual-reason">
          {handoff.manualReason}
        </p>
      )}
      <SkippedNote reason={handoff.screenshotsSkipped} details={handoff.screenshotsSkippedDetails} />
      {uncommitted}
      {handoff.manualDetails && (
        <details className="ip-manual-details" data-testid="manual-details">
          <summary>Details</summary>
          <pre className="ip-manual">{handoff.manualDetails}</pre>
        </details>
      )}
    </div>
  );
}

export interface BoardPendingProps {
  /** The branches being created, e.g. `inspa/dense-pill-a`. */
  branches: string[];
  /** Direction names, when the designer reviewed the plan first (#188). */
  names?: string[];
  /** Latest progress line, shown on every tile while the agents run. */
  progress?: string;
  /** The live app at the designer's route, shown first as the **Original** tile while the options are built (#336). */
  originalUrl?: string | null;
}

/** Placeholder board while `POST /api/variants` runs: one tile per variant with its chip and progress. */
export function BoardPending({ branches, names, progress, originalUrl }: BoardPendingProps) {
  return (
    <section className="ip-board" aria-label="Variants" aria-busy="true" data-count={branches.length + (originalUrl ? 1 : 0)}>
      <div className="ip-board-grid">
        {originalUrl ? <OriginalTile url={originalUrl} /> : null}
        {branches.map((branch, i) => {
          const letter = String.fromCharCode(65 + i);
          return (
            <article
              key={branch}
              className="ip-tile ip-tile--pending"
              data-testid={`pending-${letter.toLowerCase()}`}
              data-state="running"
              aria-label={`Variant ${letter}`}
            >
              <header className="ip-tile-head">
                <span className="ip-chip ip-tile-chip" title={branch}>
                  <strong>{letter}</strong> · {branch}
                </span>
                <span className="ip-tile-state" data-state="running">
                  <span className="ip-live" data-state="busy" aria-hidden="true" />
                  Running
                </span>
              </header>
              {names?.[i] && <h3 className="ip-tile-direction">{names[i]}</h3>}
              <div className="ip-tile-preview ip-tile-preview--pending">
                <Skeleton />
                <span className="ip-tile-progress">{progress ?? "Your agent is building this option…"}</span>
              </div>
            </article>
          );
        })}
      </div>
      <div className="ip-board-status" role="status" data-state="pending">
        Creating {branches.length} options: a worktree, an agent run and a dev server each…
      </div>
    </section>
  );
}

export interface OriginalTileProps {
  /** The live app at the designer's route. */
  url: string;
  /** Ticked for full screen / side by side: the views open with the Original pane. */
  selected?: boolean;
  onSelect?: () => void;
  /** Open full screen next to an option. Absent while no option is ready to compare. */
  onOpen?: (() => void) | undefined;
}

/**
 * The **Original** tile (#336): the designer's app as it is now, live and interactive at the same
 * desktop viewport as the options, first on the board from the moment options are requested. It is
 * there to compare with, so it can't be picked: going back to the app keeps it as it is.
 */
export function OriginalTile({ url, selected = false, onSelect, onOpen }: OriginalTileProps) {
  const [loaded, setLoaded] = useState(false);
  const state = loaded ? "ready" : "starting";
  return (
    <article className="ip-tile ip-tile--original" data-testid="variant-original" data-state={state} aria-label="Original">
      <header className="ip-tile-head">
        {onSelect ? (
          <input
            type="checkbox"
            className="ip-tile-select"
            checked={selected}
            onChange={onSelect}
            aria-label="Select Original"
            title="Show the Original next to the selected options in full screen"
          />
        ) : null}
        <span className="ip-chip ip-tile-chip ip-tile-chip--original" title="Your app as it is now">
          <strong>Original</strong> · your app
        </span>
        <span className="ip-tile-state" data-state={state} data-testid="state-original">
          {loaded ? "Live" : "Loading"}
        </span>
        {onOpen ? (
          <button
            type="button"
            className="ip-tile-open"
            onClick={onOpen}
            aria-label="Open Original full screen"
            title="Full screen, next to an option: real size, interactive"
          >
            Open
          </button>
        ) : null}
      </header>
      <div className="ip-tile-preview">
        <ScaledPreview src={url} title="Original preview" onLoad={() => setLoaded(true)} />
      </div>
      <p className="ip-tile-summary" data-testid="original-note">
        Your app as it is now, to compare with. It can&apos;t be picked: Back to app keeps it unchanged.
      </p>
    </article>
  );
}

/**
 * A generating frame (Ink v8, I2): the layout assembling, not a checker. A header bar with a button, three cards and a
 * five-row table come in one after another under a soft shimmer and a faint scan line.
 */
export function Skeleton() {
  return (
    <div className="ip-gen" aria-hidden="true">
      <div className="ip-gen-scan" />
      <div className="ip-gk ip-gk-head">
        <i style={{ width: "32%" }} />
        <i className="ip-gk-btn" />
      </div>
      <div className="ip-gk-row">
        <div className="ip-gk ip-gk-card">
          <i style={{ width: "42%" }} />
          <i />
          <i style={{ width: "68%" }} />
        </div>
        <div className="ip-gk ip-gk-card">
          <i style={{ width: "30%" }} />
          <i style={{ width: "84%" }} />
          <i style={{ width: "56%" }} />
        </div>
        <div className="ip-gk ip-gk-card">
          <i style={{ width: "50%" }} />
          <i style={{ width: "74%" }} />
          <i style={{ width: "38%" }} />
        </div>
      </div>
      <div className="ip-gk ip-gk-table">
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}
