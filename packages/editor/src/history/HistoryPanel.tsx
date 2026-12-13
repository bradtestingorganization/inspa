/**
 * History and changes in the right slot (V3-10, replacing HistorySheet): a 320 px vertical timeline on the right edge
 * that shares the slot island with Inspector and RunInspector (`editor-inspector` with `data-slot="history"`).
 *
 * - Hovering or arrowing along turns moves the single scrub dot (`[data-glide="history-scrub"]`) and crossfades the
 *   canvas to that moment (`viewStep`), read-only, with the Viewing banner at top centre.
 * - Restore to here adds a new Restore turn without modifying earlier turns, with a toast to Undo it (Undo restore when it
 *   undid several turns).
 * - Opening a change shows the in-slot detail view and opens the canvas Compare slider (`[data-testid="compare-slider"]`)
 *   on the changed frame.
 * - Esc walks back one level at a time: opened change -> clear viewing back to now -> close History.
 */
import { flipTo, liquid, prefersReducedMotion, springs } from "@inspa/kit/motion";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import type { Decision } from "@inspa/protocol";
import type { ComposerCommands } from "../composer/Composer.js";
import { compose } from "../composer/compose.js";
import { fitFrames } from "../camera.js";
import { BOTTOM, EDGE, glide, RAIL_EDGE, TOP } from "../inspector/glide.js";
import { colorOfName } from "../people/CommentPins.js";
import { checkRows, handoffScore, stepScoreChip } from "../runs/check.js";
import { CheckRows, type RunsHost } from "../runs/Runs.js";
import { initials, type Step } from "../session.js";
import { useCommands, useDoc, useSession, useView, useViewApi } from "../stores.js";
import { closeCompare, openCompare } from "../surfaces/compare.js";
import { toast } from "../surfaces/toasts.js";
import { useStore } from "zustand";
import { HISTORY_SLOT_WIDTH } from "./slot.js";
import { CodeDiff } from "./CodeDiff.js";
import { fileChanges, type FileChange, type LineFinding } from "./diff.js";
import { styleChanges, type NamedToken, type StyleChange } from "./styleWords.js";
import { pulseChanged, shouldPulse } from "./pulse.js";
import { landedRevertLine, restorePlan, revertToastAction, undoLastTurnPlan, undoRestorePlan, undoTurnLabel } from "./restore.js";
import {
  FILTERS,
  changeViews,
  checkLabel,
  costLabel,
  entriesOf,
  entryAt,
  entryVerb,
  stepFile,
  filterEntries,
  followUpTarget,
  framesChanged,
  shotInText,
  shotPair,
  absoluteTime,
  relativeTime,
  skippedLabel,
  timeOf,
  withPendingRun,
  withSkipped,
  withoutFiles,
  type ChangeView,
  type HistoryEntry,
  type HistoryFilter,
  type SkippedRun,
  type StepShotsView,
} from "./turns.js";
import { bornAtTop, flipFrom, followBorn } from "./born.js";
import { FIRST_TURNS, nextTurnLimit, turnsToMount } from "./mount.js";
import "./history.css";

const said = (line: string, repo: boolean) => (repo ? line : withoutFiles(line));

export function HistoryPanel({ onClose, runs }: { onClose: () => void; runs?: RunsHost }) {
  const steps = useSession((s) => s.steps);
  const cur = useSession((s) => s.cur);
  const ready = useSession((s) => s.handoff.ready);
  const you = useSession((s) => s.you);
  const historyAt = useView((s) => s.historyAt);
  const viewing = useView((s) => s.historyViewing);
  const depth = useView((s) => s.depth);
  const reduced = useView((s) => s.reducedMotion);
  const frames = useDoc((d) => d.frames);
  const view = useViewApi();
  const { loadSkipped, loadDecisions, revertSteps } = useCommands();
  const repo = depth !== "draft" && !(frames.length > 0 && frames.every((f) => f.draft));

  const liveRuns = useStore(runs?.store ?? ({ getState: () => ({ runs: [] }), subscribe: () => () => {} } as unknown as RunsHost["store"]), (s) => s.runs);

  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [query, setQuery] = useState("");
  const [skipped, setSkipped] = useState<readonly SkippedRun[]>([]);
  const [skipTick, setSkipTick] = useState(0);
  const [decisions, setDecisions] = useState<readonly Decision[]>([]);

  useEffect(() => {
    if (!loadSkipped) return;
    let live = true;
    loadSkipped().then(
      (k) => live && setSkipped(k),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [loadSkipped, steps.length, skipTick]);

  useEffect(() => {
    if (!loadDecisions) return;
    let live = true;
    loadDecisions({}).then(
      (d) => live && setDecisions(d),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [loadDecisions, steps.length]);

  const completed = useMemo(() => withSkipped(entriesOf(steps, cur, you?.name ?? null), skipped, you?.name ?? null), [steps, cur, you, skipped]);
  const all = useMemo(() => withPendingRun(completed, liveRuns, you?.id ?? "you"), [completed, liveRuns, you]);
  const shown = useMemo(() => filterEntries(all, filter, query), [all, filter, query]);
  // The cards' "2 min ago" keeps up while History is open (V3-10 Turn card: relative, absolute on hover).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  const [selId, setSelId] = useState<number | null>(() => entryAt(all, historyAt)?.id ?? all[0]?.id ?? null);
  const [opened, setOpened] = useState<number | null>(null);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const previewBy = useRef<"pointer" | "key" | null>(null);

  // Opening via a step (See changes / landed toast) selects that turn and fits its frame in the canvas safe area (T-HI-10).
  const lastAtRef = useRef<number | null | undefined>(undefined);
  // V3-10 MO-HI-8: the turn's Changed ring pulses once per open on a turn (history/pulse.ts); reduced motion: no pulse.
  const pulsedAtRef = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    const targetEntry = entryAt(all, historyAt);
    if (historyAt !== null && targetEntry) setSelId(targetEntry.id);
    if (lastAtRef.current === historyAt && historyAt === null) return;
    lastAtRef.current = historyAt;
    const hit = entryAt(all, historyAt) ?? all[0];
    if (!hit) return;
    const touchedIds = framesChanged(hit, frames);
    const targetFrames = frames.filter((f) => touchedIds.includes(f.id));
    if (!targetFrames.length) return;
    const canvas = document.querySelector<HTMLElement>(".ed .ed-canvas");
    const vw = canvas?.clientWidth ?? 0;
    const vh = canvas?.clientHeight ?? 0;
    if (!vw || !vh) return;
    glide(view, fitFrames(targetFrames, vw, vh, { left: RAIL_EDGE + 16, right: EDGE + HISTORY_SLOT_WIDTH + 16, top: TOP, bottom: BOTTOM + 40 }));
    if (shouldPulse(historyAt, pulsedAtRef.current, view.getState().reducedMotion)) {
      pulsedAtRef.current = historyAt;
      pulseChanged(targetFrames.map((f) => f.id));
    }
  }, [historyAt, all, frames, view]);

  useEffect(() => view.setState({ historySeenAt: Date.now() }), [steps.length, view]);

  // Keep `selId` valid as entries change.
  const sel = shown.find((e) => e.id === selId) ?? shown[0] ?? null;
  // #1178 (T-MO-08): a long History mounts a chunk of turns a frame, not all of them in the open's task.
  const [mountLimit, setMountLimit] = useState(FIRST_TURNS);
  const mounted = turnsToMount(shown.length, mountLimit, sel ? shown.indexOf(sel) : -1);
  const drawn = mounted < shown.length ? shown.slice(0, mounted) : shown;
  useEffect(() => {
    if (mounted >= shown.length) return;
    const raf = requestAnimationFrame(() => setMountLimit((l) => nextTurnLimit(Math.max(l, mounted))));
    return () => cancelAnimationFrame(raf);
  }, [mounted, shown.length]);
  const openStep = sel && opened !== null ? (sel.steps.find((s) => s.n === opened) ?? null) : null;

  // Hover outlines frames; cleanup clears hover and compare slider.
  useEffect(() => {
    const e = hoveredId === null ? undefined : all.find((x) => x.id === hoveredId);
    view.getState().setHistoryHover(e ? framesChanged(e, frames) : []);
  }, [hoveredId, all, frames, view]);
  useEffect(
    () => () => {
      view.getState().setHistoryHover([]);
      closeCompare();
    },
    [view],
  );

  // Move focus into panel on mount / view transitions so focus never drops to body when ChangeOpened mounts or unmounts.
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const wasOpened = useRef(false);
  useLayoutEffect(() => {
    if (opened !== null) {
      wasOpened.current = true;
      if (!document.activeElement?.closest('[data-testid="history-change-opened"]')) {
        panelRef.current?.querySelector<HTMLElement>('[data-testid="history-back"]')?.focus({ preventScroll: true });
      }
      return;
    }
    const returning = wasOpened.current;
    wasOpened.current = false;
    if (!returning && document.activeElement?.closest('[data-testid="history"]')) return;
    const target =
      (sel ? listRef.current?.querySelector<HTMLElement>(`[data-entry="${sel.id}"]`) : null) ??
      listRef.current?.querySelector<HTMLElement>('[data-testid="history-entry"]') ??
      panelRef.current;
    target?.focus({ preventScroll: true });
  }, [opened]);

  // Keep the Esc ladder (change -> viewing -> close History) working even if focus fell outside to body.
  const stepEscRef = useRef<() => void>(() => {});
  useEffect(() => {
    const onWinKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (view.getState().popover) return;
      const t = e.target as Element | null;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || (t instanceof HTMLElement && t.isContentEditable)) return;
      if (t?.closest('[data-testid="history"]') || t?.closest('.e-sheet,[role="dialog"],.ed-pop,[data-testid="compare-handle"]')) return;
      e.preventDefault();
      e.stopPropagation();
      stepEscRef.current();
    };
    window.addEventListener("keydown", onWinKey, true);
    return () => window.removeEventListener("keydown", onWinKey, true);
  }, [view]);

  // MO-HI-3: single scrub dot `[data-glide="history-scrub"]` glides along the vertical line.
  const scrubRef = useRef<HTMLSpanElement>(null);
  const scrubTargetId = hoveredId ?? sel?.id ?? null;
  const scrubBaseTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    const scrub = scrubRef.current;
    const list = listRef.current;
    if (!scrub || !list || scrubTargetId === null) return;
    const card = [...list.querySelectorAll<HTMLElement>('[data-testid="history-entry"]')].find((el) => Number(el.dataset.entry) === scrubTargetId);
    if (!card) return;
    const desiredTop = card.offsetTop + Math.min(20, card.offsetHeight / 2);
    if (scrubBaseTop.current === null) scrubBaseTop.current = scrub.offsetTop;
    const baseRect = scrub.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    if (!baseRect.height || !listRect.height) return;
    const targetTop = listRect.top + (desiredTop - list.scrollTop);
    const animate = !reduced && !prefersReducedMotion();
    void liquid.glide(
      scrub,
      { left: baseRect.left, top: targetTop, width: baseRect.width, height: baseRect.height },
      animate ? { spring: "snap", reduce: false } : { reduce: true },
    );
    if (animate) scrub.dataset.motion = "snap";
  }, [scrubTargetId, shown.length, opened, reduced]);

  // MO-HI-9: a Restore, an Undo or a landed run is born at the top of the line on soft, and the cards below FLIP down
  // by its height on glide, so the list never jumps. A second turn landing mid-move starts each card from where it is
  // drawn. Reduced motion: the list reflows at once and the new card fades.
  const allIds = useMemo(() => all.map((e) => e.id), [all]);
  const prevAllIds = useRef<readonly number[] | null>(null);
  const cardTops = useRef<Map<number, number>>(new Map());
  // Set by the person's own Restore, Undo, ⌘Z or the toast's Undo: the turn it adds scrolls into view at the top.
  const followNext = useRef(false);
  // The turn the list scrolled up to: it takes the selection and keyboard focus once the Restore settles (AC6), so focus
  // never stays on a card the scroll has taken out of view.
  const [followFocus, setFollowFocus] = useState<number | null>(null);
  useLayoutEffect(() => {
    const born = bornAtTop(prevAllIds.current, allIds);
    prevAllIds.current = allIds;
    const before = cardTops.current;
    const list = listRef.current;
    const cards = list ? [...list.querySelectorAll<HTMLElement>('[data-testid="history-entry"]')] : [];
    cardTops.current = new Map(cards.map((c) => [Number(c.dataset.entry), c.offsetTop]));
    if (!born.length || !cards.length) return;
    const calm = reduced || prefersReducedMotion();
    // Only a Restore or Undo turn answers the person's ask; a run landing first leaves the ask armed for it.
    const asked = followNext.current && all.some((e) => born.includes(e.id) && e.steps.some((st) => st.kind === "revert"));
    if (asked) followNext.current = false;
    const to = followBorn(born, asked, list?.scrollTop ?? 0);
    if (to !== null) {
      list?.scrollTo({ top: to, behavior: calm ? "auto" : "smooth" });
      const top = Number(cards[0]?.dataset.entry);
      if (born.includes(top)) {
        setSelId(top);
        setFollowFocus(top);
      }
    }
    for (const card of cards) {
      const id = Number(card.dataset.entry);
      if (born.includes(id)) {
        card.dataset.born = "";
        void liquid.enter(card, calm ? { reduce: true } : { spring: "soft", reduce: false, origin: "top center" });
        continue;
      }
      if (calm) continue;
      const oldTop = before.get(id);
      const newTop = cardTops.current.get(id);
      if (oldTop === undefined || newTop === undefined) continue;
      const from = flipFrom(card.getBoundingClientRect(), oldTop, newTop);
      if (from) flipTo(card, from, { spring: springs.glide });
    }
  }, [all, allIds, shown, drawn.length, opened, reduced]);

  // Calculate turns ago index for any completed turn.
  const activeTurns = useMemo(() => completed.filter((e) => !e.undone), [completed]);
  const previewEntry = useCallback(
    (e: HistoryEntry | null, source: "pointer" | "key") => {
      if (!e || e.pending || !e.steps.length) {
        if (previewBy.current === source || source === "key") {
          previewBy.current = null;
          view.getState().viewStep(null);
        }
        return;
      }
      const turnsAgo = Math.max(
        0,
        activeTurns.findIndex((x) => x.id === e.id),
      );
      if (turnsAgo === 0 && !e.undone) {
        previewBy.current = null;
        view.getState().viewStep(null);
        return;
      }
      const last = e.steps[e.steps.length - 1]!;
      const changed = framesChanged(e, frames);
      const touched = changed.length ? changed : frames.filter((f) => !f.draft).map((f) => f.id);
      previewBy.current = source;
      // The banner's Restore to here shows only when restoring to this turn would take something back (T-HI-04).
      const restorable = !e.undone && !!revertSteps && restorePlan(completed, e.id, cur) !== null;
      view.getState().viewStep({ n: last.n, at: timeOf(e.at), turnsAgo, frames: touched, restorable });
    },
    [activeTurns, completed, cur, frames, revertSteps, view],
  );

  // Restore to here (T-HI-04, T-HI-09).
  const [restoring, setRestoring] = useState(false);
  // MO-HI-9: a second Restore or ⌘Z asked while one runs queues behind it (in order) and runs once the first has landed,
  // planned against the turns as they are then. `busy` closes the gap before `restoring` re-renders.
  const busy = useRef(false);
  const queued = useRef<({ kind: "restore"; id: HistoryEntry["id"] } | { kind: "undo" })[]>([]);
  // `text` is set for ⌘Z's Undo turn ("Undid …", with Undo); otherwise it is Restore's toast.
  const pendingRestoreToast = useRef<{ undoneCount: number; prevStepCount: number; text?: string } | null>(null);

  useEffect(() => {
    const info = pendingRestoreToast.current;
    if (!info || steps.length <= info.prevStepCount) return;
    const newest = steps[steps.length - 1];
    if (!newest || newest.kind !== "revert") return;
    pendingRestoreToast.current = null;
    const word = info.undoneCount === 1 ? "1 turn undone" : `${info.undoneCount} turns undone`;
    // The toast reads the new card's line, so both say the same words (V3-10 Kinds, state 5).
    toast(landedRevertLine(completed, newest.n) ?? info.text ?? `Restored. ${word}`, {
      action: revertSteps
        ? {
            label: revertToastAction(info.undoneCount),
            run: () => {
              const undoNums = undoRestorePlan({ steps: [newest] }, newest.n);
              if (!undoNums) return;
              followNext.current = true;
              revertSteps(undoNums).catch((err: unknown) => {
                followNext.current = false;
                toast(err instanceof Error && err.message ? err.message : "Couldn't undo that");
              });
            },
          }
        : undefined,
    });
  }, [steps, completed, revertSteps]);

  const handleRestore = useCallback(
    (entry: HistoryEntry): boolean => {
      if (!revertSteps) return false;
      if (busy.current || restoring) {
        queued.current.push({ kind: "restore", id: entry.id });
        return false;
      }
      const plan = restorePlan(completed, entry.id, cur);
      if (!plan) return false;
      busy.current = true;
      setRestoring(true);
      view.getState().viewStep(null);
      pendingRestoreToast.current = { undoneCount: plan.undoneCount, prevStepCount: steps.length };
      followNext.current = true;
      revertSteps(plan.stepsToRevert, { quiet: true }).then(
        () => {
          busy.current = false;
          setRestoring(false);
          setOpened(null);
        },
        (err: unknown) => {
          followNext.current = false;
          pendingRestoreToast.current = null;
          busy.current = false;
          queued.current = [];
          setRestoring(false);
          toast(err instanceof Error && err.message ? err.message : "Couldn't restore to that turn");
        },
      );
      return true;
    },
    [revertSteps, restoring, completed, cur, steps.length, view],
  );

  // The Viewing banner's Restore to here (V3-10 Anatomy › Viewing banner) asks through the view store; the restore is
  // the card's own (one new Restore turn, the toast with Undo restore).
  const restoreAsk = useView((s) => s.historyRestoreAsk);
  useEffect(() => {
    if (restoreAsk === null) return;
    view.getState().takeRestoreAsk();
    const e = completed.find((x) => x.steps.some((s) => s.n === restoreAsk));
    if (!e) return;
    previewBy.current = null;
    handleRestore(e);
    // Focus goes to the turn you restored to (the banner and its button are leaving), never to the page.
    const card = panelRef.current?.querySelector<HTMLElement>(`[data-testid="history-entry"][data-entry="${e.id}"]`);
    (card ?? panelRef.current)?.focus({ preventScroll: true });
  }, [restoreAsk, completed, handleRestore, view]);

  // AC6: after the list scrolls up to the person's new Restore or Undo turn, focus goes to that turn (not the page, and
  // not the Restore button now out of view). It waits for the restore to settle, since the button it left is disabled
  // and re-enabled on the way, and never takes focus from a text field.
  useLayoutEffect(() => {
    if (followFocus === null || restoring || opened !== null) return;
    const card = listRef.current?.querySelector<HTMLElement>(`[data-testid="history-entry"][data-entry="${followFocus}"]`);
    if (!card) return;
    setFollowFocus(null);
    const a = document.activeElement;
    if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || (a instanceof HTMLElement && a.isContentEditable)) return;
    card.focus({ preventScroll: true });
  }, [followFocus, restoring, opened, drawn]);

  // V3-10 Keys: ⌘Z with History open undoes the last turn as a new Undo turn (the toast's Undo takes it back), never
  // the session's rewind: that would move "now" under the timeline, and while viewing it would write in the past.
  const undoLastTurn = useCallback((): boolean => {
    if (!revertSteps) return false;
    if (busy.current || restoring) {
      queued.current.push({ kind: "undo" });
      return false;
    }
    const plan = undoLastTurnPlan(completed, cur);
    if (!plan) {
      toast("Nothing to undo");
      return false;
    }
    busy.current = true;
    setRestoring(true);
    previewBy.current = null;
    view.getState().viewStep(null);
    setOpened(null);
    closeCompare();
    pendingRestoreToast.current = { undoneCount: 1, prevStepCount: steps.length, text: undoTurnLabel(plan) };
    followNext.current = true;
    revertSteps(plan.steps, { quiet: true }).then(
      () => {
        busy.current = false;
        setRestoring(false);
      },
      (err: unknown) => {
        followNext.current = false;
        pendingRestoreToast.current = null;
        busy.current = false;
        queued.current = [];
        setRestoring(false);
        toast(err instanceof Error && err.message ? err.message : "Couldn't undo that turn");
      },
    );
    return true;
  }, [revertSteps, restoring, completed, cur, steps.length, view]);

  // MO-HI-9: run what queued once the running Restore or Undo has settled and its turn is in the list (its toast has
  // read it, or a later step has), so the next plan sees it. A queued ask that has nothing left to do is skipped; a failure clears the queue.
  useEffect(() => {
    const p = pendingRestoreToast.current;
    if (restoring || busy.current || (p && steps.length <= p.prevStepCount)) return;
    while (queued.current.length) {
      const next = queued.current.shift()!;
      if (next.kind === "undo") {
        if (undoLastTurn()) return;
        continue;
      }
      const e = completed.find((x) => x.id === next.id);
      if (e && handleRestore(e)) return;
    }
  }, [restoring, steps, completed, handleRestore, undoLastTurn]);
  const undoKeyRef = useRef(undoLastTurn);
  undoKeyRef.current = undoLastTurn;
  useEffect(() => {
    const onUndoKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyZ" || !(e.metaKey || e.ctrlKey) || e.altKey || e.defaultPrevented) return;
      const t = e.target as Element | null;
      if (
        t instanceof HTMLInputElement ||
        t instanceof HTMLTextAreaElement ||
        t instanceof HTMLSelectElement ||
        (t instanceof HTMLElement && t.isContentEditable)
      )
        return;
      if (view.getState().popover) return;
      // ⌘⇧Z stays the session's Redo, except while viewing the past (read-only, T-HI-03): there it does nothing.
      if (e.shiftKey && !view.getState().historyViewing) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.shiftKey) undoKeyRef.current();
    };
    window.addEventListener("keydown", onUndoKey, true);
    return () => window.removeEventListener("keydown", onUndoKey, true);
  }, [view]);

  const selectTurn = useCallback(
    (id: number, source: "pointer" | "key" = "key") => {
      setSelId(id);
      setOpened(null);
      const target = shown.find((x) => x.id === id) ?? null;
      previewEntry(target, source);
      if (source === "key") {
        requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-entry="${id}"]`)?.focus({ preventScroll: true }));
      }
    },
    [shown, previewEntry],
  );

  const onListKey = (e: ReactKeyboardEvent) => {
    if (!sel || opened !== null) return;
    const i = shown.indexOf(sel);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const next = shown[Math.min(shown.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)))];
      if (next) selectTurn(next.id, "key");
    } else if (e.key === "Enter" && sel.steps.length && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      e.stopPropagation();
      setOpened(sel.steps[0]!.n);
    }
  };

  // V3-10 Esc ladder: change -> back to now -> close History.
  const stepEsc = () => {
    if (opened !== null) {
      setOpened(null);
      closeCompare();
      return;
    }
    if (viewing) {
      previewBy.current = null;
      view.getState().viewStep(null);
      return;
    }
    onClose();
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="editor-steps"]')?.focus());
  };
  stepEscRef.current = stepEsc;

  const onPanelKey = (e: ReactKeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
      if ((e.target as HTMLInputElement).value) return;
    }
    e.preventDefault();
    e.stopPropagation();
    stepEsc();
  };

  const turnCount = completed.length;

  return (
    <div ref={panelRef} className="ed-hist-panel" data-testid="history" tabIndex={-1} onKeyDown={onPanelKey}>
      <header className="v-ih ed-hist-header">
        <div className="t">
          <span className="ed-hist-title">History</span>
          {turnCount > 0 && (
            <span className="v-chip ed-hist-count" data-testid="history-turns-count">
              {turnCount === 1 ? "1 turn" : `${turnCount} turns`}
            </span>
          )}
          <button
            type="button"
            className="v-ib"
            aria-label="Close History"
            data-testid="history-close"
            onClick={() => {
              view.getState().viewStep(null);
              closeCompare();
              onClose();
            }}
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
        {turnCount > 0 && (
          <div className="ed-hist-subtools">
            <span className="src">{ready === 1 ? "1 change not sent to dev" : `${ready} changes not sent to dev`}</span>
            <input
              type="search"
              className="ip-kit-input ip-kit-input--sm ed-hist-search"
              placeholder="Find a prompt or change"
              aria-label="Find a prompt or change"
              value={query}
              onChange={(ev) => setQuery(ev.target.value)}
              data-testid="history-search"
            />
            <span className="v-iseg ed-hist-seg" role="tablist" aria-label="Show">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === f.id}
                  className={filter === f.id ? "on" : undefined}
                  onClick={() => setFilter(f.id)}
                  data-testid={`history-filter-${f.id}`}
                >
                  {f.label}
                </button>
              ))}
            </span>
          </div>
        )}
      </header>

      {sel && openStep ? (
        <ChangeOpened
          entry={sel}
          step={openStep}
          repo={repo}
          onBack={() => {
            setOpened(null);
            closeCompare();
          }}
          onClose={() => {
            setOpened(null);
            closeCompare();
            onClose();
          }}
        />
      ) : (
        <div
          className="ed-hist-tl"
          // V3-10 Screen readers: the timeline is a listbox of turns, each an option. A listbox must own options (axe
          // aria-required-children), so the empty state renders in a plain container, not an empty listbox.
          role={shown.length > 0 ? "listbox" : undefined}
          aria-label={shown.length > 0 ? "Turns" : undefined}
          ref={listRef}
          onKeyDown={onListKey}
          onPointerLeave={() => {
            setHoveredId(null);
            if (previewBy.current === "pointer") {
              previewBy.current = null;
              view.getState().viewStep(null);
            }
          }}
          data-testid="history-entries"
        >
          {shown.length > 0 && <span ref={scrubRef} className="ed-hist-scrub" data-glide="history-scrub" aria-hidden="true" />}
          {shown.length === 0 ? (
            <div className="ed-hist-empty" data-testid="history-empty">
              <b>{all.length ? "Nothing matches" : "Nothing has changed yet"}</b>
              <p>
                {all.length
                  ? "Try clearing your search or filter."
                  : "Every prompt, direct edit and pick lands here as a turn. You can go back to any of them."}
              </p>
            </div>
          ) : (
            drawn.map((e, idx) => {
              const selected = sel?.id === e.id;
              // A settled run with no change (#1732) is never where the files are: "now" stays on the newest turn.
              const isNow = e.id === drawn.find((x) => !x.settled)?.id && !e.pending && !e.undone;
              const isViewingThis = !!(viewing && e.steps.some((s) => s.n === viewing.n));
              const canRestore = !e.pending && !isNow && !e.undone && e.steps.length > 0 && !!revertSteps;
              return (
                <TurnCard
                  key={e.id}
                  entry={e}
                  index={idx}
                  selected={selected}
                  isNow={isNow}
                  isViewing={isViewingThis}
                  now={now}
                  repo={repo}
                  restoring={restoring}
                  canRestore={canRestore}
                  decision={e.kind === "pick" ? decisions.find((d) => d.links.step !== undefined && e.steps.some((s) => s.n === d.links.step)) : undefined}
                  onSelect={() => {
                    setSelId(e.id);
                    previewEntry(e, "key");
                  }}
                  onHover={() => {
                    setHoveredId(e.id);
                    if (previewBy.current !== "key") previewEntry(e, "pointer");
                  }}
                  onOpenChange={(n) => {
                    setSelId(e.id);
                    setOpened(n);
                  }}
                  onRestore={() => handleRestore(e)}
                  onRanSkipped={() => setSkipTick((t) => t + 1)}
                />
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A card action inside a turn. A turn is a listbox option (V3-10 Screen readers) and an option's content is
 * presentational, so no focusable widget may sit inside it, not even one with tabindex -1 (axe nested-interactive,
 * #1312). The action is drawn as a kit button and clicked with the pointer; the keyboard and screen readers reach the
 * same actions the way V3-10's Keyboard rows say: ↑ ↓ previews a turn and the Viewing banner holds Restore to here and
 * Back to now; ↵ opens the turn's change, where Tab reaches its buttons.
 */
function Act({
  testId,
  className = "ip-kit-btn ip-kit-btn--sm",
  disabled = false,
  expanded,
  onAct,
  children,
}: {
  testId: string;
  className?: string;
  disabled?: boolean;
  expanded?: boolean;
  onAct?: () => void;
  children: ReactNode;
}) {
  return (
    <span
      className={className}
      aria-hidden="true"
      data-act=""
      data-disabled={disabled || !onAct ? "" : undefined}
      data-expanded={expanded === undefined ? undefined : String(expanded)}
      data-testid={testId}
      onClick={(ev) => {
        ev.stopPropagation();
        if (!disabled && onAct) onAct();
      }}
    >
      {children}
    </span>
  );
}

function TurnCard({
  entry: e,
  index,
  selected,
  isNow,
  isViewing,
  now,
  repo,
  restoring,
  canRestore,
  decision,
  onSelect,
  onHover,
  onOpenChange,
  onRestore,
  onRanSkipped,
}: {
  entry: HistoryEntry;
  index: number;
  selected: boolean;
  isNow: boolean;
  isViewing: boolean;
  /** The clock the relative times read against (ticks while History is open). */
  now: number;
  repo: boolean;
  restoring: boolean;
  canRestore: boolean;
  decision?: Decision | undefined;
  onSelect: () => void;
  onHover: () => void;
  onOpenChange: (n: number) => void;
  onRestore: () => void;
  onRanSkipped: () => void;
}) {
  const n = e.steps.length;
  const you = useSession((s) => s.you?.name ?? null);
  const person = e.mine ? (you ?? e.who) : e.who;
  const cost = costLabel(e.cost);
  const check = checkLabel(e.check);
  const score =
    n === 1
      ? stepScoreChip(e.steps[0]?.check, !repo)
      : handoffScore(
          e.steps.map((s) => s.check),
          !repo,
        )?.chip;
  const firstStep = e.steps[0];
  const label = e.prompt ?? said(e.line, repo);
  const when = relativeTime(e.at, now);
  const whoId = `ed-turn-who-${String(e.id).replace(/[^\w-]/g, "_")}`;
  // AU-11: the prompt shows once per card. A change whose name only repeats it shows its pictures and file, not the words again.
  const same = (t: string) => t.trim().toLowerCase() === label.trim().toLowerCase();

  return (
    <div
      // V3-10 Screen readers: each turn is an option, its prompt as name, who and when as description.
      role="option"
      aria-selected={selected}
      data-selected={selected ? "true" : undefined}
      aria-current={isViewing ? "step" : undefined}
      aria-label={label}
      aria-describedby={whoId}
      tabIndex={selected ? 0 : -1}
      data-testid="history-entry"
      data-entry={e.id}
      data-kind={e.kind}
      data-pending={e.pending ? "" : undefined}
      data-undone={e.undone ? "" : undefined}
      data-viewing={isViewing ? "" : undefined}
      className="ed-turn"
      style={{ ["--ed-hi-i" as string]: Math.min(index, 6) } as React.CSSProperties}
      onClick={onSelect}
      onPointerEnter={onHover}
    >
      {/* The option's description: who and when ("You · 2 min ago"), and whether it is now or being viewed. */}
      <span className="ed-sr" id={whoId}>
        {[e.who, when, isNow ? "now" : isViewing ? "viewing" : ""].filter(Boolean).join(" · ")}
      </span>
      <div className="ed-turn-who" aria-hidden="true">
        {e.pending ? (
          <span className="ed-turn-dot" aria-hidden="true" />
        ) : (
          // The person's colour from the kit's set (light and dark keyed), initials on the tinted disc.
          <span className="v-av" data-person={colorOfName(person)} data-testid="history-avatar" aria-hidden="true">
            {initials(person)}
          </span>
        )}
        <b>{e.who}</b>
        {e.at !== undefined && when && (
          <time className="tm" dateTime={new Date(e.at).toISOString()} title={absoluteTime(e.at)} data-testid="history-when">
            <span aria-hidden="true">· </span>
            {when}
          </time>
        )}
        {isNow && (
          <span className="ed-turn-badge" data-testid="history-here">
            now
          </span>
        )}
        {isViewing && !isNow && <span className="ed-turn-badge ed-turn-badge--view">viewing</span>}
      </div>

      <div className="ed-turn-prompt">{label}</div>

      <div className="ed-turn-meta">
        <span>
          {e.agent ? `${e.agent} · ` : ""}
          {e.pending ? "Working…" : e.settled ? e.settled : n === 0 ? entryVerb(e.kind) : n === 1 ? "1 change" : `${n} changes`}
          {check ? ` · ${check}` : ""}
          {cost ? ` · ${cost}` : ""}
        </span>
        {score && (
          <span className={`v-score${score.miss ? " v-score--miss" : ""}`} data-testid="history-score" title={score.title}>
            {score.text}
          </span>
        )}
        {e.skipped?.length ? (
          <span className="ed-turn-badge" data-testid="history-skipped-pill">
            {skippedLabel(e)}
          </span>
        ) : null}
      </div>

      {decision && <PickLine decision={decision} />}

      {firstStep && (
        <div className="ed-turn-changes">
          {e.steps.map((s) => (
            <div key={s.n} className="ed-turn-ch" data-testid="history-change">
              <Shots n={s.n} small />
              <div className="ed-turn-ch-info">
                {!same(said(s.label, repo)) && <span className="n">{said(s.label, repo)}</span>}
                {repo && stepFile(s) && (
                  <span className="f" data-testid="history-file">
                    {stepFile(s)}
                  </span>
                )}
              </div>
              <Act testId="history-open-change" onAct={() => onOpenChange(s.n)}>
                Open
              </Act>
            </div>
          ))}
        </div>
      )}

      {(e.skipped ?? []).map((k) => (
        <SkippedRow key={k.id} entry={e} run={k} repo={repo} onRan={onRanSkipped} />
      ))}

      {canRestore && (
        <div className="ed-turn-acts">
          <Act testId="history-revert-turn" disabled={restoring} onAct={onRestore}>
            {restoring ? "Restoring…" : "Restore to here"}
          </Act>
        </div>
      )}
    </div>
  );
}

function SkippedRow({ entry: e, run: k, repo, onRan }: { entry: HistoryEntry; run: SkippedRun; repo: boolean; onRan: () => void }) {
  const { prompt } = useCommands() as ReturnType<typeof useCommands> & ComposerCommands;
  const frames = useDoc((d) => d.frames);
  const [busy, setBusy] = useState(false);
  const runNow = prompt
    ? () => {
        if (busy) return;
        setBusy(true);
        const target = followUpTarget({ ...e, steps: [], skipped: [k] }, frames);
        Promise.resolve(prompt({ text: k.rerun.prompt, target, mode: "visual", x3: false, agent: "claude", mentions: [] })).then(
          () => {
            setBusy(false);
            onRan();
          },
          (err: unknown) => {
            setBusy(false);
            toast(err instanceof Error && err.message ? err.message : "Couldn't run that");
          },
        );
      }
    : undefined;
  return (
    <div className="ed-turn-skipped" data-testid="history-skipped">
      <span className="e-flag">Behaviour change · skipped</span>
      <span>{said(k.rerun.prompt || k.title, repo)}</span>
      <Act testId="history-run-now" disabled={busy} onAct={runNow}>
        {busy ? "Running…" : "Run it now"}
      </Act>
    </div>
  );
}

export function optionName(o: { letter: string; summary: string }): string {
  const t = o.summary.trim();
  return t && t.length <= 28 ? t : `Option ${o.letter}`;
}

/** `92% on-system`, or null when the option changed no values (nothing to score is not 100%). */
export function onSystemText(metrics: { onSystem?: number | undefined } | undefined): string | null {
  return typeof metrics?.onSystem === "number" ? `${Math.round(metrics.onSystem * 100)}% on-system` : null;
}

/**
 * The rows of a pick's Why view (#1196, PF-Explore › "It remembers"): what it was judged on, why the winner won,
 * each loser with its reasons, and every option's on-system score at pick time.
 */
export function whyRows(d: Decision): Array<{ key: string; label: string; text: string; score: string | null }> {
  const rows: Array<{ key: string; label: string; text: string; score: string | null }> = [];
  if (d.criteria.length) rows.push({ key: "criteria", label: "Judged on", text: d.criteria.join(", "), score: null });
  rows.push({
    key: `won-${d.chosen.letter}`,
    label: `${d.chosen.letter === "mix" ? "Mix" : d.chosen.letter} won`,
    text: d.chosen.why ?? "No reason given",
    score: onSystemText(d.chosen.metrics),
  });
  for (const l of d.losers)
    rows.push({
      key: `lost-${l.letter}`,
      // DX-6: an option the designer threw away since keeps its reasons here; it says so.
      label: l.lives.kind === "thrown-away" ? `${l.letter} lost · thrown away` : `${l.letter} lost`,
      text: l.reasons.length ? l.reasons.join("; ") : "No reason given",
      score: onSystemText(l.metrics),
    });
  return rows;
}

function PickLine({ decision: d }: { decision: Decision }) {
  const name = d.chosen.letter === "mix" ? "a mix" : optionName({ letter: d.chosen.letter, summary: d.chosen.summary });
  const [open, setOpen] = useState(false);
  return (
    <div className="ed-turn-pick" data-testid="history-pick">
      Picked <b>{name}</b>
      <Act testId="history-why-toggle" className="ed-turn-why-toggle" expanded={open} onAct={() => setOpen((o) => !o)}>
        Why
      </Act>
      {open && (
        <dl className="ed-turn-why" data-testid="history-why">
          {whyRows(d).map((r) => (
            <div key={r.key} className="ed-turn-why-row" data-testid={`history-why-${r.key}`}>
              <dt>{r.label}</dt>
              <dd>
                {r.text}
                {r.score && <span className="ed-turn-why-score">{r.score}</span>}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function ChangeOpened({
  entry: e,
  step: s,
  repo,
  onBack,
  onClose,
}: {
  entry: HistoryEntry;
  step: Step;
  repo: boolean;
  onBack: () => void;
  onClose: () => void;
}) {
  const { revertSteps } = useCommands();
  const view = useViewApi();
  const frames = useDoc((d) => d.frames);
  const [busy, setBusy] = useState(false);
  const views = changeViews(repo).filter((v) => v.id !== "slider");
  const [mode, setMode] = useState<ChangeView>("side");
  const i = e.steps.indexOf(s);
  const file = repo ? stepFile(s) : null;
  const targetFrame = (s.route ? frames.find((f) => f.route === s.route && !f.draft) : undefined) ?? frames.find((f) => !f.draft) ?? frames[0];

  // MO-HI-6 & T-HI-08: glide camera to the changed frame and open interactive canvas split (`compare-slider`).
  useEffect(() => {
    if (!targetFrame) return;
    openCompare({ frameId: targetFrame.id, other: { stepN: s.n, label: "Before" }, label: "After" });
    const canvas = document.querySelector<HTMLElement>(".ed .ed-canvas");
    const vw = canvas?.clientWidth ?? 0;
    const vh = canvas?.clientHeight ?? 0;
    if (vw && vh) {
      glide(view, fitFrames([targetFrame], vw, vh, { left: RAIL_EDGE + 16, right: EDGE + HISTORY_SLOT_WIDTH + 16, top: TOP, bottom: BOTTOM + 40 }));
    }
    return () => closeCompare();
  }, [targetFrame, s.n, view]);

  const showOnCanvas = () => {
    if (!targetFrame) return;
    view.getState().select(targetFrame.id);
    const canvas = document.querySelector<HTMLElement>(".ed .ed-canvas");
    const vw = canvas?.clientWidth ?? 0;
    const vh = canvas?.clientHeight ?? 0;
    if (vw && vh) glide(view, fitFrames([targetFrame], vw, vh, { left: RAIL_EDGE + 16, right: EDGE + HISTORY_SLOT_WIDTH + 16, top: TOP, bottom: BOTTOM + 40 }));
  };

  const ask = () => {
    view.getState().viewStep(null);
    closeCompare();
    onClose();
    const target = followUpTarget({ ...e, steps: [s] }, frames);
    compose({
      text: `About "${s.label}": `,
      mentions: s.component ? [{ kind: "component", id: s.component, label: s.component }] : file ? [{ kind: "file", id: file, label: file }] : [],
      ...(target.frameId || target.element ? { target } : {}),
    });
  };

  const revert = revertSteps
    ? () => {
        setBusy(true);
        revertSteps([s.n]).then(
          () => {
            setBusy(false);
            onBack();
          },
          (err: unknown) => {
            setBusy(false);
            toast(err instanceof Error && err.message ? err.message : "Couldn't undo that");
          },
        );
      }
    : undefined;

  return (
    <div className="ed-hist-open" data-testid="history-change-opened">
      <div className="ed-hist-dh">
        <button type="button" className="ed-hist-back" onClick={onBack} data-testid="history-back">
          ‹ Timeline
        </button>
        <div className="t">{said(s.label, repo)}</div>
        <div className="s">
          Change {i + 1} of {e.steps.length}
          {e.agent ? ` · ${e.agent}` : ""}
        </div>
        {views.length > 1 && (
          <span className="v-iseg ed-hist-views" role="tablist" aria-label="View" data-testid="history-views">
            {views.map((v) => (
              <button
                key={v.id}
                type="button"
                role="tab"
                aria-selected={mode === v.id}
                className={mode === v.id ? "on" : undefined}
                onClick={() => setMode(v.id)}
                data-testid={`history-view-${v.id}`}
              >
                {v.label}
              </button>
            ))}
          </span>
        )}
      </div>

      <div className="ed-hist-view" key={mode}>
        {mode === "code" && repo ? <StepCode n={s.n} findings={s.check?.result.findings} /> : <Shots n={s.n} route={s.route} repo={repo} />}
      </div>

      <div className="ed-hist-kv">
        <StyleRow n={s.n} />
        {s.component && (
          <>
            <span className="k">Element</span>
            <span>
              <span className="i-chip">◇ {s.component}</span>
            </span>
          </>
        )}
        {file && (
          <>
            <span className="k">File</span>
            <span className="ed-mono" data-testid="history-file">
              {file}
            </span>
          </>
        )}
      </div>

      {s.check && !repo && <CheckRows rows={checkRows(s.check, undefined)} />}

      <div className="ed-hist-ft">
        <button type="button" className="ip-kit-btn ip-kit-btn--sm" onClick={showOnCanvas} data-testid="history-show-on-canvas">
          Show on canvas
        </button>
        <button type="button" className="ip-kit-btn ip-kit-btn--sm" onClick={ask} data-testid="history-ask">
          Ask about this change
        </button>
        <button
          type="button"
          className="ip-kit-btn ip-kit-btn--sm ip-kit-btn--danger"
          disabled={!revert || busy}
          onClick={revert}
          data-testid="history-revert-change"
        >
          Undo this change
        </button>
      </div>
    </div>
  );
}

const SHOT_POLL_MS = 1500;
const SHOT_POLL_TRIES = 12;

function useStepShots(n: number): StepShotsView | null {
  const { loadStepShots } = useCommands();
  const [shots, setShots] = useState<StepShotsView | null>(null);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (!loadStepShots) {
      setShots({ why: "No picture for this change" });
      return;
    }
    const ask = (tries: number) =>
      loadStepShots(n).then(
        (r) => {
          if (!live) return;
          setShots(r);
          if (r.pending && tries > 0) timer = setTimeout(() => void ask(tries - 1), SHOT_POLL_MS);
        },
        () => live && setShots({ why: "No picture for this change" }),
      );
    void ask(SHOT_POLL_TRIES);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [n, loadStepShots]);
  return shots;
}

function Shots({ n, small, route, repo }: { n: number; small?: boolean; route?: string; repo?: boolean }) {
  const shots = useStepShots(n);
  const frames = useDoc((d) => d.frames);
  const pair = shotPair(shots);
  const shotRoute = route ?? shots?.conditions?.route?.split("?")[0];
  const shotIn = small ? "" : shotInText(shots?.conditions, shotRoute ? frames.find((f) => f.route === shotRoute)?.name : undefined, !!repo);
  return (
    <div className={small ? "ed-hist-shots ed-hist-shots--sm" : "ed-hist-shots"}>
      <div className={small ? "ed-hist-ba ed-hist-ba--sm" : "ed-hist-ba"} data-of={pair.of} data-testid={small ? `history-shots-${n}` : "history-before-after"}>
        {(["before", "after"] as const).map((k) => {
          const label = k === "before" ? "Before" : "After";
          const pending = k === "after" && !pair.after && !!shots?.pending;
          return (
            <figure key={k}>
              <figcaption>{label}</figcaption>
              {pair[k] ? (
                <img src={pair[k]} alt={`${label} change ${n}`} draggable={false} />
              ) : pending ? (
                <i className="ed-hist-pending" role="img" aria-label={`Taking the after picture of change ${n}`} data-testid={`history-shot-pending-${n}`} />
              ) : (
                <i aria-hidden="true" />
              )}
            </figure>
          );
        })}
      </div>
      {shots?.why && !pair.before && !pair.after && !shots.pending && (
        <p className="ed-hist-note" data-testid="history-shots-why">
          {shots.why}
        </p>
      )}
      {shotIn && (
        <p className="ed-hist-note" data-testid="history-shot-in">
          Shot at {shotIn}
        </p>
      )}
    </div>
  );
}

type StepDiffLoad = { kind: "loading" } | { kind: "ok"; files: FileChange[] } | { kind: "error" };

/**
 * A step's diff split into files (`stepDiff`), shared by Code and Style so a view switch reads it once (cached per
 * host function, so another session's step n never answers). Left out by the host: no files.
 */
const diffCache = new WeakMap<(n: number) => Promise<string>, Map<number, Promise<FileChange[]>>>();
function useStepDiff(n: number): StepDiffLoad {
  const { stepDiff } = useCommands();
  const [load, setLoad] = useState<StepDiffLoad>({ kind: "loading" });
  useEffect(() => {
    if (!stepDiff) return setLoad({ kind: "ok", files: [] });
    let live = true;
    setLoad({ kind: "loading" });
    let byN = diffCache.get(stepDiff);
    if (!byN) diffCache.set(stepDiff, (byN = new Map()));
    let p = byN.get(n);
    if (!p) {
      const cache = byN;
      p = stepDiff(n).then(fileChanges);
      cache.set(n, p);
      p.catch(() => cache.delete(n));
    }
    p.then(
      (files) => live && setLoad({ kind: "ok", files }),
      () => live && setLoad({ kind: "error" }),
    );
    return () => {
      live = false;
    };
  }, [n, stepDiff]);
  return load;
}

const NO_TOKENS: readonly NamedToken[] = [];

/**
 * One change opened › Style (#880, V3-10 "what changed in words: tokens by name, never raw CSS"): the step's style
 * changes read from its diff (./styleWords.ts). No rows when the step changed no style it can read; no file names.
 */
function StyleRow({ n }: { n: number }) {
  const { getTokens } = useCommands();
  const load = useStepDiff(n);
  const [tokens, setTokens] = useState<readonly NamedToken[]>(NO_TOKENS);
  useEffect(() => {
    let live = true;
    getTokens?.().then(
      (t) => live && setTokens(t),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [getTokens]);
  const rows: StyleChange[] = useMemo(() => (load.kind === "ok" ? styleChanges(load.files, tokens) : []), [load, tokens]);
  if (!rows.length) return null;
  return (
    <>
      <span className="k">Style</span>
      <ul className="ed-hist-style" data-testid="history-style">
        {rows.map((r, i) => (
          <li key={i}>
            <span className="p">{r.prop}</span>
            {r.before !== null && <span className="i-chip ed-hist-tok">{r.before}</span>}
            <span className="ar" aria-hidden="true">
              →
            </span>
            {r.after !== null ? <span className="i-chip ed-hist-tok">{r.after}</span> : <span className="none">none</span>}
            <span className="ed-hist-vh">{`${r.prop}${r.before !== null ? ` from ${r.before}` : ""} to ${r.after ?? "none"}`}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** One step's code, with the findings its check landed with (RN-11) under the added lines they flag. */
function StepCode({ n, findings }: { n: number; findings?: readonly LineFinding[] }) {
  const load = useStepDiff(n);
  if (load.kind === "loading") return <p className="ed-hist-note">Reading the change…</p>;
  if (load.kind === "error") return <p className="ed-hist-note">Couldn't read this change.</p>;
  if (!load.files.length) return <p className="ed-hist-note">This change left the files as they were.</p>;
  return <CodeDiff files={load.files} findings={findings} />;
}
