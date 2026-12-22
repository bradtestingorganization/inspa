/**
 * The History panel (#205): every step of the design session, newest first. Click a step
 * to jump there (the files on disk follow), Drop to remove one step and keep the rest.
 * Steps after the current one are undone: still listed, so Redo or a click brings them back.
 * **Diff** (#241) opens the diff viewer (#213) on what one step changed.
 * Pages (#264): each step shows the app route it was made on; when that isn't the page on
 * the canvas, **Open page** goes there (and after a jump, the current step offers it first).
 * Fork session (#493): **Fork from here** on any step starts a new session sharing the steps up
 * to it (this one is kept), and the switcher at the top flips the canvas between sessions.
 * Design check (#1495): each change says what it introduced, **On system** (a check mark in the row) or
 * **Added N off-system** (a chip with the count; the words are its name, its tooltip and the opened row),
 * from the findings the guardrail stored when its edit ran (after the inline exceptions and the team
 * rules). That is a fact about the change, so it never goes stale and nothing is checked or read again.
 * The count opens the row, which lists those findings as they were; **Show on page** hands over to the
 * screen's check (#1376), which knows what is on the page now and is the only thing that fixes.
 */
import { Fragment, isValidElement, useContext, useState, type ReactNode } from "react";
import { groupChanges, type ChangeGroup } from "./changeScope.js";
import { ChangeGroupHead, ChangeUndoToast, ScreenTitlesContext, undoableSteps, UndoChangeButton, useChangeUndo } from "./ChangeUndo.js";
import { parseFindings, type Finding } from "./api.js";
import { designHeadline } from "./design.js";
import { findingText, isClientBoundary } from "./diff.js";
import { Icon } from "./Icon.js";
import { useDepthFlags } from "./modes/index.js";
import type { IconName } from "./icons.js";
import { Menu } from "./shell/Menu.js";
import { timingTotalMs } from "@inspa/core/timing";
import { ChangeTiming, ChangeTotal, SessionTiming, StepTiming } from "./ChangeTiming.js";
import type { SessionAction, SessionActionResult, SessionInfo, SessionStep, SessionSummary } from "./api.js";
import { headlineOf, ViewMore } from "./ViewMore.js";
import { plainName, requestHoldOf } from "./protocol.js";
import { StarForm, StarMark } from "./StarChange.js"; // #1378: starred changes

/** `48s`, `2m 05s`; under a second rounds up to `1s` (0 = `0s`). */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** "B · sonnet · 48s" (any part missing is left out); null when there is neither model nor time. */
export function runLabel(letter: string | undefined, model: string | undefined, elapsedMs: number | undefined): string | null {
  if (!model && elapsedMs === undefined) return null;
  return [letter, model, elapsedMs === undefined ? undefined : formatElapsed(elapsedMs)].filter(Boolean).join(" · ");
}

/** Forced request states (#307): `Loading state` / `Request error state` when the step's route carried one. */
export function forcedStateOf(route: string | undefined): string | null {
  const h = route ? requestHoldOf(route) : null;
  return h ? (h.mode === "loading" ? "Loading state" : "Request error state") : null;
}

export interface HistoryNote {
  kind: "info" | "conflict" | "error";
  text: string;
  /** For a conflict: the files that block the move. */
  files?: string[];
}

export interface HistoryPanelProps {
  session: SessionInfo | null;
  /** A move is running (or an edit is): buttons are disabled. */
  busy: boolean;
  note: HistoryNote | null;
  onGoto: (n: number) => void;
  onDrop: (n: number) => void;
  /** Show what step n changed in the diff viewer; adds a **Diff** button per step. */
  onViewDiff?: (n: number) => void;
  /** The page on the canvas (#264), to tell which steps were made elsewhere. */
  currentRoute?: string | null;
  /** Open a step's route on the canvas; adds **Open page** to steps made on another page. */
  onOpenRoute?: (route: string) => void;
  /** The repo's sessions (#493); with `onSwitch`, a switcher shows at the top when there are several. */
  sessions?: SessionSummary[];
  /** Switch the canvas to another session (#493): the files follow. */
  onSwitch?: (id: string) => void;
  /** Fork the session at step n (#493); adds **Fork from here** per step. */
  onFork?: (n: number) => void;
  /**
   * Changes (#1345): what a step's prompt adds to its row (progress, result, the design check, Edit and rerun).
   * When it returns something, it replaces the row's own View more.
   */
  detailOf?: (n: number) => ReactNode;
  /** The last edit's result (files, the design check, compare): drawn in the current step's row. */
  currentExtra?: ReactNode;
  /** Starred changes (#1378): star step n with a one-line reason, or remove its star (`null`); adds **Star** per step. */
  onStar?: (n: number, reason: string | null) => void;
  /** Before and after (#1369): a step's thumbnails (`ChangeShots`), drawn first in its row. */
  shotsOf?: (n: number) => ReactNode;
  /**
   * Design check (#1495): the findings the guardrail stored for step n's edit; undefined = not checked.
   * Without it, they are read from the step's prompt in `detailOf` (the thread entry keeps them).
   */
  findingsOf?: (n: number) => Finding[] | undefined;
  /**
   * Changes, undo: run a session action and apply its result (the host owns the session). Adds **Undo this change**
   * to every change in the files (an earlier one too: the later ones stay), undo per group, and the toast with Redo.
   */
  onAct?: (action: SessionAction, body: { n?: number; steps?: number[] }) => Promise<SessionActionResult>;
  /** Screen titles by route, for the group labels ("Pricing · /pricing"); defaults to the canvas's (ScreenTitlesContext). */
  titles?: ReadonlyMap<string, string>;
}

/**
 * The findings stored with a step's edit (#1495): the row's detail is the step's prompt
 * (`ThreadEntryItem`), whose entry keeps what the guardrail found when the edit ran. Those went
 * through the rules then (`applyRules`: inline exceptions and the team rules), so a value the team
 * allows was never stored.
 */
export function storedFindings(detail: ReactNode): Finding[] | undefined {
  if (!isValidElement(detail)) return undefined;
  const e = (detail.props as { e?: { findings?: unknown } } | null)?.e;
  return e ? parseFindings(e.findings) : undefined;
}

export interface ChangeCheck {
  /** The off-system values the change introduced. */
  off: Finding[];
  /** Client-boundary findings (#1174): listed, but they are not off-system values. */
  other: Finding[];
}

/** What a change introduced (#1495), from its stored findings. Nothing here looks at the files as they are now. */
export function changeCheck(findings: readonly Finding[]): ChangeCheck {
  return { off: findings.filter((f) => !isClientBoundary(f)), other: findings.filter(isClientBoundary) };
}

/** The badge: `On system`, or `Added 2 off-system`. It names what the change did, not what the file holds now. */
export function changeBadge(off: number): string {
  return off ? `Added ${off} off-system` : "On system";
}

/** The icon of a change, by how it was made. */
const KIND_ICON: Record<string, IconName> = {
  variant: "breakpoints",
  inspector: "design",
  text: "text",
  move: "design",
  manual: "file",
  tokens: "component",
  insert: "plus",
  swap: "component",
  revert: "undo",
};

/** A switcher row (#493): `Name · 3 steps · 14:05`. */
export function sessionLabel(s: Pick<SessionSummary, "name" | "steps" | "updatedAt">): string {
  const when = time(s.updatedAt);
  return [s.name, `${s.steps} ${s.steps === 1 ? "step" : "steps"}`, ...(when ? [when] : [])].join(" · ");
}

/**
 * `Component · file:line` for a step's element, or null. Without `filePaths` (Simple, #31) only the component's
 * plain name (`Invoice table`), and null for an element known only by where it is.
 */
export function elementChip(step: Pick<SessionStep, "src" | "component">, filePaths = true): string | null {
  if (!step.src) return null;
  if (!filePaths) return step.component ? plainName(step.component) : null;
  const m = /^(.*?):(\d+)(?::\d+)?$/.exec(step.src);
  const where = m ? `${m[1]}:${m[2]}` : step.src;
  return step.component ? `${step.component} · ${where}` : where;
}

/**
 * The element chip with multi-select (#277): `<chip> +N more` for a step whose edit ran on
 * several elements, and a title naming every call site. Null when the step has no element.
 */
export function stepElements(step: Pick<SessionStep, "src" | "component" | "also" | "count">, filePaths = true): { text: string; title: string } | null {
  const chip = elementChip(step, filePaths);
  if (!chip) return null;
  const others = (step.also ?? []).flatMap((a) => {
    const c = elementChip(a, filePaths);
    return c ? [c] : [];
  });
  // Select matching (#445): `12 × StatusPill · src/components/StatusPill.tsx:16`.
  const count = step.count && step.count > others.length + 1 ? step.count : 0;
  if (count) {
    const text = `${count} × ${chip}${others.length ? ` +${others.length} more` : ""}`;
    return { text, title: `${count} elements:\n${[chip, ...others].join("\n")}` };
  }
  if (!others.length) return { text: chip, title: chip };
  return {
    text: `${chip} +${others.length} more`,
    title: `${others.length + 1} elements:\n${[chip, ...others].join("\n")}`,
  };
}

const KIND_LABEL: Record<string, string> = {
  prompt: "Prompt",
  variant: "Option",
  inspector: "Style",
  text: "Text",
  move: "Move",
  manual: "Outside edit",
  tokens: "Design system",
  insert: "Insert",
  swap: "Swap",
  revert: "Reset",
};

/** A source or style file, with its `:line[:col]`: what Simple never shows (#31, #187). */
const FILE_PATH = String.raw`(?:[\w@.-]+\/)*[\w@-][\w@.-]*\.(?:tsx|ts|jsx|js|mjs|cjs|css|scss|sass|less|html|vue|svelte|astro|mdx)(?::\d+){0,2}\b`;
const PATHS_IN_PARENS = new RegExp(String.raw`\s*\(\s*${FILE_PATH}(?:\s*,\s*${FILE_PATH})*\s*\)`, "g");
const PATH_WITH_PREPOSITION = new RegExp(String.raw`(?:\s+(?:at|in|from))?\s*${FILE_PATH}`, "g");

/** The text with its file paths taken out, and the `at` / `in` / `(…)` that named them. */
export function withoutFilePaths(text: string): string {
  return text
    .replace(PATHS_IN_PARENS, "")
    .replace(PATH_WITH_PREPOSITION, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
}

/**
 * The step's headline: the prompt, else its summary, else what kind of step it is.
 * A design edit's prompt is the agent's whole instruction, so it reads as one short line instead (#187),
 * and in Simple (`filePaths: false`) no headline names a file.
 */
export function stepTitle(step: SessionStep, opts: { filePaths?: boolean } = {}): string {
  if (step.n === 0) return "Session start";
  const kind = KIND_LABEL[step.kind] ?? "Step";
  const design = step.prompt ? designHeadline(step.prompt) : null;
  let title: string;
  if (design) title = design.lead ? headlineOf(design.lead) : design.text;
  else if (step.prompt) title = step.prompt;
  else if (step.summary) title = headlineOf(step.summary);
  else title = kind;
  if (opts.filePaths !== false) return title;
  return withoutFilePaths(title) || kind;
}

function time(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** The time on a change's run badge (Ink v8: "Agent · 0.7s", "Direct · 9ms"). */
function tierTime(step: SessionStep): string | null {
  const ms = step.timing ? timingTotalMs(step.timing) : step.elapsedMs;
  if (ms === undefined) return null;
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export function HistoryPanel({
  session,
  busy,
  note,
  onGoto,
  onDrop,
  onViewDiff: viewDiff,
  currentRoute,
  onOpenRoute,
  sessions,
  onSwitch,
  onFork,
  detailOf,
  currentExtra,
  onStar,
  shotsOf,
  findingsOf,
  onAct,
  titles: titlesProp,
}: HistoryPanelProps) {
  // Simple hides diffs (#53): no Diff / View diff on a step; and file paths (#31): no file:line, no changed-file list.
  const { diff, filePaths } = useDepthFlags();
  const onViewDiff = diff ? viewDiff : undefined;
  // Older changes are one line each; a row opens to show its details. The current one is always open.
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  // #1378: the change whose one-line star reason is being typed.
  /** Ink v8: a change's card shows what the prototype's does; the rest (timing, shots, log, files) is behind Details. */
  const [details, setDetails] = useState<Set<number>>(() => new Set());
  const toggleDetails = (n: number) =>
    setDetails((prev) => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });
  const [starring, setStarring] = useState<number | null>(null);
  const steps = session ? [...session.steps].sort((a, b) => b.n - a.n) : [];
  // Changes by where they apply (the design system, each screen), newest first in each; or all of them by time.
  const [byPage, setByPage] = useState(true);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const canvasTitles = useContext(ScreenTitlesContext);
  const titles = titlesProp ?? canvasTitles;
  const undo = useChangeUndo({ cur: session ? session.cur : null, act: onAct, busy });
  const start = steps.filter((s) => s.n === 0);
  type Listed = { key: string; group: ChangeGroup<SessionStep> | null; steps: SessionStep[] };
  const groups: Listed[] = byPage
    ? [
        ...groupChanges(steps, titles ? { titles } : {}).map((g) => ({ key: g.key, group: g, steps: g.steps })),
        ...(start.length ? [{ key: "start", group: null, steps: start }] : []),
      ]
    : [{ key: "all", group: null, steps }];
  const cur = session?.cur ?? 0;
  /** Undo one change: through the list's undo when the host gave one, else (the current one only) a History move. */
  const undoChange = (n: number) => (onAct ? undo.undoChange(n) : onGoto(n - 1));
  const currentId = session?.id ?? sessions?.find((x) => x.current)?.id ?? "";
  return (
    <div className="ip-history" data-testid="history-panel">
      {onSwitch && sessions && sessions.length > 1 && (
        <label className="ip-history-switcher" data-testid="history-switcher">
          <span>Session</span>
          <select
            value={currentId}
            disabled={busy}
            aria-label="Switch session"
            title="Switch the canvas to another session: the files follow. Hand off hands off only the session shown."
            onChange={(e) => {
              if (e.target.value && e.target.value !== currentId) onSwitch(e.target.value);
            }}
          >
            {sessions.map((x) => (
              <option key={x.id} value={x.id}>
                {sessionLabel(x)}
              </option>
            ))}
          </select>
        </label>
      )}
      {note && (
        <div className={`ip-history-note ip-history-note--${note.kind}`} role={note.kind === "info" ? "status" : "alert"} data-testid="history-note">
          <p>{note.text}</p>
          {note.files && note.files.length > 0 && (
            <ul className="ip-history-files">
              {note.files.map((f) => (
                <li key={f}>
                  <code>{f}</code>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {session && <SessionTiming steps={session.steps} cur={session.cur} />}
      {!session || session.steps.length <= 1 ? (
        <>
          {currentExtra}
          <div className="ip-placeholder">
            <strong>No changes yet</strong>
            <span className="ip-px ip-px-history" aria-hidden="true" />
            <p>Every edit you make becomes a step here. Click a step to jump back to it; ⌘/Ctrl+Z undoes, ⌘/Ctrl+Shift+Z redoes.</p>
          </div>
        </>
      ) : (
        <>
          {steps.length > 1 && (
            <div className="ip-seg ip-seg--sm ip-history-order" role="group" aria-label="Group changes">
              <button
                type="button"
                aria-pressed={byPage}
                onClick={() => setByPage(true)}
                title="Changes grouped by where they apply: the design system, then each screen"
              >
                By screen
              </button>
              <button type="button" aria-pressed={!byPage} onClick={() => setByPage(false)} title="Every change in the order it was made">
                By time
              </button>
            </div>
          )}
          <ol className="ip-history-list" aria-label="Session steps">
            {groups.map((g) => (
              <Fragment key={g.key}>
                {g.group && (
                  <li
                    className="ip-history-group"
                    data-testid="history-group"
                    data-scope={g.group.scope.kind}
                    aria-label={`${g.group.label}: ${g.steps.length} change${g.steps.length === 1 ? "" : "s"}`}
                  >
                    <ChangeGroupHead
                      group={g.group}
                      open={!closed.has(g.key)}
                      onToggle={() =>
                        setClosed((prev) => {
                          const next = new Set(prev);
                          if (next.has(g.key)) next.delete(g.key);
                          else next.add(g.key);
                          return next;
                        })
                      }
                      undoable={undoableSteps(g.group, cur).length}
                      {...(onAct ? { onUndoAll: () => undo.undoGroup(g.group!) } : {})}
                      {...(g.group.scope.kind === "screen" && onOpenRoute && g.group.scope.route !== currentRoute
                        ? { onOpenScreen: () => onOpenRoute((g.group!.scope as { route: string }).route) }
                        : {})}
                      disabled={busy || !undo.can}
                    />
                  </li>
                )}
                {(g.group && closed.has(g.key) ? [] : g.steps).map((step) => {
                  const current = step.n === session.cur;
                  const undone = step.n > session.cur;
                  const chip = stepElements(step, filePaths);
                  const elsewhere = !!step.route && !!currentRoute && step.route !== currentRoute;
                  const forced = forcedStateOf(step.route);
                  const detail = detailOf?.(step.n);
                  const open = current || opened.has(step.n) || starring === step.n;
                  // #1495: what this change introduced, as stored when its edit ran.
                  const stored = step.n > 0 ? (findingsOf ? findingsOf(step.n) : storedFindings(detail)) : undefined;
                  const check = stored ? changeCheck(stored) : null;
                  const off = check?.off.length ?? 0;
                  const values = off === 1 ? "value" : "values";
                  // A prompt carries the mark (the agent made it); other changes carry the icon of how they were made.
                  const also = g.group?.also.get(step.n);
                  const canUndoThis = step.n > 0 && !undone && (onAct ? undo.can : current);
                  const glyph =
                    step.n > 0 && step.kind === "prompt" ? <Icon name="check" /> : <Icon name={step.n === 0 ? "screen" : (KIND_ICON[step.kind] ?? "design")} />;
                  return (
                    <li
                      key={step.n}
                      className="ip-history-step"
                      data-current={current || undefined}
                      data-undone={undone || undefined}
                      data-open={open || undefined}
                      data-details={details.has(step.n) || undefined}
                      data-testid={`history-step-${step.n}`}
                    >
                      <div className="ip-history-row">
                        {step.n > 0 && !current ? (
                          <button
                            type="button"
                            className="ip-history-toggle"
                            aria-expanded={open}
                            aria-label={`Details of change ${step.n}`}
                            onClick={() =>
                              setOpened((prev) => {
                                const next = new Set(prev);
                                if (next.has(step.n)) next.delete(step.n);
                                else next.add(step.n);
                                return next;
                              })
                            }
                          >
                            {glyph}
                          </button>
                        ) : (
                          <span className="ip-history-toggle ip-history-toggle--static" aria-hidden="true">
                            {glyph}
                          </span>
                        )}
                        <button
                          type="button"
                          className="ip-history-jump"
                          aria-current={current ? "step" : undefined}
                          disabled={busy || current}
                          title={current ? "The files are at this step" : `Jump to step ${step.n}: the files on disk go back or forward to it`}
                          onClick={() => onGoto(step.n)}
                        >
                          <span className="ip-history-head">
                            <span className="ip-history-n">{step.n}</span>
                            <span className="ip-history-title">{stepTitle(step, { filePaths })}</span>
                            <ChangeTotal step={step} />
                            {current && <span className="ip-history-current">current</span>}
                            {undone && <span className="ip-history-undone">undone</span>}
                          </span>
                          {(chip || step.at || step.route) && (
                            <span className="ip-history-meta">
                              {chip && (
                                <code className="ip-history-chip" data-testid={`history-element-${step.n}`} title={chip.title}>
                                  {chip.text}
                                </code>
                              )}
                              {step.route && (
                                <code
                                  className="ip-history-chip ip-history-route"
                                  data-testid={`history-route-${step.n}`}
                                  title="The page this step was made on"
                                >
                                  {step.route}
                                </code>
                              )}
                              {forced && (
                                <code
                                  className="ip-history-chip ip-history-forced"
                                  data-testid={`history-forced-${step.n}`}
                                  title="Made with this request state forced on the page"
                                >
                                  {forced}
                                </code>
                              )}
                              {step.n > 0 && step.kind !== "prompt" && <span>{KIND_LABEL[step.kind] ?? step.kind}</span>}
                              {runLabel(undefined, step.model, step.timing ? undefined : step.elapsedMs) && (
                                <span className="ip-history-run" data-testid={`history-run-${step.n}`} title="The model the agent ran on, and how long it took">
                                  {runLabel(undefined, step.model, step.timing ? undefined : step.elapsedMs)}
                                </span>
                              )}
                              {step.n > 0 && (
                                <span
                                  className="ip-history-tier"
                                  data-testid={`history-tier-${step.n}`}
                                  title="Which path ran this change, and how long it took"
                                >
                                  {step.direct ? "Direct" : step.kind === "prompt" ? "Agent" : (KIND_LABEL[step.kind] ?? step.kind)}
                                  {/* The time is the row's own (its total, beside the title), unless it has none. */}
                                  {!step.timing && tierTime(step) ? ` · ${tierTime(step)}` : ""}
                                </span>
                              )}
                              {step.direct && (
                                <span
                                  className="ip-history-run"
                                  data-testid={`history-direct-${step.n}`}
                                  title="Inspa wrote this change itself: no agent, no model"
                                >
                                  Direct write
                                </span>
                              )}
                              {also && (
                                <span className="ip-change-also" data-testid={`history-also-${step.n}`}>
                                  {also}
                                </span>
                              )}
                              <span className="ip-history-time">{time(step.at)}</span>
                            </span>
                          )}
                        </button>
                        {/* #1495: quiet when the change was on system (a check mark); a change that added off-system values carries a
                    short chip, the warn mark and the count, which opens the row where they are listed in words. */}
                        {check &&
                          (off > 0 ? (
                            <button
                              type="button"
                              className="ip-history-check"
                              data-state="warn"
                              data-testid={`history-check-${step.n}`}
                              aria-expanded={open}
                              aria-label={changeBadge(off)}
                              title={`${changeBadge(off)}: this change added ${off} off-system ${values} when it was made. Open the row to see ${off === 1 ? "it" : "them"}.`}
                              onClick={() => setOpened((prev) => new Set(prev).add(step.n))}
                            >
                              {/* A short chip, so it fits beside the title in a row of the row height: the mark and the number.
                          Its name and tooltip say it in words, and so does the opened row. */}
                              <Icon name="warn" />
                              <span aria-hidden="true">{off}</span>
                            </button>
                          ) : (
                            <span
                              className="ip-history-check"
                              data-state="ok"
                              data-testid={`history-check-${step.n}`}
                              title="On system: everything this change added used your tokens and components."
                            >
                              {/* Only the mark shows (history.css); the words are its tooltip and stay for screen readers. */}
                              <Icon name="ok" />
                              <span className="ip-history-check-text">{changeBadge(0)}</span>
                            </span>
                          ))}
                        {/* #1378: a starred change carries a star; its reason is its title and is read out. */}
                        {step.star && <StarMark n={step.n} reason={step.star} />}
                        {canUndoThis && !current && <UndoChangeButton n={step.n} onUndo={undoChange} disabled={busy || undo.running} />}
                        <Menu
                          label={`Actions for change ${step.n}`}
                          testId={`history-menu-${step.n}`}
                          plain
                          align="end"
                          closeOnSelect
                          triggerClass="ip-icon-btn ip-history-more-btn"
                          value={<Icon name="more" />}
                        >
                          {/* #1378: Star asks for a one-line reason in the row; Remove star takes it off. */}
                          {canUndoThis && (
                            <button
                              type="button"
                              className="ip-history-drop"
                              data-testid={`history-undo-change-${step.n}`}
                              disabled={busy || undo.running}
                              title={current ? "Undo this change (⌘/Ctrl+Z); Redo brings it back" : `Undo change ${step.n} and keep the later changes`}
                              onClick={() => undoChange(step.n)}
                            >
                              Undo this change
                            </button>
                          )}
                          {step.n > 0 && onStar && (
                            <button
                              type="button"
                              className="ip-history-drop"
                              data-testid={`history-star-toggle-${step.n}`}
                              disabled={busy}
                              title={
                                step.star
                                  ? `Remove the star from change ${step.n}`
                                  : `Star change ${step.n} with a one-line reason; it shows on the session's card`
                              }
                              onClick={() => {
                                if (step.star) onStar(step.n, null);
                                else setStarring(step.n);
                              }}
                            >
                              {step.star ? "Remove star" : "Star"}
                            </button>
                          )}
                          {!current && elsewhere && onOpenRoute && (
                            <button
                              type="button"
                              className="ip-history-drop"
                              data-testid={`history-open-${step.n}`}
                              title={`Open ${step.route} on the canvas`}
                              aria-label={`Open page of step ${step.n}`}
                              onClick={() => onOpenRoute(step.route!)}
                            >
                              Open page
                            </button>
                          )}
                          {step.n > 0 && onViewDiff && (
                            <button
                              type="button"
                              className="ip-history-drop"
                              data-testid={`history-diff-${step.n}`}
                              title={`What step ${step.n} changed`}
                              aria-label={`View diff of step ${step.n}`}
                              onClick={() => onViewDiff(step.n)}
                            >
                              Diff
                            </button>
                          )}
                          {onFork && (
                            <button
                              type="button"
                              className="ip-history-drop"
                              data-testid={`history-fork-${step.n}`}
                              disabled={busy}
                              title={`Start a new session from step ${step.n}; this session is kept and you can switch back`}
                              aria-label={`Fork from here (step ${step.n})`}
                              onClick={() => onFork(step.n)}
                            >
                              Fork from here
                            </button>
                          )}
                          {step.n > 0 && (
                            <button
                              type="button"
                              className="ip-history-drop"
                              disabled={busy}
                              title={`Remove step ${step.n} and keep the others`}
                              aria-label={`Drop step ${step.n}`}
                              onClick={() => onDrop(step.n)}
                            >
                              Drop
                            </button>
                          )}
                        </Menu>
                      </div>
                      <div className="ip-history-body">
                        {step.n > 0 && !undone && shotsOf?.(step.n)}
                        {/* #1378: the star's reason, or the one-line form that asks for it. */}
                        {starring === step.n && onStar ? (
                          <StarForm
                            n={step.n}
                            disabled={busy}
                            onSave={(reason) => {
                              setStarring(null);
                              onStar(step.n, reason);
                            }}
                            onCancel={() => setStarring(null)}
                          />
                        ) : (
                          step.star && (
                            <p className="ip-history-star-reason" data-testid={`history-star-reason-${step.n}`}>
                              {step.star}
                            </p>
                          )
                        )}
                        <ChangeTiming step={step} />
                        {/* #1495: the findings as they were when the change was made. Fixing is the screen check's: Show on page opens it. */}
                        {check && off + check.other.length > 0 && (
                          <div className="ip-history-findings" data-testid={`history-findings-${step.n}`}>
                            {off > 0 && (
                              <p className="ip-history-findings-note">
                                When it was made, this change added {off} off-system {values}. {off === 1 ? "It" : "Some"} may have been fixed since.
                              </p>
                            )}
                            <ul aria-label={`What change ${step.n} introduced`}>
                              {[...check.off, ...check.other].map((f, i) => (
                                <li key={i} data-testid={isClientBoundary(f) ? "history-finding-other" : "history-finding"}>
                                  {filePaths && (
                                    <>
                                      <code>
                                        {f.file}:{f.line}
                                      </code>{" "}
                                    </>
                                  )}
                                  {findingText(f)}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {/* #334: the technical part (full summary, files) behind View more. */}
                        {detail && <StepTiming timing={step.timing}>{detail}</StepTiming>}
                        {!detail &&
                          ((step.summary && (step.prompt || headlineOf(step.summary) !== step.summary.trim())) ||
                            (filePaths && step.files && step.files.length > 0)) && (
                            <ViewMore className="ip-history-more" testId={`history-more-${step.n}`}>
                              {step.summary && <p className="ip-history-summary">{step.summary}</p>}
                              {filePaths && step.files && step.files.length > 0 && (
                                <p className="ip-history-meta ip-history-changed">{step.files.join(", ")}</p>
                              )}
                            </ViewMore>
                          )}
                        {current && elsewhere && onOpenRoute && (
                          <p className="ip-history-offer" role="note" data-testid={`history-offer-${step.n}`}>
                            Made on <code>{step.route}</code>.{" "}
                            <button type="button" className="ip-history-drop" onClick={() => onOpenRoute(step.route!)}>
                              Open {step.route}
                            </button>
                          </p>
                        )}
                        {current && currentExtra}
                        {step.n > 0 && (current || open) && (
                          <div className="ip-history-actions" {...(current ? { "data-testid": "history-current-actions" } : {})}>
                            {onViewDiff && (
                              <button type="button" onClick={() => onViewDiff(step.n)}>
                                View diff
                              </button>
                            )}
                            {current && (
                              <button
                                type="button"
                                className="ip-history-undo"
                                disabled={busy || undo.running}
                                title="Go back one step (⌘/Ctrl+Z)"
                                aria-label="Undo this change"
                                onClick={() => undoChange(step.n)}
                              >
                                <Icon name="undo" />
                                Undo
                              </button>
                            )}
                            <button
                              type="button"
                              className="ip-history-details-btn"
                              data-testid={`history-details-${step.n}`}
                              aria-expanded={details.has(step.n)}
                              title="Timing, before and after, the agent's log and the files"
                              onClick={() => toggleDetails(step.n)}
                            >
                              {details.has(step.n) ? "Hide details" : "Details"}
                            </button>
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </Fragment>
            ))}
          </ol>
          <ChangeUndoToast toast={undo.toast} onDismiss={undo.dismiss} busy={busy || undo.running} />
        </>
      )}
    </div>
  );
}
