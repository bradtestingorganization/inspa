/**
 * History and changes (master doc › Canvas screens › C11, E12 SF-10 rules, SF-1 Large): one sheet where the session's
 * history reads like the conversation that made it. Left, the entries grouped by day, newest first: a prompt turn is
 * the person, their prompt with its target chip, the agent's reply indented, and its change pills; direct edits and
 * picks are their own entries. "You are here" marks the step the files are at. Right, the selected entry's changes,
 * and one change opened: before and after, the element, the file (repo files only), Show on canvas, Ask about this
 * change, Revert this change. A revert is always a new step (SF-10 rules).
 *
 * Keyboard: ↑ ↓ move between entries, ↵ opens the entry's first change, Esc goes back one level, then closes.
 * Drafts read in plain words: no files and no code (Decisions › Files, not modes).
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { Decision } from "@inspa/protocol";
import type { ComposerCommands } from "../composer/Composer.js";
import { compose } from "../composer/compose.js";
import { diffLines } from "../inspector/CodeTab.js";
import { useFrameCommands } from "../frames/facts.js";
import { Sheet } from "../sheets/Sheet.js";
import { useCommands, useDoc, useSession, useView, useViewApi } from "../stores.js";
import { handoffScore, stepScoreChip, type ScoreChip } from "../runs/check.js";
import { toast } from "../surfaces/toasts.js";
import { colorOfName } from "../people/CommentPins.js";
import { initials, type Step } from "../session.js";
import {
  FILTERS,
  changeViews,
  checkLabel,
  costLabel,
  entriesOf,
  entryAt,
  entryVerb,
  fileLine,
  filterEntries,
  followUpTarget,
  framesChanged,
  groupByDay,
  hereIndex,
  historySummary,
  shotInText,
  shotPair,
  skippedLabel,
  timeOf,
  type ChangeView,
  type HistoryEntry,
  type HistoryFilter,
  type SkippedRun,
  type StepShotsView,
  withSkipped,
  withoutFiles,
} from "./turns.js";

/** A line as the sheet shows it: repo files keep their file names; a draft reads in plain words. */
const said = (line: string, repo: boolean) => (repo ? line : withoutFiles(line));
import "./history.css";

export function HistorySheet({ onClose, closing }: { onClose: () => void; closing?: boolean }) {
  const steps = useSession((s) => s.steps);
  const cur = useSession((s) => s.cur);
  const ready = useSession((s) => s.handoff.ready);
  const you = useSession((s) => s.you);
  const at = useView((s) => s.historyAt);
  const depth = useView((s) => s.depth);
  const frames = useDoc((d) => d.frames);
  const view = useViewApi();
  // Repo files show their files; a draft canvas (every frame a draft, or a draft file in Simple) reads in plain words.
  const repo = depth !== "draft" && !(frames.length > 0 && frames.every((f) => f.draft));

  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [query, setQuery] = useState("");
  // The behaviour changes the designer skipped made no step: they come from the session's history (#879), read again
  // when the sheet opens, when a step lands, and after Run it now.
  const { loadSkipped } = useCommands();
  const [skipped, setSkipped] = useState<readonly SkippedRun[]>([]);
  const [skipTick, setSkipTick] = useState(0);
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
  // A pick is a step here: its record (the options and why) comes from the decision index, matched by its step.
  const { loadDecisions } = useCommands();
  const [decisions, setDecisions] = useState<readonly Decision[]>([]);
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
  const all = useMemo(() => withSkipped(entriesOf(steps, cur, you?.name ?? null), skipped, you?.name ?? null), [steps, cur, you, skipped]);
  const shown = useMemo(() => filterEntries(all, filter, query), [all, filter, query]);
  const [selId, setSelId] = useState<number | null>(() => entryAt(all, at)?.id ?? null);
  const [opened, setOpened] = useState<number | null>(null);
  // A way in that names a step (a run card, the landed toast) selects its entry, each time.
  useEffect(() => {
    if (at !== null) setSelId(entryAt(all, at)?.id ?? null);
  }, [at]); // only on a new way in, not on every poll of the steps
  // Hovering an entry outlines the frames it changed; nothing stays outlined once the sheet is gone.
  // It follows the entry and the frames, not the moment of the pointer: an entry hovered before the frames or steps arrive is outlined once they do.
  const [hoverId, setHoverId] = useState<number | null>(null);
  const hover = useCallback((e: HistoryEntry | null) => setHoverId(e ? e.id : null), []);
  useEffect(() => {
    const e = hoverId === null ? undefined : all.find((x) => x.id === hoverId);
    view.getState().setHistoryHover(e ? framesChanged(e, frames) : []);
  }, [hoverId, all, frames, view]);
  useEffect(() => () => view.getState().setHistoryHover([]), [view]);
  // A step that lands while the sheet is open is seen.
  useEffect(() => view.setState({ historySeenAt: Date.now() }), [steps.length, view]);
  // A follow-up sent from here selects its run when it lands as the next entry (C11).
  const [following, setFollowing] = useState<number | null>(null);
  useEffect(() => {
    const top = all[0];
    if (following === null || !top || top.id <= following) return;
    setFollowing(null);
    setSelId(top.id);
    setOpened(null);
  }, [all, following]);
  const sel = shown.find((e) => e.id === selId) ?? shown[0] ?? null;
  const openStep = sel && opened !== null ? (sel.steps.find((s) => s.n === opened) ?? null) : null;

  const listRef = useRef<HTMLDivElement>(null);
  const select = useCallback((id: number) => {
    setSelId(id);
    setOpened(null);
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-entry="${id}"]`)?.focus());
  }, []);
  const onListKey = (e: ReactKeyboardEvent) => {
    if (!sel) return;
    const i = shown.indexOf(sel);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = shown[Math.min(shown.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)))];
      if (next) select(next.id);
    } else if (e.key === "Enter" && sel.steps.length && !(e.target instanceof HTMLButtonElement)) {
      // ↵ on the entry opens its first change; on a button in it (the step's time) it presses that button.
      e.preventDefault();
      setOpened(sel.steps[0]!.n);
    }
  };
  const onEscape = useCallback(() => {
    if (opened === null) return false;
    const back = sel?.id;
    setOpened(null);
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-entry="${back}"]`)?.focus());
    return true;
  }, [opened, sel]);

  const tools = (
    <div className="ed-hist-tools">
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
      <input
        type="search"
        className="ip-kit-input ip-kit-input--sm ed-hist-search"
        placeholder="Find a prompt or element"
        aria-label="Find a prompt or element"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        data-keeps-esc={query ? "" : undefined}
        onKeyDown={(e) => {
          if (e.key === "Escape" && query) setQuery("");
        }}
        data-testid="history-search"
      />
    </div>
  );

  const groups = groupByDay(shown);
  const here = hereIndex(shown);
  let idx = 0;
  return (
    <Sheet
      size="lg"
      title="History"
      subtitle={historySummary(steps, ready)}
      onClose={onClose}
      closing={closing}
      testId="history-sheet"
      liquid
      tools={tools}
      onEscape={onEscape}
    >
      <div className="ed-hist-body">
        <div className="ed-hist-chat">
          <div className="ed-hist-scroll" role="listbox" aria-label="Conversation" ref={listRef} onKeyDown={onListKey} data-testid="history-entries">
            {shown.length === 0 ? (
              <p className="ed-empty" data-testid="history-empty">
                {all.length ? "Nothing matches" : "Every change you or an agent makes lands here, with the prompt that made it."}
              </p>
            ) : (
              groups.map((g) => (
                <div key={g.day} className="ed-hist-group" role="group" aria-label={g.day}>
                  <span className="ed-hist-day">{g.day}</span>
                  {g.entries.map((e) => {
                    const at = idx++;
                    // Under the newest entry the files are at (C11); every entry undone, under the last (the start).
                    const mark = at === here || (here === shown.length && at === shown.length - 1);
                    return (
                      <div key={e.id} className="ed-hist-slot">
                        <Entry
                          entry={e}
                          selected={sel?.id === e.id}
                          onSelect={() => select(e.id)}
                          onHover={hover}
                          simple={!repo}
                          decision={
                            e.kind === "pick" ? decisions.find((d) => d.links.step !== undefined && e.steps.some((s) => s.n === d.links.step)) : undefined
                          }
                        />
                        {mark && (
                          <span className="ed-hist-here" data-testid="history-here">
                            You are here
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>
          {sel && <FollowUp entry={sel} repo={repo} onSent={() => setFollowing(all[0]?.id ?? 0)} />}
        </div>
        <div className="ed-hist-det" key={`${sel?.id ?? "none"}-${opened ?? "list"}`}>
          {sel && openStep ? (
            <ChangeOpened entry={sel} step={openStep} repo={repo} onBack={() => onEscape()} onClose={onClose} />
          ) : sel ? (
            <Changes entry={sel} repo={repo} onOpen={setOpened} onClose={onClose} onRan={() => setSkipTick((t) => t + 1)} />
          ) : null}
        </div>
      </div>
    </Sheet>
  );
}

/** RN-12: a step's (or a turn's, summed) on-system score in the kit's score chip; nothing when it wasn't checked. */
function ScoreChipView({ chip }: { chip: ScoreChip | null | undefined }) {
  if (!chip) return null;
  return (
    <span className={`v-score${chip.miss ? " v-score--miss" : ""}`} data-testid="history-score" title={chip.title}>
      {chip.text}
    </span>
  );
}

function Entry({
  entry: e,
  selected,
  onSelect,
  onHover,
  simple,
  decision,
}: {
  entry: HistoryEntry;
  selected: boolean;
  onSelect: () => void;
  onHover: (e: HistoryEntry | null) => void;
  simple: boolean;
  decision?: Decision | undefined;
}) {
  const n = e.steps.length;
  const you = useSession((s) => s.you?.name ?? null);
  const view = useViewApi();
  // The avatar: your own name for your entries (not "You"), else the person's.
  const person = e.mine ? (you ?? e.who) : e.who;
  // Clicking the time shows the app as it was after the entry's newest step (SF-10), when it made one.
  const last = e.steps[e.steps.length - 1];
  const viewAt = last && e.at !== undefined ? () => view.getState().viewStep({ n: last.n, at: timeOf(e.at) }) : undefined;
  const cost = costLabel(e.cost);
  const check = checkLabel(e.check);
  const score =
    n === 1
      ? stepScoreChip(e.steps[0]!.check, simple)
      : handoffScore(
          e.steps.map((s) => s.check),
          simple,
        )?.chip;
  return (
    <div
      role="option"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      className="ed-hist-turn"
      data-entry={e.id}
      data-kind={e.kind}
      data-undone={e.undone ? "" : undefined}
      onClick={onSelect}
      onPointerEnter={() => onHover(e)}
      onPointerLeave={() => onHover(null)}
      data-testid="history-entry"
    >
      <span className="ed-hist-who">
        <span className="v-av" data-person={colorOfName(person)} aria-hidden="true">
          {/* Solo with no name: "Y" for You, not "YO". */}
          {e.mine && !you ? "Y" : initials(person) || "?"}
        </span>
        <b>{e.who}</b> {entryVerb(e.kind)}
        {viewAt ? (
          <button
            type="button"
            className="tm"
            tabIndex={selected ? 0 : -1}
            title={`Show the app as it was at ${timeOf(e.at)}`}
            aria-label={`Show the app as it was at ${timeOf(e.at)}`}
            onClick={(ev) => {
              ev.stopPropagation();
              viewAt();
            }}
            data-testid="history-view-at"
          >
            {timeOf(e.at)}
          </button>
        ) : (
          <span className="tm">{timeOf(e.at)}</span>
        )}
      </span>
      {e.kind === "prompt" ? (
        <>
          <span className="ed-hist-ask">
            {e.target && <span className="i-chip">◇ {e.target}</span>}
            {e.prompt ?? e.line}
          </span>
          <span className="ed-hist-reply">
            <span>
              <b>{e.agent}</b> · {n === 0 ? "Behaviour change, skipped" : n === 1 ? "1 step" : `${n} steps`}
              {check ? (
                <>
                  {" · "}
                  <span className="ed-hist-check" data-check={e.check} data-testid="history-check">
                    {check}
                  </span>
                </>
              ) : null}
              {cost ? ` · ${cost}` : ""}
            </span>
            {e.line !== e.prompt && <span>{said(e.line, !simple)}</span>}
          </span>
        </>
      ) : decision ? (
        <PickLine decision={decision} />
      ) : (
        <span className="ed-hist-direct">
          {e.target && <span className="i-chip">◇ {e.target}</span>}
          {said(e.line, !simple)}
        </span>
      )}
      <span className="ed-hist-meta">
        {n > 0 && (
          <span className="ed-hist-pill" data-on={selected ? "" : undefined}>
            {n === 1 ? "1 change" : `${n} changes`}
          </span>
        )}
        {skippedLabel(e) && (
          <span className="ed-hist-pill ed-hist-pill--dim" data-testid="history-skipped-pill">
            {skippedLabel(e)}
          </span>
        )}
        {e.kind === "edit" && <span className="ed-hist-pill ed-hist-pill--dim">Direct edit</span>}
        {e.undone && <span className="ed-hist-pill ed-hist-pill--dim">Undone</span>}
        <ScoreChipView chip={score} />
      </span>
    </div>
  );
}

/** An option as a name: its short summary when it has one, else "Option B". The long text stays in the tooltip. */
export function optionName(o: { letter: string; summary: string }): string {
  const t = o.summary.trim();
  return t && t.length <= 28 ? t : `Option ${o.letter}`;
}

/**
 * A pick in the timeline (E15, now part of History): "Picked <option>" and the others as plain name chips. The reason and
 * the metrics open on a click, when the record has them. The votes and who voted are a team's (Cloud), not shown here.
 */
function PickLine({ decision: d }: { decision: Decision }) {
  const [open, setOpen] = useState(false);
  const chosen = d.chosen.letter === "mix" ? "a mix" : optionName({ letter: d.chosen.letter, summary: d.chosen.summary });
  const metrics = d.losers.filter((l) => l.metrics).length > 0;
  const more = !!d.chosen.why || d.losers.some((l) => l.reasons.length) || metrics;
  return (
    <span className="ed-hist-pick" data-testid="history-pick">
      <span className="ed-hist-picked">
        Picked <b title={d.chosen.summary}>{chosen}</b>
        {more && (
          <button
            type="button"
            className="ed-hist-more"
            aria-expanded={open}
            data-testid="history-pick-more"
            onClick={(ev) => {
              ev.stopPropagation();
              setOpen(!open);
            }}
          >
            {open ? "Less" : "Why"}
          </button>
        )}
      </span>
      {d.losers.length > 0 && (
        <span className="ed-hist-opts" aria-label="Other options">
          {d.losers.map((l) => (
            <span key={l.letter} className="ed-hist-opt" title={l.summary}>
              {optionName(l)}
            </span>
          ))}
        </span>
      )}
      {open && (
        <span className="ed-hist-why">
          {d.chosen.why && <span>{d.chosen.why}</span>}
          {d.losers.map((l) =>
            l.reasons.length ? (
              <span key={l.letter}>
                <b>{optionName(l)}:</b> {l.reasons.join("; ")}
              </span>
            ) : null,
          )}
        </span>
      )}
    </span>
  );
}

/**
 * The follow-up box under the conversation (C11): it continues the selected turn with the same target and the composer's
 * defaults, and the run lands as the next entry. ↵ sends, ⇧↵ is a new line, Esc clears what is typed first.
 */
function FollowUp({ entry: e, repo, onSent }: { entry: HistoryEntry; repo: boolean; onSent: () => void }) {
  const { prompt } = useCommands() as ReturnType<typeof useCommands> & ComposerCommands;
  const frames = useDoc((d) => d.frames);
  const selected = useView((s) => s.selected);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const target = followUpTarget(e, frames, selected);
  const title = shortTitle(e.prompt ?? said(e.line, repo));
  const send = () => {
    const typed = text.trim();
    if (!typed || !prompt || sending) return;
    setText("");
    setSending(true);
    onSent();
    Promise.resolve(prompt({ text: typed, target, mode: "visual", x3: false, agent: "claude", mentions: [] })).then(
      () => setSending(false),
      (err: unknown) => {
        setSending(false);
        toast(err instanceof Error && err.message ? err.message : "Couldn't send that");
      },
    );
  };
  return (
    <div className="ed-hist-follow" data-testid="history-follow">
      <div className="ed-hist-fbox">
        {target.name && <span className="i-chip">◇ {target.name}</span>}
        <textarea
          rows={1}
          value={text}
          disabled={!prompt}
          placeholder={prompt ? `Follow up on ${title}` : "Connect an agent to follow up"}
          aria-label={`Follow up on ${title}`}
          onChange={(ev) => setText(ev.target.value)}
          data-keeps-esc={text ? "" : undefined}
          onKeyDown={(ev) => {
            if (ev.key === "Escape" && text) setText("");
            else if (ev.key === "Enter" && !ev.shiftKey && !ev.nativeEvent.isComposing) {
              ev.preventDefault();
              send();
            }
          }}
          data-testid="history-follow-input"
        />
        <button
          type="button"
          className={`v-send${text.trim() && prompt && !sending ? "" : " v-send--off"}`}
          aria-label="Send"
          disabled={!text.trim() || !prompt || sending}
          onClick={send}
          data-testid="history-follow-send"
        >
          ↑
        </button>
      </div>
      <span className="ed-hist-cap">{sending ? "Running…" : "A follow-up runs with this turn's target and lands as the next entry here."}</span>
    </div>
  );
}

/** A turn's first line, cut to fit the follow-up box's one-line placeholder. */
function shortTitle(s: string): string {
  const line = s.split("\n")[0]!.trim();
  return line.length > 36 ? `${line.slice(0, 35).trimEnd()}…` : line;
}

function Changes({
  entry: e,
  repo,
  onOpen,
  onClose,
  onRan,
}: {
  entry: HistoryEntry;
  repo: boolean;
  onOpen: (n: number) => void;
  onClose: () => void;
  onRan: () => void;
}) {
  const { revertSteps } = useCommands();
  const { compareWithMain } = useFrameCommands();
  const ready = useSession((s) => s.handoff.ready);
  const frames = useDoc((d) => d.frames);
  const shipCode = useView((s) => s.shipCode);
  const view = useViewApi();
  const [busy, setBusy] = useState(false);
  // Compare with main ("with the original" unless I ship code is on: no git words) — repo files only (Decisions › Files, not modes): the slider in the screen the turn was made on.
  const route = e.steps.find((s) => s.route)?.route;
  const frame = route ? frames.find((f) => f.route === route && !f.draft) : undefined;
  const compare = compareWithMain && frame?.src ? () => (onClose(), compareWithMain(frame.id)) : undefined;
  // Send to dev (C09) takes the sheet's place: one sheet at a time.
  const sendToDev = () => view.getState().openSheet("handoff");
  const revert =
    revertSteps && e.steps.length
      ? () => {
          setBusy(true);
          revertSteps(e.steps.map((s) => s.n)).then(
            () => setBusy(false),
            (err: unknown) => {
              setBusy(false);
              toast(err instanceof Error && err.message ? err.message : "Couldn't revert that");
            },
          );
        }
      : undefined;
  const followUp = () => compose({ text: "", mentions: e.target ? [{ kind: "component", id: e.target, label: e.target }] : [] });
  return (
    <>
      <div className="ed-hist-dh">
        <div>
          <div className="t" data-testid="history-turn-title">
            {e.prompt ?? said(e.line, repo)}
          </div>
          <div className="s">
            {[timeOf(e.at), e.agent ?? e.who, e.steps.length === 1 ? "1 change" : e.steps.length ? `${e.steps.length} changes` : "", skippedLabel(e)]
              .filter(Boolean)
              .join(" · ")}
          </div>
        </div>
        <div className="ed-hist-acts">
          {repo && (
            <button
              type="button"
              className="ip-kit-btn ip-kit-btn--sm"
              aria-disabled={compare ? undefined : true}
              title={compare ? undefined : "Nothing to compare: no app is running for this screen"}
              onClick={compare}
              data-testid="history-compare"
            >
              {shipCode ? "Compare with main" : "Compare with the original"}
            </button>
          )}
          <button type="button" className="ip-kit-btn ip-kit-btn--sm" disabled={!revert || busy} onClick={revert} data-testid="history-revert-turn">
            Revert this turn
          </button>
          <button type="button" className="ip-kit-btn ip-kit-btn--sm" onClick={followUp} data-testid="history-follow-up">
            Follow up
          </button>
        </div>
      </div>
      <div className="ed-hist-list" role="list" aria-label="Changes in this turn">
        {e.steps.map((s) => (
          <div key={s.n} className="ed-hist-ch" role="listitem" data-testid="history-change">
            <Shots n={s.n} small />
            <span className="ed-hist-tx">
              <span className="n">{said(s.label, repo)}</span>
              {s.component && (
                <span className="d">
                  <span className="i-chip">◇ {s.component}</span>
                </span>
              )}
              {repo && fileLine(s.src ?? s.files?.[0]) && (
                <span className="f" data-testid="history-file">
                  {fileLine(s.src ?? s.files?.[0])}
                </span>
              )}
              <ScoreChipView chip={stepScoreChip(s.check, !repo)} />
            </span>
            <button type="button" className="ip-kit-btn ip-kit-btn--sm" onClick={() => onOpen(s.n)} data-testid="history-open-change">
              Open ›
            </button>
          </div>
        ))}
        {(e.skipped ?? []).map((k) => (
          <SkippedChange key={k.id} entry={e} run={k} repo={repo} onRan={onRan} />
        ))}
      </div>
      <div className="ed-grow" />
      <div className="ed-hist-ft">
        <span className="ed-hist-cap">{ready === 1 ? "1 change not sent to dev" : `${ready} changes not sent to dev`}</span>
        <span className="ed-grow" />
        <button
          type="button"
          className="ip-kit-btn ip-kit-btn--sm ip-kit-btn--primary"
          disabled={ready === 0}
          onClick={sendToDev}
          data-testid="history-send-to-dev"
        >
          Send to dev · {ready}
        </button>
      </div>
    </>
  );
}

/**
 * A behaviour change the designer skipped (C11): before, then "not made"; the Behaviour change flag and when it was
 * skipped; its files (repo files only). Run it now starts it again as a new run with the same prompt and target, which
 * Visual only holds for approval again.
 */
function SkippedChange({ entry: e, run: k, repo, onRan }: { entry: HistoryEntry; run: SkippedRun; repo: boolean; onRan: () => void }) {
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
  const file = repo ? fileLine(k.files[0]) : "";
  return (
    <div className="ed-hist-ch ed-hist-ch--off" role="listitem" data-testid="history-skipped">
      <div className="ed-hist-ba ed-hist-ba--sm">
        <figure>
          <figcaption>Before</figcaption>
          <i aria-hidden="true" />
        </figure>
        <figure>
          <figcaption>Not made</figcaption>
          <i className="ed-hist-none" aria-hidden="true" />
        </figure>
      </div>
      <span className="ed-hist-tx">
        <span className="n">{said(k.rerun.prompt.split("\n")[0]!.trim() || k.title, repo)}</span>
        <span className="d">
          <span className="e-flag">Behaviour change</span> · skipped at {timeOf(k.at)}
        </span>
        {file && (
          <span className="f" data-testid="history-file">
            {file}
          </span>
        )}
      </span>
      <button
        type="button"
        className="ip-kit-btn ip-kit-btn--sm"
        disabled={!runNow || busy}
        title={runNow ? undefined : "Connect an agent to run it"}
        onClick={runNow}
        data-testid="history-run-now"
      >
        {busy ? "Running…" : "Run it now"}
      </button>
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
  // Side by side, Slider, and Code for repo files only (Decisions › Files, not modes).
  const views = changeViews(repo);
  const [mode, setMode] = useState<ChangeView>("side");
  const i = e.steps.indexOf(s);
  const passed = s.check ? s.check.result.passed : undefined;
  const check = checkLabel(passed === undefined ? undefined : passed ? "passed" : "needs-look");
  const file = repo ? fileLine(s.src ?? s.files?.[0]) : null;
  const showOnCanvas = () => {
    const frame = s.route ? frames.find((f) => f.route === s.route) : undefined;
    onClose();
    if (frame) view.getState().select(frame.id);
  };
  const ask = () => {
    onClose();
    compose({ text: `About “${s.label}”: `, mentions: s.component ? [{ kind: "component", id: s.component, label: s.component }] : [] });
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
            toast(err instanceof Error && err.message ? err.message : "Couldn't revert that");
          },
        );
      }
    : undefined;
  return (
    <div className="ed-hist-open" data-testid="history-change-opened">
      <div className="ed-hist-dh">
        <div>
          <button type="button" className="ed-hist-back" onClick={onBack} data-testid="history-back">
            ‹ All {e.steps.length === 1 ? "changes" : `${e.steps.length} changes`} in {e.prompt ?? said(e.line, repo)}
          </button>
          <div className="t">{said(s.label, repo)}</div>
          <div className="s">
            Step {i + 1} of {e.steps.length}
            {e.agent ? ` · ${e.agent}` : ""}
            {check ? (
              <>
                {" · "}
                <span className="ed-hist-check" data-check={passed ? "passed" : "needs-look"} data-testid="history-change-check">
                  {check}
                </span>
              </>
            ) : null}
          </div>
        </div>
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
      </div>
      <div className="ed-hist-view" key={mode}>
        {mode === "slider" ? <Slider n={s.n} /> : mode === "code" && repo ? <StepCode n={s.n} /> : <Shots n={s.n} route={s.route} repo={repo} />}
      </div>
      <div className="ed-hist-kv">
        {s.component && (
          <>
            <span className="k">Element</span>
            <span>
              <span className="i-chip">◇ {s.component}</span>
            </span>
          </>
        )}
        {s.route && (
          <>
            <span className="k">Used on</span>
            <span>{frames.find((f) => f.route === s.route)?.name ?? s.route}</span>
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
      <div className="ed-grow" />
      <div className="ed-hist-ft">
        <button type="button" className="ip-kit-btn ip-kit-btn--sm" onClick={showOnCanvas} data-testid="history-show-on-canvas">
          Show on canvas
        </button>
        <button type="button" className="ip-kit-btn ip-kit-btn--sm" onClick={ask} data-testid="history-ask">
          Ask about this change
        </button>
        <span className="ed-grow" />
        <button
          type="button"
          className="ip-kit-btn ip-kit-btn--sm ip-kit-btn--danger"
          disabled={!revert || busy}
          onClick={revert}
          data-testid="history-revert-change"
        >
          Revert this change
        </button>
      </div>
    </div>
  );
}

/**
 * Before and after for one step, from the daemon's shots (History › compare; editor 1's ChangeShots, #1369). Side by
 * side: the element close-up when both sides have one, else the screen. While the after picture is being taken its slot
 * is a skeleton. The large view also says what both sides were shot in, or why there is no picture.
 */
function Shots({ n, small, route, repo }: { n: number; small?: boolean; route?: string; repo?: boolean }) {
  const shots = useStepShots(n);
  const frames = useDoc((d) => d.frames);
  const pair = shotPair(shots);
  // The screen by its frame's name: the step's route, else the route it was shot on (a checkpoint step records none).
  const shotRoute = route ?? shots?.conditions?.route?.split("?")[0];
  const shotIn = small ? "" : shotInText(shots?.conditions, shotRoute ? frames.find((f) => f.route === shotRoute)?.name : undefined, !!repo);
  const why = !small && shots && !pair.before && !pair.after && !shots.pending ? (shots.why ?? "No picture for this change") : "";
  return (
    <div className={small ? "ed-hist-shots ed-hist-shots--sm" : "ed-hist-shots"}>
      <div
        className={small ? "ed-hist-ba ed-hist-ba--sm" : "ed-hist-ba"}
        data-testid={small ? `history-shots-${n}` : "history-before-after"}
        data-of={pair.before || pair.after ? pair.of : undefined}
      >
        {(["before", "after"] as const).map((k) => {
          const label = k === "before" ? "Before" : "After";
          const pending = k === "after" && !pair.after && !!shots?.pending;
          return (
            <figure key={k}>
              <figcaption>{label}</figcaption>
              {pair[k] ? (
                <img src={pair[k]} alt={`${label} change ${n}${pair.of === "element" ? ", the element" : ""}`} draggable={false} />
              ) : pending ? (
                <i className="ed-hist-pending" role="img" aria-label={`Taking the after picture of change ${n}`} data-testid={`history-shot-pending-${n}`} />
              ) : (
                <i aria-hidden="true" />
              )}
            </figure>
          );
        })}
      </div>
      {shotIn && (
        <p className="ed-hist-note ed-hist-shot-in" data-testid="history-shot-in">
          Shot at {shotIn}
        </p>
      )}
      {why && (
        <p className="ed-hist-note ed-hist-shot-in" role="note" data-testid="history-shots-why">
          {why}
        </p>
      )}
    </div>
  );
}

/** How often to ask again while the after picture is being taken, and for how long. */
const SHOT_POLL_MS = 1500;
const SHOT_POLL_TRIES = 20;

/**
 * A step's before and after pictures from the daemon (`loadStepShots`), or why there are none. While the after picture
 * is still being taken it asks again every `SHOT_POLL_MS`, so the skeleton turns into the picture in place.
 */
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

/**
 * Slider view (C11 › One change opened): the after picture over the before, cut at the handle. Drag it, or focus it and
 * use ← → (Home and End for the ends).
 */
function Slider({ n }: { n: number }) {
  const shots = useStepShots(n);
  const pair = shotPair(shots);
  const [at, setAt] = useState(50);
  const both = !!(pair.before && pair.after);
  return (
    <div className="ed-hist-slider" data-testid="history-slider">
      <div className="ed-hist-slider-labels" aria-hidden="true">
        <span>Before</span>
        <span>After</span>
      </div>
      <div className="ed-hist-slider-stage">
        {both ? (
          <>
            <img src={pair.before} alt={`Before change ${n}`} draggable={false} />
            <img src={pair.after} alt={`After change ${n}`} style={{ clipPath: `inset(0 0 0 ${at}%)` }} draggable={false} />
            <span className="ed-hist-slider-bar" style={{ left: `${at}%` }} aria-hidden="true" />
          </>
        ) : (
          <span className="ed-hist-slider-why">{!shots || shots.pending ? "Taking the pictures…" : (shots.why ?? "No picture for this change")}</span>
        )}
      </div>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={at}
        disabled={!both}
        onChange={(ev) => setAt(Number(ev.target.value))}
        aria-label="Before and after"
        aria-valuetext={`${at}% before`}
        data-testid="history-slider-range"
      />
    </div>
  );
}

/** Code view (repo files only): what this one step changed, as the diff's hunks on the kit's `.v-code` block. */
function StepCode({ n }: { n: number }) {
  const { stepDiff } = useCommands();
  const [load, setLoad] = useState<{ kind: "loading" } | { kind: "ok"; diff: string } | { kind: "error" }>({ kind: "loading" });
  useEffect(() => {
    if (!stepDiff) return setLoad({ kind: "ok", diff: "" });
    let live = true;
    setLoad({ kind: "loading" });
    stepDiff(n).then(
      (diff) => live && setLoad({ kind: "ok", diff }),
      () => live && setLoad({ kind: "error" }),
    );
    return () => {
      live = false;
    };
  }, [n, stepDiff]);
  const lines = load.kind === "ok" ? diffLines(load.diff) : [];
  if (load.kind === "loading") return <p className="ed-hist-note">Reading the change…</p>;
  if (load.kind === "error") return <p className="ed-hist-note">Couldn't read this change.</p>;
  if (!lines.length) return <p className="ed-hist-note">{stepDiff ? "This change left the files as they were." : "The code isn't available here."}</p>;
  return (
    <pre className="v-code ed-hist-code" data-testid="history-code" aria-label="What this change did to the code">
      {lines.map((l, k) => (
        <span key={k} className={l.cls || undefined}>
          {l.text}
          {"\n"}
        </span>
      ))}
    </pre>
  );
}
