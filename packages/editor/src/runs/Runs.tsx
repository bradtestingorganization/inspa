/**
 * The run stack (master doc › Canvas screens › V3-09 Runs, RN-1 to RN-13): every run is one line in a stack that grows
 * out of the top of the composer, with the composer's x and width and its bottom 8 px above the capsule (or the decide
 * strip). The line that needs you leads; a landed (or stopped) line says so for 4 s, then leaves; over three lines the
 * stack folds into one summary line (⌘J, hover or click expands it). Approval, question, plan, clash, failure and a
 * run's detail are the line grown into a card (MO-RN-6). The card bodies below are the E11 cards (@inspa/kit/runs.css).
 *
 * A polite live region says when a run lands or needs you (E14 SY-2).
 */
import { flipTo, liquid, springs } from "@inspa/kit/motion";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useStore } from "zustand";
import "@inspa/kit/menu.css";
import "@inspa/kit/shell.css";
import "@inspa/kit/runs.css";
import "./runs.css";
import { useComposerAnchor } from "../composer/anchor.js";
import { useDocApi, useSession, useView, useViewApi } from "../stores.js";
import { announce } from "../regions.js";
import { createPanelCamera } from "../panels/flights.js";
import { flyTarget } from "../panels/geometry.js";
import {
  canResend,
  keptCount,
  lineStatus,
  lineWord,
  runCost,
  runGroups,
  runMeta,
  optionsDecided,
  segments,
  simpleList,
  SOLO,
  stackOf,
  STATE_WORD,
  summaryText,
  type Run,
  type RunsCommands,
  type RunsStore,
} from "./store.js";
import { checkRows, checkWord, scoreMiss, scoreText, type CheckRow } from "./check.js";
import { allowLabel, approvalRule, approvalSummary, approvalTitle } from "./approval.js";
import { RunBlast } from "./RunBlast.js";
import { closeCompare, openCompare } from "../surfaces/compare.js";
import { errorLine, failureTitle, failureWhere, triedFixLine } from "./failure.js";
import { clashLabels } from "./clash.js";
import { isHeldWait, waitingLine } from "./waiting.js";
import { useRunsKeys } from "./useRunsKeys.js";
import { plannedFrames } from "./editing.js";
import { mixClashes, mixedOptions, mixPicks, sectionName } from "./mix.js";
import { createLineLife, keptPast, LINE_MS, newlyEnded, type LineLife } from "./landed.js";
import { useLiquid } from "../useLiquid.js";

export interface RunsHost {
  store: RunsStore;
  commands: RunsCommands;
}

/** MO-RN-8: the expanded stack folds 600 ms after the pointer leaves it. */
export const FOLD_AFTER_MS = 600;

export function Runs({ host }: { host: RunsHost }) {
  const { store } = host;
  const runs = useStore(store, (s) => s.runs);
  const filter = useStore(store, (s) => s.filter);
  const expanded = useStore(store, (s) => s.expanded);
  const said = useStore(store, (s) => s.said);
  useEffect(() => {
    if (!said.text) return;
    announce(said.text, /\bneeds you\b/i.test(said.text));
  }, [said.n, said.text]);
  const hidden = useView((s) => s.chromeHidden);
  // A draft file (no repo) draws the Simple column (SY-3): the depth follows the file.
  const simple = useView((s) => s.depth === "draft");
  const you = useSession((s) => s.you?.id ?? SOLO);
  const at = useComposerAnchor();
  const root = useRef<HTMLElement>(null);

  // MO-RN-11..13: an ended line's 4 s; when they are over it leaves the stack for Landed today.
  const [showing, setShowing] = useState<ReadonlySet<string>>(() => new Set());
  const life = useMemo(
    () =>
      createLineLife(undefined, (id) =>
        setShowing((cur) => {
          const next = new Set(cur);
          next.delete(id);
          return next;
        }),
      ),
    [],
  );
  useEffect(() => () => life.dispose(), [life]);
  useEffect(
    () =>
      store.subscribe((s, prev) => {
        if (s.runs === prev.runs) return;
        const ended = newlyEnded(s.runs, prev.runs);
        if (!ended.length) return;
        for (const r of ended) life.start(r.id);
        setShowing((cur) => new Set([...cur, ...ended.map((r) => r.id)]));
      }),
    [store, life],
  );

  const stack = stackOf(runs, showing, filter, you);
  // V3-09 C: an expanded deck keeps the lines you look at past their 4 s (hover or focus); it says so.
  const [, tick] = useState(0);
  const kept = expanded && keptPast(stack.all, Date.now());
  useEffect(() => {
    if (!expanded || kept) return;
    const next = stack.all
      .filter((r) => (r.state === "landed" || r.state === "stopped") && r.endedAt !== undefined)
      .map((r) => r.endedAt! + LINE_MS - Date.now())
      .filter((ms) => ms >= 0)
      .sort((a, b) => a - b)[0];
    if (next === undefined) return;
    const t = setTimeout(() => tick((n) => n + 1), next + 20);
    return () => clearTimeout(t);
  });
  // MO-RN-8: hovering the summary expands the stack; leaving folds it after 600 ms.
  const [hover, setHover] = useState(false);
  const foldTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(foldTimer.current), []);
  const open = expanded || hover || !stack.folded;
  // Native enter and leave on the section: React's emulated ones miss the leave when the hovered summary line was
  // swapped for the lines under a pointer that never moved.
  const folded = stack.folded;
  const foldedRef = useRef(folded);
  foldedRef.current = folded;
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const enter = () => {
      clearTimeout(foldTimer.current);
      if (foldedRef.current) setHover(true);
    };
    const leave = () => {
      clearTimeout(foldTimer.current);
      foldTimer.current = setTimeout(() => setHover(false), FOLD_AFTER_MS);
    };
    el.addEventListener("pointerenter", enter);
    el.addEventListener("pointerleave", leave);
    return () => {
      el.removeEventListener("pointerenter", enter);
      el.removeEventListener("pointerleave", leave);
    };
  }, []);
  const focusFirst = useCallback(() => {
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('[data-testid="run-card"]')?.focus());
  }, []);
  useRunsKeys(store, host.commands, you, focusFirst);

  const onKey = (e: ReactKeyboardEvent) => {
    const lines = [...(root.current?.querySelectorAll<HTMLElement>('[data-testid="run-card"]') ?? [])];
    const at = lines.findIndex((l) => l === document.activeElement);
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && at >= 0) {
      e.preventDefault();
      lines[Math.max(0, Math.min(lines.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
      return;
    }
    if (e.key === "Escape" && (expanded || hover)) {
      // Esc folds the stack (a card's own Esc folds the card first, and stops there).
      e.preventDefault();
      e.stopPropagation();
      store.getState().setExpanded(false);
      setHover(false);
    }
  };

  const style = at ? { left: at.left, width: at.width, bottom: `calc(100% - ${at.top - 8}px)` } : undefined;
  return (
    <section
      ref={root}
      className="ed-stack"
      role="region"
      aria-label="Runs"
      data-testid="runs-stack"
      data-folded={stack.folded && !open ? "" : undefined}
      data-expanded={expanded ? "" : undefined}
      data-empty={stack.all.length || expanded ? undefined : ""}
      // What the session's runs came to, readable without opening the stack (the E11 pill's counts).
      data-landed={runs.filter((r) => r.state === "landed").length}
      data-failed={runs.filter((r) => r.state === "failed").length}
      data-hidden={hidden || undefined}
      data-anchored={at ? "" : undefined}
      style={style}
      onKeyDown={onKey}
    >
      <div className="ed-sr" aria-live="polite" data-testid="runs-live" key={said.n}>
        {said.text}
      </div>
      {expanded && <StackControls host={host} you={you} showing={showing} />}
      {kept && (
        <p className="ed-stack-kept" data-testid="runs-kept">
          Kept while you look · ⌘J to fold
        </p>
      )}
      {stack.folded && !open ? (
        <button
          type="button"
          className="ed-line ed-line--summary"
          data-testid="runs-summary"
          data-need={stack.counts.needs ? "" : undefined}
          aria-expanded={false}
          aria-keyshortcuts="Meta+J"
          onClick={() => {
            store.getState().setExpanded(true);
            focusFirst();
          }}
        >
          <span className="ed-line-pages" aria-hidden="true" />
          {stack.counts.needs > 0 && (
            <span className="ed-line-mark" data-mark="need" aria-hidden="true">
              !
            </span>
          )}
          <span className="ed-line-title">{summaryText(stack.counts)}</span>
          <kbd className="ed-line-kbd">⌘J</kbd>
        </button>
      ) : (
        <StackList runs={stack.all} host={host} you={you} simple={simple} life={life} />
      )}
    </section>
  );
}

/** The lines, top to bottom; a line that moves (needs you, landed) slides to its place (FLIP, snap). */
function StackList({ runs, host, you, simple, life }: { runs: Run[]; host: RunsHost; you: string | null; simple: boolean; life: LineLife }) {
  const list = useRef<HTMLUListElement>(null);
  const rects = useRef(new Map<string, DOMRect>());
  useLayoutEffect(() => {
    const next = new Map<string, DOMRect>();
    for (const el of list.current?.querySelectorAll<HTMLElement>(":scope > [data-run]") ?? []) {
      const id = el.dataset.run!;
      const was = rects.current.get(id);
      // A line that is entering, growing into its card or folding back (liquid sets data-state opening / closing) owns
      // its transform: a FLIP on top of it would paint over the morph (a Web Animation beats the inline transform) and
      // the card would jump instead of grow (T-RN-16). Its place is remembered untransformed, so the FLIP that follows
      // the motion measures from where the line is, not from a frame of the motion.
      const moving = el.dataset.state === "opening" || el.dataset.state === "closing";
      if (was && !moving) flipTo(el, was, { spring: springs.snap });
      if (moving) {
        const inline = el.style.transform;
        el.style.transform = "";
        next.set(id, el.getBoundingClientRect());
        el.style.transform = inline;
      } else {
        next.set(id, el.getBoundingClientRect());
      }
    }
    rects.current = next;
  });
  return (
    <ul ref={list} className="ed-stack-list" role="list" data-testid="runs-lines">
      {runs.map((r) => (
        <RunLine key={r.id} run={r} host={host} you={you} simple={simple} life={life} />
      ))}
    </ul>
  );
}

/** Which card a line grows into (MO-RN-6), or null when it has none of its own (it opens the detail card). */
function cardOf(run: Run): "question" | "clash" | "plan" | "options" | "approval" | "failure" | "detail" {
  if (run.question) return "question";
  if (run.merge && run.state === "conflict") return "clash";
  if (run.plan) return "plan";
  if (run.options) return "options";
  if (run.needs?.kind === "approval") return "approval";
  if (run.state === "failed") return "failure";
  return "detail";
}

/**
 * One run's line (RN-2): its mark, title, where, step segments and one or two actions; the title grows it into its
 * card. A failure opens as its card (MO-RN-14). Hover or focus pauses a landed line's 4 s.
 */
function RunLine({ run, host, you, simple, life }: { run: Run; host: RunsHost; you: string | null; simple: boolean; life: LineLife }) {
  const { commands } = host;
  const status = lineStatus(run);
  const card = cardOf(run);
  const [open, setOpen] = useState(card === "failure");
  const li = useRef<HTMLLIElement>(null);
  const morphFrom = useRef<DOMRect | null>(null);
  const view = useViewApi();
  const doc = useDocApi();
  const frameName = useDocFrameName(run.route);

  // A card whose reason went (allowed, answered, picked) folds back into the line; a new failure opens its card.
  const lastCard = useRef(card);
  useEffect(() => {
    if (lastCard.current === card) return;
    lastCard.current = card;
    // Folding returns focus to the line when it was in the card (the answered card's button is already gone).
    const a = document.activeElement;
    const had = !a || a === document.body || !!li.current?.contains(a);
    if (li.current) morphFrom.current = li.current.getBoundingClientRect();
    setOpen(card === "failure");
    if (had && card !== "failure") requestAnimationFrame(() => li.current?.focus());
  }, [card]);

  // MO-RN-1: the line enters from the composer's top edge (soft).
  useLayoutEffect(() => {
    if (li.current) void liquid.enter(li.current, { spring: "soft", origin: "50% 100%" });
  }, []);
  // MO-RN-6: the line <-> card item morphs smoothly on glide (without top jumping), and the card's body owns data-state.
  const firstLayout = useRef(true);
  useLayoutEffect(() => {
    const el = li.current;
    if (!el) return;
    const body = open ? (el.querySelector<HTMLElement>(':scope [role="group"][data-run]') ?? (el.firstElementChild as HTMLElement | null)) : null;
    if (firstLayout.current) {
      firstLayout.current = false;
      if (body) body.dataset.state = "open";
      return;
    }
    const from = morphFrom.current;
    morphFrom.current = null;
    if (!from) {
      if (body) body.dataset.state = "open";
      return;
    }
    // A list FLIP still running on this line would hold its own transform over the morph's: the morph takes over.
    for (const a of el.getAnimations()) a.cancel();
    const p = liquid.morph(el, from, { spring: "glide", radius: open ? 16 : 14 });
    if (body) {
      body.dataset.motion = el.dataset.motion ?? "glide";
      body.dataset.state = el.dataset.state ?? "open";
      void p.then(() => {
        if (body.isConnected && el.dataset.state) body.dataset.state = el.dataset.state;
      });
    }
  }, [open]);

  const toggle = (next: boolean) => {
    if (li.current) morphFrom.current = li.current.getBoundingClientRect();
    setOpen(next);
    if (!next) requestAnimationFrame(() => li.current?.focus());
    // A card may name the control to land on ([data-autofocus], the plan's Run plan, #1461): focusing a text field
    // after a click would draw its focus ring, which POL-Feel keeps for keyboard focus.
    else
      requestAnimationFrame(() =>
        (
          li.current?.querySelector<HTMLElement>("[data-autofocus]:not([disabled])") ??
          li.current?.querySelector<HTMLElement>("button:not([disabled]), input, textarea")
        )?.focus(),
      );
  };

  // MO-RN-16: follow a run: the camera glides to its frame.
  const follow = () => {
    const frames = doc.getState().frames;
    // An open run (#1134) has no route: it follows the first screen its plan names.
    const f = frames.find((x) => x.route === run.route && !x.id.startsWith("option-") && !x.draft) ?? plannedFrames(run, frames)[0];
    if (!f) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    createPanelCamera(view, () => ({ w, h })).fly(flyTarget(view.getState().camera, f, w, h, null));
  };

  const ended = status === "landed" || status === "stopped";
  const pause = ended ? () => life.pause(run.id) : undefined;
  const resume = ended ? () => life.resume(run.id) : undefined;
  const word = lineWord(run, simple);
  // A queued line is dragged to reorder the queue (RN-3); its place in the queue is on the line ("Queued · #2").
  const { store } = host;
  const position = useStore(store, (s) => s.runs.filter((r) => r.state === "queued").findIndex((r) => r.id === run.id) + 1);
  const drag =
    status === "queued" && !simple
      ? {
          draggable: true,
          onDragStart: (e: DragEvent) => {
            e.dataTransfer.setData(DRAG_TYPE, run.id);
            e.dataTransfer.effectAllowed = "move";
          },
          onDragOver: (e: DragEvent) => {
            if (e.dataTransfer.types.includes(DRAG_TYPE)) e.preventDefault();
          },
          onDrop: (e: DragEvent) => {
            const id = e.dataTransfer.getData(DRAG_TYPE);
            if (!id) return;
            e.preventDefault();
            store.getState().reorder(id, run.id);
          },
        }
      : {};

  return (
    <li
      ref={li}
      className="ed-line-item"
      data-testid="run-card"
      data-run={run.id}
      data-status={status}
      // The landed run's History step, once it is known (it is read just after the run lands): See changes opens on it.
      data-step={run.stepN}
      data-need={status === "need" ? "" : undefined}
      data-open={open ? "" : undefined}
      aria-label={`${word}, ${run.prompt}`}
      tabIndex={0}
      {...drag}
      onPointerEnter={pause}
      onPointerLeave={resume}
      onFocus={pause}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) resume?.();
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) {
          if (e.key === "Escape" && open && card !== "failure") {
            e.preventDefault();
            e.stopPropagation();
            toggle(false);
          }
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          // ↵ opens the line's card; an ended line has none, so it follows the run instead (MO-RN-16).
          if (ended) follow();
          else toggle(!open);
        } else if (e.key === "Escape" && open && card !== "failure") {
          e.preventDefault();
          e.stopPropagation();
          toggle(false);
        }
      }}
    >
      {open ? (
        <LineCard run={run} host={host} you={you} card={card} onFold={card === "failure" ? undefined : () => toggle(false)} />
      ) : (
        // A click on the line (not on a button) follows the run (MO-RN-16).
        // biome-ignore lint/a11y/useKeyWithClickEvents: the line's own Enter follows it (onKeyDown above).
        <div className="ed-line" data-mark={status} onClick={(e) => !(e.target as HTMLElement).closest("button") && follow()}>
          <LineMark status={status} />
          <button type="button" className="ed-line-title" data-testid="run-line-title" aria-expanded={false} title={run.prompt} onClick={() => toggle(true)}>
            {ended ? `${word} · ${run.prompt}` : run.prompt}
          </button>
          {frameName && !ended && <span className="ed-line-where">{frameName}</span>}
          <Segments run={run} simple={simple} />
          <LineActions
            run={run}
            commands={commands}
            word={status === "queued" && !simple ? `${word} · #${position}` : word}
            onOpen={() => toggle(true)}
            onLeave={() => life.leave(run.id)}
          />
        </div>
      )}
    </li>
  );
}

/** The name of the frame at `route` (the line's "where"), or null. */
function useDocFrameName(route: string | undefined): string | null {
  const doc = useDocApi();
  const frames = useStore(doc, (s) => s.frames);
  if (!route) return null;
  return frames.find((f) => f.route === route && !f.id.startsWith("option-") && !f.draft)?.name ?? null;
}

/** RN-2 the leading mark: orb working, ! needs you, ring queued, tick landed, red ! failed, square stopped. */
function LineMark({ status }: { status: ReturnType<typeof lineStatus> }) {
  const glyph = status === "need" || status === "failed" ? "!" : status === "landed" ? "✓" : status === "stopped" ? "■" : "";
  return (
    <span className="ed-line-mark" data-mark={status} aria-hidden="true">
      {glyph}
    </span>
  );
}

/** RN-3 step segments: 14 × 4 px bars, done green, active spark, pending grey; none on a draft file. */
function Segments({ run, simple }: { run: Run; simple: boolean }) {
  const segs = segments(run, simple);
  if (!segs.length) return null;
  return (
    <span className="ed-line-segs" aria-hidden="true">
      {segs.map((s, i) => (
        <span key={i} className="ed-line-seg" data-seg={s} />
      ))}
    </span>
  );
}

/** The one or two actions right on a line (V3-09 B): Stop, Allow, Answer, Decide, See changes, Resume. */
function LineActions({ run, commands, word, onOpen, onLeave }: { run: Run; commands: RunsCommands; word: string; onOpen: () => void; onLeave: () => void }) {
  const view = useViewApi();
  const btn = (label: string, fn: (() => void) | undefined, testid: string, primary = false) => (
    <button type="button" className={`ed-line-act${primary ? " ed-line-act--primary" : ""}`} data-testid={testid} disabled={!fn} onClick={fn}>
      {label}
    </button>
  );
  const status = lineStatus(run);
  if (status === "need") {
    if (run.needs?.kind === "approval" && !run.question && !run.plan && !run.options)
      return (
        <span className="ed-line-acts">
          {btn("See it", onOpen, "run-line-open")}
          {btn("Allow", commands.approve && (() => commands.approve!(run.id)), "run-allow", true)}
        </span>
      );
    if (run.options && !run.options.picked)
      return (
        <span className="ed-line-acts">
          <span className="ed-line-note">{`${run.options.items.length} options ready`}</span>
          {btn("Decide", () => document.querySelector<HTMLElement>('[data-testid="composer-decide-option"][aria-checked="true"]')?.focus(), "run-decide", true)}
        </span>
      );
    const label = run.question ? "Answer" : run.plan ? "Review" : "Resolve";
    return <span className="ed-line-acts">{btn(label, onOpen, "run-line-open", true)}</span>;
  }
  // RN-3 Landing: no Stop, the step is written and goes in; the line says so instead.
  if (status === "running" && run.state !== "landing")
    return <span className="ed-line-acts">{btn("Stop", commands.stop && (() => commands.stop!([run.id])), "run-stop")}</span>;
  if (status === "queued" || run.state === "landing") return <span className="ed-line-note">{word}</span>;
  // A Keep all settled it: nothing landed, so there is no change to see (#1732).
  if (status === "landed" && optionsDecided(run) === "kept") return null;
  if (status === "landed")
    return (
      <span className="ed-line-acts">
        {btn(
          "See changes",
          () => {
            view.getState().openHistory(run.stepN ?? null);
            onLeave();
          },
          "run-see-change",
          true,
        )}
      </span>
    );
  if (status === "stopped" && canResend(commands, run.id))
    return <span className="ed-line-acts">{btn("Resume", commands.resume && (() => commands.resume!(run.id)), "run-resume", true)}</span>;
  return null;
}

/** The line grown into its card: the E11 card for what the run needs, else its detail (check pass, steps, actions). */
function LineCard({
  run,
  host,
  you,
  card,
  onFold,
}: {
  run: Run;
  host: RunsHost;
  you: string | null;
  card: ReturnType<typeof cardOf>;
  onFold?: (() => void) | undefined;
}) {
  const body = (() => {
    switch (card) {
      case "question":
        return <QuestionCard run={run} commands={host.commands} />;
      case "clash":
        return <ClashCard run={run} commands={host.commands} />;
      case "plan":
        return <PlanCard run={run} commands={host.commands} />;
      case "options":
        return <OptionsCard run={run} commands={host.commands} />;
      case "approval":
        return <ApprovalCard run={run} commands={host.commands} you={you} />;
      case "failure":
        return <DismissableFailure run={run} host={host} you={you} />;
      default:
        return <PlainRunCard run={run} host={host} you={you} detail />;
    }
  })();
  return (
    <>
      {body}
      {onFold && (
        <button type="button" className="v-ib ed-line-fold" aria-label="Fold" title="Fold (Esc)" data-testid="run-fold" onClick={onFold}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="M4 6l4 4 4-4" />
          </svg>
        </button>
      )}
    </>
  );
}

/**
 * The expanded stack's controls (⌘J; the board is silent on them, #1089): whose runs, pause the queue, stop mine, and
 * Landed today (the runs whose line has left, until History holds them, V3-10).
 */
function StackControls({ host, you, showing }: { host: RunsHost; you: string | null; showing: ReadonlySet<string> }) {
  const { store, commands } = host;
  const runs = useStore(store, (s) => s.runs);
  const filter = useStore(store, (s) => s.filter);
  const paused = useStore(store, (s) => s.paused);
  const simple = useView((s) => s.depth === "draft");
  const [landedOpen, setLandedOpen] = useState(false);
  const ctl = useRef<HTMLDivElement>(null);
  // The expanded stack's controls rise out of the stack on the glide spring (V3-01 › enter); liquid sets data-state.
  useLiquid(ctl, false, { spring: "glide", origin: "50% 100%" });
  const now = Date.now();
  const mine = runs.filter((r) => r.by === you && (r.state === "running" || r.state === "waiting")).map((r) => r.id);
  const ended = (simple ? simpleList(runs, filter, you, now) : runGroups(runs, filter, you, now).ended).filter(
    (r) => (r.state === "landed" || r.state === "stopped") && !showing.has(r.id),
  );
  return (
    <div ref={ctl} className="ed-stack-ctl" data-testid="runs-controls" role="group" aria-label="Run controls">
      <div className="ed-stack-ctl-row">
        <div className="v-seg" role="group" aria-label="Whose runs">
          <button type="button" aria-pressed={filter === "everyone"} data-testid="runs-everyone" onClick={() => store.getState().setFilter("everyone")}>
            Everyone
          </button>
          <button type="button" aria-pressed={filter === "mine"} data-testid="runs-mine" onClick={() => store.getState().setFilter("mine")}>
            Mine
          </button>
        </div>
        {!simple && (
          <button type="button" className="v-act" data-testid="runs-pause" aria-pressed={paused} onClick={() => store.getState().setPaused(!paused)}>
            {paused ? "Resume queue" : "Pause queue"}
          </button>
        )}
        <button
          type="button"
          className="v-act"
          data-testid="runs-stop-mine"
          aria-keyshortcuts="Meta+Period"
          disabled={!commands.stop || !mine.length}
          onClick={() => commands.stop?.(mine)}
        >
          Stop mine ⌘.
        </button>
        <button type="button" className="v-act" aria-expanded={landedOpen} data-testid="runs-group-ended" onClick={() => setLandedOpen(!landedOpen)}>
          Landed today{ended.length > 0 ? ` ${ended.length}` : ""} {landedOpen ? "▾" : "▸"}
        </button>
      </div>
      {landedOpen && (
        <ul className="ed-stack-ended" role="list" aria-label="Landed today" data-testid="runs-list">
          {ended.map((r) => (
            <li
              key={r.id}
              className="ed-line-item"
              data-testid="run-card"
              data-run={r.id}
              data-status={lineStatus(r)}
              data-step={r.stepN}
              aria-label={`${lineWord(r, simple)}, ${r.prompt}`}
            >
              {r.options ? <OptionsCard run={r} commands={commands} /> : <PlainRunCard run={r} host={host} you={you} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A failure's card with its × (it stays until dismissed or acted on). */
function DismissableFailure({ run, host, you }: { run: Run; host: RunsHost; you: string | null }) {
  return (
    <div className="ed-run-dismissable" data-testid="run-failure-wrap">
      <FailureCard run={run} commands={host.commands} you={you} />
      <button
        type="button"
        className="v-ib ed-run-x"
        aria-label="Dismiss"
        title="Dismiss"
        data-testid="run-dismiss"
        onClick={() => host.store.getState().remove(run.id)}
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </div>
  );
}

/** The mark at the head of a card: the spark ring while it works, else a state disc whose glyph carries the state. */
export function Mark({ run }: { run: Run }) {
  if (run.needs)
    return (
      <span className="v-ic v-ic--need" aria-hidden="true">
        !
      </span>
    );
  switch (run.state) {
    case "running":
    case "landing":
      return <span className="v-ring" aria-hidden="true" />;
    case "queued":
    case "waiting":
      return <span className="v-ring v-ring--q" aria-hidden="true" />;
    case "landed":
      return (
        <span className="v-ic v-ic--ok" aria-hidden="true">
          ✓
        </span>
      );
    case "conflict":
      return (
        <span className="v-ic v-ic--warn" aria-hidden="true">
          ≠
        </span>
      );
    case "failed":
      return (
        <span className="v-ic v-ic--danger" aria-hidden="true">
          !
        </span>
      );
    case "stopped":
      return (
        <span className="v-ic v-ic--stop" aria-hidden="true">
          ■
        </span>
      );
  }
}

const DRAG_TYPE = "application/x-inspa-run";

/** Open run `id`: in the host's own place when it has one, else in the editor's run inspector (RN-3, C05). */
export function openRun(host: RunsHost, id: string): void {
  if (host.commands.open) host.commands.open(id);
  else host.store.getState().inspect(id);
}

/**
 * RN-5 the approval card: "Step 3 changes behaviour", the held change in a sentence, the rule that held it, and Allow
 * step 3 · See the change · Skip it. The Behaviour change flag rides with it (CM-9 moved onto the run card, E10).
 */
export function ApprovalCard({ run, commands, you }: { run: Run; commands: RunsCommands; you: string | null }) {
  const a = run.needs!;
  const [shown, setShown] = useState(false);
  const summary = approvalSummary(a);
  // A draft file's card asks in plain words and names no step or file (SY-3, E11 RN-5 Simple).
  const simple = useView((s) => s.depth === "draft");
  const meta = runMeta(run, you, simple);
  const title = approvalTitle(a, simple);
  return (
    <div className="v-card v-card--need ed-approval" data-testid="run-approval" data-run={run.id} role="group" aria-label={title}>
      <div className="t">
        <span className="v-ic v-ic--need" aria-hidden="true">
          !
        </span>
        <span className="ed-approval-title">{title}</span>
        {a.reasons.includes("behaviour") && (
          <span className="tag" data-testid="run-behaviour-flag">
            Behaviour change
          </span>
        )}
      </div>
      <div className="ed-approval-prompt" title={run.prompt}>
        {run.prompt}
        {meta && <span className="ed-approval-meta"> · {meta}</span>}
      </div>
      {/* The agent's own sentence can name files, so a draft file's card keeps it behind See the change (SY-3). */}
      {summary && !simple && <div>{summary}</div>}
      <div>{approvalRule(a)}</div>
      {/* P0-8: the screens the held step changes, before it is allowed. */}
      <RunBlast files={a.files} route={run.route} />
      {shown && (
        <ul className="ed-approval-files" data-testid="run-approval-files" aria-label="What would change">
          {/* A draft file names no file (SY-3): See the change says what changes, not where. */}
          {(simple ? [approvalSummary(a) ?? "The change is ready to look at on the canvas."] : a.files?.length ? a.files : ["No file list was sent"]).map(
            (f) => (
              <li key={f} className="e">
                {f}
              </li>
            ),
          )}
          {a.dependencies?.map((d) => (
            <li key={`dep:${d}`} className="e">
              Adds {d}
            </li>
          ))}
        </ul>
      )}
      {run.needsError && (
        <div className="e ed-run-error" role="alert" data-testid="run-approval-error">
          {run.needsError}
        </div>
      )}
      <div className="a">
        <button type="button" className="v-act v-act--primary" data-testid="run-allow" disabled={!commands.approve} onClick={() => commands.approve?.(run.id)}>
          {allowLabel(a, simple)}
        </button>
        <button type="button" className="v-act" data-testid="run-see-change" aria-expanded={shown} onClick={() => setShown(!shown)}>
          {shown ? "Hide the change" : "See the change"}
        </button>
        <button type="button" className="v-act" data-testid="run-skip" disabled={!commands.skip} onClick={() => commands.skip?.(run.id)}>
          Skip it
        </button>
      </div>
    </div>
  );
}

/**
 * RN-10 the failure card: what didn't land, the error in mono, where the session is now, and Fix it (a new run with
 * the error attached) · Retry from last good step · Undo the step (only when the run changed files before it
 * stopped) · See error. On a draft file the host tries one fix first; the card then says so (`triedFix`).
 */
export function FailureCard({ run, commands, you }: { run: Run; commands: RunsCommands; you: string | null }) {
  const [shown, setShown] = useState(false);
  const simple = useView((s) => s.depth === "draft");
  const meta = runMeta(run, you, simple);
  const line = errorLine(run.error);
  const whole = (run.error ?? "").trim();
  const again = canResend(commands, run.id);
  return (
    <div className="v-card v-card--fail ed-failure" data-testid="run-failure" data-run={run.id} role="group" aria-label={failureTitle()}>
      <div className="t">
        <span className="v-ic v-ic--danger" aria-hidden="true">
          !
        </span>
        <span className="ed-approval-title">{failureTitle()}</span>
      </div>
      <div className="ed-approval-prompt" title={run.prompt}>
        {run.prompt}
        {meta && <span className="ed-approval-meta"> · {meta}</span>}
      </div>
      {/* A draft file's card is plain sentences, no error text unless asked (E04 FR-8 Simple): See error shows it. */}
      {line && !simple && (
        <div className="e" data-testid="run-failure-error">
          {line}
        </div>
      )}
      {run.hint && <div data-testid="run-failure-hint">{run.hint}</div>}
      {triedFixLine(run) && <div data-testid="run-failure-tried">{triedFixLine(run)}</div>}
      <div data-testid="run-failure-where">{failureWhere(run, simple)}</div>
      {run.needsError && (
        <div className="e ed-run-error" role="alert" data-testid="run-failure-undo-error">
          {run.needsError}
        </div>
      )}
      {shown && (
        <pre className="e ed-failure-whole" data-testid="run-failure-whole">
          {whole}
        </pre>
      )}
      <div className="a">
        {/* SR-3 / SR-6: a screen with no page of its own. Fix it and Retry would only be refused the same way. */}
        {run.noPage && (
          <button
            type="button"
            className="v-act v-act--primary"
            data-testid="run-make-page"
            disabled={!commands.makePage || run.noPage.busy}
            aria-busy={run.noPage.busy || undefined}
            onClick={() => commands.makePage?.(run.id)}
          >
            {run.noPage.busy ? "Making its page…" : "Make it a page"}
          </button>
        )}
        {again && !run.noPage && (
          <button type="button" className="v-act v-act--primary" data-testid="run-fix" disabled={!commands.fix} onClick={() => commands.fix?.(run.id)}>
            Fix it
          </button>
        )}
        {again && !run.noPage && (
          <button type="button" className="v-act" data-testid="run-retry" disabled={!commands.retry} onClick={() => commands.retry?.(run.id)}>
            Retry from last good step
          </button>
        )}
        {(run.held || !!run.left?.length) && (
          <button type="button" className="v-act" data-testid="run-undo-step" disabled={!commands.undo} onClick={() => commands.undo?.(run.id)}>
            Undo the step
          </button>
        )}
        {(simple ? !!whole : whole !== line) && (
          <button type="button" className="v-act v-act--ghost" data-testid="run-see-error" aria-expanded={shown} onClick={() => setShown(!shown)}>
            {shown ? "Hide error" : "See error"}
          </button>
        )}
      </div>
    </div>
  );
}

/** RN-8 the options card: the options beside the original, a Pick on each. The rest stay as rejected drafts. */
function OptionsCard({ run, commands }: { run: Run; commands: RunsCommands }) {
  const o = run.options!;
  const simple = useView((s) => s.depth === "draft");
  const [mix, setMix] = useState<string[]>([]);
  // RN-8 Mix sections: the sections left out, by option (every section of a ticked option is in until unticked).
  const [off, setOff] = useState<Record<string, string[]>>({});
  const [why, setWhy] = useState("");
  // Only options still on the card count (a Mix replaces the set with the combined option added), and only with a
  // section left in.
  const mixedOpts = mixedOptions(o.items, mix, off);
  const mixed = mixedOpts.map((i) => i.id);
  const clashes = mixClashes(mixedOpts, off, simple);
  const toggleSection = (optionId: string, key: string) =>
    setOff((m) => {
      const cur = m[optionId] ?? [];
      return { ...m, [optionId]: cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key] };
    });
  const view = useViewApi();
  const doc = useDocApi();
  // Look: fly to the option (full size); Side by side: fly to it and the original together (Compare).
  const look = (frameId: string, withOriginal: boolean) => {
    const frames = doc.getState().frames;
    // Compare: the original under a slider inside the option's frame (RN-8); Look: just the option.
    const orig0 = withOriginal ? frames.find((x) => x.route === frames.find((y) => y.id === frameId)?.route && !x.id.startsWith("option-")) : undefined;
    if (orig0) openCompare({ frameId, other: { frameId: orig0.id } });
    else closeCompare();
    const f = frames.find((x) => x.id === frameId);
    if (!f) return;
    const box = f;
    const w = window.innerWidth;
    const h = window.innerHeight;
    view.getState().select(f.id);
    createPanelCamera(view, () => ({ w, h })).fly(flyTarget(view.getState().camera, box, w, h, null));
  };
  return (
    <div className="v-card v-card--need ed-approval" data-testid="run-options" data-run={run.id} role="group" aria-label="Options">
      <div className="t">
        {o.picked
          ? `Picked ${o.items.find((i) => i.id === o.picked)?.letter ?? ""}`
          : o.kept
            ? `Kept ${keptCount(run)} as explore drafts`
            : `${o.items.length} options beside the original`}
      </div>
      <div className="ed-approval-prompt" title={run.prompt}>
        {run.prompt}
      </div>
      {o.items.map((i) => (
        <div key={i.id} className="e" data-testid="run-option" data-option={i.id}>
          <b>{i.letter}</b> {i.failed ? `Didn't finish: ${i.failed}` : (i.headline ?? "Ready")}
          {i.findings ? ` · ${i.findings} off-system` : ""}
          {i.metrics && (
            <span className="ed-opt-metrics" data-testid="run-option-metrics">
              {i.metrics.onSystem !== undefined ? ` · ${Math.round(i.metrics.onSystem * 100)}% on-system` : ""}
              {/* RN-13: on-system, contrast and the bundle change show on every option, zero included (E15). */}
              {i.metrics.contrastIssues !== undefined ? ` · contrast ${i.metrics.contrastIssues} ${i.metrics.contrastIssues === 1 ? "issue" : "issues"}` : ""}
              {i.metrics.a11yFindings ? ` · ${i.metrics.a11yFindings} accessibility` : ""}
              {i.metrics.bundleDeltaBytes !== undefined
                ? ` · ${i.metrics.bundleDeltaBytes < 0 ? "-" : "+"}${(Math.abs(i.metrics.bundleDeltaBytes) / 1024).toFixed(1)} KB`
                : ""}
            </span>
          )}
          {!i.failed && (
            <>
              {" "}
              <button type="button" className="v-act" data-testid="run-option-look" onClick={() => look(i.frameId, false)}>
                Look
              </button>
              <button type="button" className="v-act" data-testid="run-option-compare" onClick={() => look(i.frameId, true)}>
                Compare
              </button>
            </>
          )}
          {o.picked && o.picked !== i.id ? " · Rejected" : ""}
          {!o.picked && !i.failed && commands.combine && (
            <label>
              <input
                type="checkbox"
                data-testid="run-option-mix"
                checked={mix.includes(i.id)}
                onChange={() => setMix((m) => (m.includes(i.id) ? m.filter((x) => x !== i.id) : [...m, i.id]))}
              />{" "}
              Mix
            </label>
          )}
          {!o.picked && !i.failed && (
            <button
              type="button"
              className="v-act"
              data-testid="run-pick"
              disabled={!commands.pick || o.busy}
              onClick={() => commands.pick?.(run.id, i.id, why)}
              aria-label={simple ? `Pick this one, option ${i.letter}` : undefined}
            >
              {/* A draft file's options say "Pick this one" (SY-3, E11 RN-8 Simple). */}
              {simple ? "Pick this one" : `Pick ${i.letter}`}
            </button>
          )}
          {/* RN-8 Mix sections: a ticked option lists the parts of its change; untick one to leave it out. */}
          {!o.picked && !i.failed && commands.combine && mix.includes(i.id) && !!i.sections?.length && (
            <ul className="ed-opt-sections" data-testid="run-option-sections" aria-label={`Sections of option ${i.letter}`}>
              {i.sections.map((x, n) => (
                <li key={x.key}>
                  <label title={simple ? undefined : x.label}>
                    <input
                      type="checkbox"
                      data-testid="run-option-section"
                      data-section={x.key}
                      checked={!(off[i.id] ?? []).includes(x.key)}
                      onChange={() => toggleSection(i.id, x.key)}
                    />{" "}
                    {/* Plain words: the file and lines, or "Change 2" on a draft file (SY-3); the code only in the tooltip. */}
                    {sectionName(x, n, simple)}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
      {/* RN-8 Mix: the ticked options' changes as one more option, which is then picked as one step. */}
      {!o.picked && commands.combine && mixed.length >= 2 && (
        <button
          type="button"
          className="v-act"
          data-testid="run-option-mix-go"
          disabled={o.busy}
          onClick={() => {
            const picks = mixPicks(mixedOpts, off);
            if (Object.keys(picks).length) commands.combine?.(run.id, mixed, picks);
            else commands.combine?.(run.id, mixed);
            setMix([]);
            setOff({});
          }}
        >
          Mix {mixedOpts.map((i) => i.letter).join(" + ")}
        </button>
      )}
      {/* Two ticked sections that change the same part: flagged, not blocked; the agent combines them. */}
      {!o.picked && commands.combine && mixed.length >= 2 && clashes.length > 0 && (
        <div className="e ed-opt-clash" data-testid="run-option-mix-clash">
          {clashes.join(" · ")}. The agent will combine them.
        </div>
      )}
      {!o.picked && commands.pick && (
        <label className="e">
          Why (optional)
          <input data-testid="run-vote-reason" value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Why this one" />
        </label>
      )}
      {o.criteria?.length ? <div className="e">Judged on: {o.criteria.join(", ")}</div> : null}
      {o.error && (
        <div className="e ed-run-error" role="alert">
          {o.error}
        </div>
      )}
    </div>
  );
}

/** Plan first: the agent's plan before it edits. Change the steps, answer what it asks, then Run plan. */
/**
 * A plan step as a kit field (.v-card .f) that wraps and grows with its text (#1461): a long step ("file (screen): why")
 * shows from its start instead of its tail. ↵ doesn't add a line: a step is one line of intent.
 */
function PlanStepField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      className="f ed-plan-step-f"
      rows={1}
      aria-label={label}
      data-testid="run-plan-step"
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\n/g, " "))}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.preventDefault();
      }}
    />
  );
}

function PlanCard({ run, commands }: { run: Run; commands: RunsCommands }) {
  const plan = run.plan!;
  const [steps, setSteps] = useState<string[]>(() => [...plan.steps]);
  const [answers, setAnswers] = useState<string[]>(() => plan.questions.map(() => ""));
  const kept = steps.map((x) => x.trim()).filter(Boolean);
  const answered = plan.questions.map((question, i) => ({ question, answer: (answers[i] ?? "").trim() })).filter((a) => a.answer);
  const touches = [...plan.files, ...plan.components, ...plan.tokens];
  return (
    <div className="v-card v-card--need ed-approval" data-testid="run-plan" data-run={run.id} role="group" aria-label="Plan">
      <div className="t">Plan, nothing has been edited yet</div>
      <div className="ed-approval-prompt" title={run.prompt}>
        {run.prompt}
      </div>
      {/* #1461: each step is a kit field (.f) that wraps, so a long step reads from its start; × sits on its first line. */}
      {steps.map((x, i) => (
        <div key={i} className="ed-plan-step">
          <PlanStepField label={`Plan step ${i + 1}`} value={x} onChange={(v) => setSteps((all) => all.map((old, k) => (k === i ? v : old)))} />
          <button
            type="button"
            className="v-act v-act--ghost ed-plan-step-x"
            aria-label={`Remove step ${i + 1}`}
            disabled={steps.length <= 1}
            onClick={() => setSteps((all) => all.filter((_, k) => k !== i))}
          >
            ×
          </button>
        </div>
      ))}
      <div className="a">
        <button type="button" className="v-act" onClick={() => setSteps((all) => [...all, ""])}>
          + Add a step
        </button>
      </div>
      {touches.length > 0 && <div className="e">Touches {touches.join(", ")}</div>}
      {/* P0-8: the screens the plan's files render on, before anything is edited. */}
      <RunBlast files={plan.files} route={run.route} />
      {plan.questions.map((q, i) => (
        <label key={i} className="ed-plan-q">
          {q}
          <input
            className="f"
            aria-label={`Answer: ${q}`}
            placeholder="Your answer (optional)"
            value={answers[i] ?? ""}
            onChange={(e) => setAnswers((all) => all.map((v, k) => (k === i ? e.target.value : v)))}
          />
        </label>
      ))}
      <div className="a">
        <button
          type="button"
          className="v-act v-act--primary"
          data-testid="run-plan-run"
          data-autofocus
          disabled={!kept.length || !commands.runPlan}
          onClick={() =>
            commands.runPlan?.(run.id, {
              steps: kept,
              ...(answered.length ? { answers: answered } : {}),
            })
          }
        >
          Run plan
        </button>
        <button type="button" className="v-act" data-testid="run-plan-cancel" disabled={!commands.cancel} onClick={() => commands.cancel?.(run.id)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * RN-6 the question card: who asks ("Claude Code asks", E11), what the agent asked, quick answers as buttons and a
 * field. The run waits. In the tray under Needs you, and pinned next to what the run holds (Pins.tsx).
 */
export function QuestionCard({ run, commands }: { run: Run; commands: RunsCommands }) {
  const q = run.question!;
  const [text, setText] = useState("");
  const send = (a: string) => a.trim() && commands.answer?.(run.id, q.id, a.trim());
  const asks = `${run.agent ?? "The agent"} asks`;
  return (
    <div className="v-card v-card--need ed-approval" data-testid="run-question" data-run={run.id} role="group" aria-label={asks}>
      <div className="t">
        <span className="v-ic v-ic--need" aria-hidden="true">
          ?
        </span>
        {asks}
      </div>
      {/* The question reads first, in body text; the prompt it came from is the muted line under it. */}
      <div className="ed-approval-prompt" data-testid="run-question-text">
        {q.text}
      </div>
      <div className="e" title={run.prompt}>
        {run.prompt}
      </div>
      <div className="a">
        {q.quickAnswers?.map((a) => (
          <button key={a} type="button" className="v-act" data-testid="run-quick-answer" disabled={!commands.answer} onClick={() => send(a)}>
            {a}
          </button>
        ))}
      </div>
      <div className="e">
        <input
          aria-label="Your answer"
          data-testid="run-answer"
          value={text}
          placeholder="Type an answer"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") send(text);
          }}
        />
        <button
          type="button"
          className="v-act v-act--primary"
          data-testid="run-answer-send"
          disabled={!commands.answer || !text.trim()}
          onClick={() => send(text)}
        >
          Answer
        </button>
      </div>
      {run.needsError && (
        <div className="e ed-run-error" role="alert" data-testid="run-question-error">
          {run.needsError}
        </div>
      )}
    </div>
  );
}

/** RN-7 the clash card: both versions side by side, never a silent overwrite. No git words. */
function ClashCard({ run, commands }: { run: Run; commands: RunsCommands }) {
  const m = run.merge!;
  const l = clashLabels(m);
  // One pick per clash: the buttons go quiet until the server answers (a refusal comes back as needsError).
  const [picked, setPicked] = useState(false);
  useEffect(() => setPicked(false), [m, run.needsError]);
  const off = !commands.resolve || picked;
  const pick = (c: "keep-ours" | "keep-theirs" | "combine" | "send-back") => {
    setPicked(true);
    commands.resolve?.(run.id, c);
  };
  return (
    <div className="v-card v-card--need ed-approval" data-testid="run-clash" data-run={run.id} role="group" aria-label="Clash">
      <div className="t">Two changes clashed. Pick one.</div>
      <div className="ed-approval-prompt">{m.element}</div>
      <div className="e" data-testid="run-clash-ours">
        <b>{l.ours}</b>
        <pre>{m.ours.source}</pre>
      </div>
      <div className="e" data-testid="run-clash-theirs">
        <b>{l.theirs}</b>
        <pre>{m.theirs.source}</pre>
      </div>
      {run.needsError && (
        <div className="e" role="alert" data-testid="run-clash-error">
          {run.needsError}
        </div>
      )}
      <div className="a">
        <button type="button" className="v-act v-act--primary" data-testid="run-keep-ours" disabled={off} onClick={() => pick("keep-ours")}>
          {l.keepOurs}
        </button>
        <button type="button" className="v-act" data-testid="run-keep-theirs" disabled={off} onClick={() => pick("keep-theirs")}>
          {l.keepTheirs}
        </button>
        <button
          type="button"
          className="v-act"
          data-testid="run-combine-clash"
          title="An agent makes one version with both changes"
          disabled={off}
          onClick={() => pick("combine")}
        >
          Combine
        </button>
        <button
          type="button"
          className="v-act"
          data-testid="run-send-back-clash"
          title="The run tries again on the element as it is now"
          disabled={off}
          onClick={() => pick("send-back")}
        >
          Send back
        </button>
      </div>
    </div>
  );
}

/** A run's detail: the line's card when it has nothing to ask (`detail`, its check pass open), and Landed today's rows. */
function PlainRunCard({ run, host, you, detail = false }: { run: Run; host: RunsHost; you: string | null; detail?: boolean }) {
  const { store, commands } = host;
  const [errorShown, setErrorShown] = useState(false);
  const [feed, setFeed] = useState(false);
  // RN-3: Edit (a queued run's prompt) or Follow up (a new run on what this one changed) opens a line on the card.
  const [line, setLine] = useState<"edit" | "follow" | null>(null);
  const card = useRef<HTMLDivElement>(null);
  // The line closes and focus goes back to the button that opened it.
  const closeLine = (from: "edit" | "follow") => {
    setLine(null);
    requestAnimationFrame(() => card.current?.querySelector<HTMLElement>(`[data-testid="${from === "edit" ? "run-edit" : "run-follow-up"}"]`)?.focus());
  };
  const shipCode = useView((s) => s.shipCode);
  // A draft file's card: no file, step, cost or place in the queue, and no drag (SY-3, E11 RN-3 Simple).
  const simple = useView((s) => s.depth === "draft");
  const queued = run.state === "queued";
  const position = useStore(store, (s) => s.runs.filter((r) => r.state === "queued").findIndex((r) => r.id === run.id) + 1);
  const cost = simple ? null : runCost(run);
  const meta = runMeta(run, you, simple);
  // RN-3 Waiting: another run's lease holds what it needs (queued with waitingOn, or waiting on no person).
  const held = isHeldWait(run);
  const dim = queued || run.state === "stopped" || held;

  const drag =
    queued && !simple
      ? {
          draggable: true,
          onDragStart: (e: DragEvent) => {
            e.dataTransfer.setData(DRAG_TYPE, run.id);
            e.dataTransfer.effectAllowed = "move";
          },
          onDragOver: (e: DragEvent) => {
            if (e.dataTransfer.types.includes(DRAG_TYPE)) e.preventDefault();
          },
          onDrop: (e: DragEvent) => {
            const id = e.dataTransfer.getData(DRAG_TYPE);
            if (!id) return;
            e.preventDefault();
            store.getState().reorder(id, run.id);
          },
        }
      : {};

  return (
    <div className={`v-run${run.needs ? " v-run--need" : ""}${dim ? " v-run--dim" : ""}`} ref={card} data-testid="run-detail" {...drag}>
      <div className="h">
        <Mark run={run} />
        {/* RN-3: click opens the run inspector on the run (C05). */}
        <b title={run.prompt}>
          <button type="button" className="ed-run-open" data-testid="run-open" aria-label={`Open the run: ${run.prompt}`} onClick={() => openRun(host, run.id)}>
            {run.prompt}
          </button>
        </b>
        {queued && !simple && <span className="tag">#{position}</span>}
        {held && <span className="tag">Waiting</span>}
        {/* CM-9: landed flagged (Auto), or allowed; a held step shows the flag on its approval card. */}
        {run.behaviour && (
          <span className="tag" data-testid="run-behaviour-flag">
            Behaviour change
          </span>
        )}
        {!queued && !held && cost && <span className="v-cost">{cost}</span>}
        {run.check && <Score run={run} simple={simple} />}
      </div>
      <div className="s">
        <span className="ed-run-word">{run.needs ? "Needs you" : STATE_WORD[run.state]}</span>
        {meta && ` · ${meta}`}
      </div>
      {run.state === "stopped" && <div className="s">Its steps are kept.</div>}
      {held && (
        <div className="s" data-testid="run-waiting">
          {waitingLine(run, simple)}
        </div>
      )}
      {run.state === "landed" && run.needsError && (
        <div className="s ed-run-error" role="alert">
          {run.needsError}
        </div>
      )}
      {errorShown && run.error && <div className="s ed-run-error">{run.error}</div>}
      {run.planned && <OpenPlan run={run} simple={simple} />}
      {run.context?.length ? (
        <div className="s e" data-testid="run-context" title={run.context.join(", ")}>
          Used context: {run.context.slice(0, 3).join(", ")}
          {run.context.length > 3 ? ` +${run.context.length - 3}` : ""}
        </div>
      ) : null}
      {run.check && !simple && <CheckPass run={run} open={detail} />}
      {!simple && (run.log?.length || run.changed?.length) ? (
        <div className="s">
          <button type="button" className="v-act" data-testid="run-activity-toggle" aria-expanded={feed} onClick={() => setFeed(!feed)}>
            {feed ? "Hide the steps" : "Show the steps"}
          </button>
          {feed && (
            <div data-testid="run-activity">
              <ol className="ed-approval-files" aria-label="What the agent did">
                {(run.log ?? []).map((l, i) => (
                  <li key={i} className="e">
                    {l}
                  </li>
                ))}
              </ol>
              {run.changed?.length ? <div className="e">Changed {run.changed.join(", ")}</div> : null}
              {run.leash ? <div className="e">{run.leash}</div> : null}
              {shipCode && (
                <pre className="e" data-testid="run-terminal" aria-label="Terminal">
                  {(run.log ?? []).join("\n")}
                </pre>
              )}
            </div>
          )}
        </div>
      ) : null}
      {line === "edit" && queued && (
        <PromptLine
          label="Edit the prompt"
          initial={run.prompt}
          action="Save"
          testid="run-edit-line"
          onDone={(text) => {
            if (text !== null) store.getState().rename(run.id, text);
            closeLine("edit");
          }}
        />
      )}
      {line === "follow" && run.state === "landed" && commands.followUp && (
        <PromptLine
          label="Follow up"
          initial=""
          placeholder="tighter"
          action="Send"
          testid="run-follow-line"
          onDone={(text) => {
            if (text !== null) commands.followUp!(run.id, text);
            closeLine("follow");
          }}
        />
      )}
      <Actions
        run={run}
        commands={commands}
        onError={() => setErrorShown(!errorShown)}
        errorShown={errorShown}
        simple={simple}
        line={line}
        onLine={(l) => setLine(line === l ? null : l)}
      />
    </div>
  );
}

/**
 * RN-3's one-line prompt on a card: Edit a queued run's prompt, or Follow up a landed one ("tighter"). ↵ sends, Esc
 * leaves it as it was; an empty line sends nothing.
 */
/**
 * An open run's plan (#1134), the card's first step: the agent picked what to change, so the card says which screens
 * and files, one line each. A screen's name takes the camera to it (MO-RN-16's glide); its frame wears the run's aura.
 * A draft file's card (Simple) names the screens only, no files.
 */
function OpenPlan({ run, simple }: { run: Run; simple: boolean }) {
  const doc = useDocApi();
  const view = useViewApi();
  const frames = useStore(doc, (s) => s.frames);
  const plan = run.planned!;
  const every = plan.screens.includes("*");
  const go = (frameId: string) => {
    const f = doc.getState().frames.find((x) => x.id === frameId);
    if (!f) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    createPanelCamera(view, () => ({ w, h })).fly(flyTarget(view.getState().camera, f, w, h, null));
  };
  // Every screen: the aura says which; one button each would crowd the card.
  const screens = every ? [] : plannedFrames(run, frames);
  return (
    <div className="s ed-run-plan" data-testid="run-open-plan">
      <span className="ed-run-word">{every ? "Plan: every screen" : "Plan"}</span>
      {screens.length > 0 && (
        <span className="ed-run-plan-screens">
          {screens.map((f) => (
            <button key={f.id} type="button" className="v-act" data-testid="run-plan-screen" aria-label={`Go to ${f.name}`} onClick={() => go(f.id)}>
              {f.name}
            </button>
          ))}
        </span>
      )}
      {!simple && (
        <ol className="ed-approval-files" aria-label="What the agent will change">
          {plan.items.map((it, i) => (
            <li key={i} className="e" data-testid="run-plan-item" title={it.file}>
              {it.file.split("/").pop()}
              {it.why ? ` · ${it.why}` : ""}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function PromptLine({
  label,
  initial,
  placeholder,
  action,
  testid,
  onDone,
}: {
  label: string;
  initial: string;
  placeholder?: string;
  action: string;
  testid: string;
  onDone: (text: string | null) => void;
}) {
  const [text, setText] = useState(initial);
  const send = () => onDone(text.trim() ? text.trim() : null);
  return (
    <form
      className="e ed-run-line"
      data-testid={testid}
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <input
        aria-label={label}
        value={text}
        placeholder={placeholder}
        autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          onDone(null);
        }}
      />
      <button type="submit" className="v-act v-act--primary" disabled={!text.trim()}>
        {action}
      </button>
    </form>
  );
}

/**
 * RN-12: the run's on-system score, in the miss colours under 100% or when it landed still failing. "Needs a look"
 * with no number only when the step changed no values to score (draft files' wording is a later part, SY-3).
 */
function Score({ run, simple }: { run: Run; simple: boolean }) {
  const check = run.check!;
  // A draft file's run says "Checked" or "Needs a look", no score (SY-3, E15).
  if (simple)
    return (
      <span className={`v-score${check.marked ? " v-score--miss" : ""}`} data-testid="run-score">
        {checkWord(check)}
      </span>
    );
  const score = scoreText(check.result.score);
  const miss = check.marked || scoreMiss(check.result.score);
  if (!score)
    return check.marked ? (
      <span className="v-score v-score--miss" data-testid="run-score">
        {checkWord(check)}
      </span>
    ) : null;
  return (
    <span className={`v-score${miss ? " v-score--miss" : ""}`} data-testid="run-score" title={checkWord(check)}>
      On-system <span className="n">{score.slice("On-system ".length)}</span>
    </span>
  );
}

/** RN-11: Edited → Check → Retry 1 → Check, folded under the card's line until asked for. */
function CheckPass({ run, open: initial = false }: { run: Run; open?: boolean }) {
  // Open from the start in a line's card (V3-09 F: opening a running line shows its check pass).
  const [open, setOpen] = useState(initial);
  const check = run.check!;
  const rows = checkRows(check, run.file);
  return (
    <>
      <button type="button" className="v-act v-act--ghost ed-run-checks" aria-expanded={open} data-testid="run-checks-toggle" onClick={() => setOpen(!open)}>
        Check pass{check.retried ? " · 1 retry" : ""} {open ? "▾" : "▸"}
      </button>
      {open && <CheckRows rows={rows} />}
    </>
  );
}

/** RN-11's rows (Edited → Check → Retry 1 → Check), on the card and in the run inspector. */
export function CheckRows({ rows }: { rows: CheckRow[] }) {
  return (
    <ol className="v-steps ed-run-steps" data-testid="run-checks" aria-label="Check pass">
      {rows.map((r) => (
        <li key={r.n} className={r.retry ? "retry" : undefined}>
          <span className="r">{r.n}</span>
          <span>
            <b>{r.verb}</b> {r.text}
          </span>
          {r.result ? <span className={r.result.ok ? "ok" : "no"}>{r.result.text}</span> : <span />}
        </li>
      ))}
    </ol>
  );
}

function Actions({
  run,
  commands,
  onError,
  errorShown,
  simple,
  line,
  onLine,
}: {
  run: Run;
  commands: RunsCommands;
  onError: () => void;
  errorShown: boolean;
  simple: boolean;
  line: "edit" | "follow" | null;
  onLine: (line: "edit" | "follow") => void;
}) {
  const view = useViewApi();
  const act = (label: string, fn: (() => void) | undefined, primary = false, testid?: string, expanded?: boolean) => (
    <button type="button" className={`v-act${primary ? " v-act--primary" : ""}`} disabled={!fn} onClick={fn} data-testid={testid} aria-expanded={expanded}>
      {label}
    </button>
  );
  // RN-3: a run held by another run's lease can work in its own lane, when the host can open one.
  const lane = commands.runInLane && isHeldWait(run) ? act("Run in a lane", () => commands.runInLane!(run.id), false, "run-in-lane") : null;
  switch (run.state) {
    case "queued":
      return (
        <div className="a">
          {!simple && (
            <span className="ed-run-grip" aria-hidden="true">
              ⋮⋮
            </span>
          )}
          {/* A draft file's tray has no queue controls (SY-3). */}
          {!simple && act("Edit", () => onLine("edit"), false, "run-edit", line === "edit")}
          {lane}
          {act("Cancel", commands.cancel && (() => commands.cancel!(run.id)), false, "run-cancel")}
        </div>
      );
    // RN-3 Landing has no action: the step is written, and a stop can no longer take it back.
    case "running":
    case "waiting":
      return (
        <div className="a">
          {lane}
          {act("Stop", commands.stop && (() => commands.stop!([run.id])), false, "run-stop")}
        </div>
      );
    case "landed":
      // C11: See changes opens History and changes on the turn this run landed as.
      return (
        <div className="a">
          {run.stepN !== undefined && act("See changes", () => view.getState().openHistory(run.stepN), true, "run-see-changes")}
          {act("Undo", commands.undo && (() => commands.undo!(run.id)), false, "run-undo")}
          {commands.followUp && canResend(commands, run.id) && act("Follow up", () => onLine("follow"), false, "run-follow-up", line === "follow")}
        </div>
      );
    case "failed":
      return (
        <div className="a">
          {act("Retry from last step", commands.retry && (() => commands.retry!(run.id)), true, "run-retry")}
          {run.error && act(errorShown ? "Hide error" : "See error", onError, false, "run-see-error")}
        </div>
      );
    case "stopped":
      if (!canResend(commands, run.id)) return null;
      return <div className="a">{act("Resume", commands.resume && (() => commands.resume!(run.id)), true, "run-resume")}</div>;
    default:
      return null;
  }
}
