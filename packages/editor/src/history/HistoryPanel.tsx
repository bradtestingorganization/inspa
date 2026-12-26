/**
 * History, a part of the left panel: every step of the open design, newest first, down to when it was made. A click
 * shows the pages as they were then, read-only, with the bar at the top (surfaces/Surfaces.tsx) to come back or to go
 * back to that point.
 */
import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { pageName, plural } from "../designs/model.js";
import { onRowKeys } from "../panels/rowKeys.js";
import { PanelHeader } from "../panels/PanelHeader.js";
import { useDoc, useSession, useView, useViewApi } from "../stores.js";
import type { Frame } from "../doc.js";
import { entriesOf, framesChanged, quoteTitle, relativeTime, shortTime, type EntryKind, type HistoryEntry } from "./turns.js";
import "../panels/pages.css";
import "./history.css";

const line = { fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const GLYPH: Record<Exclude<EntryKind, "prompt"> | "created", ReactElement> = {
  edit: <path d="M4 2.5l8.5 4.6-3.8 1.2-1.6 3.7z" {...line} />,
  pick: <path d="M3.5 8.5l3 3 6-7" {...line} />,
  revert: <path d="M12.5 8A4.5 4.5 0 1 1 11 4.6M12.5 2.5v3h-3" {...line} />,
  created: <path d="M8 3v10M3 8h10" {...line} />,
};

/** "You, on Invoices", "Claude, on 2 pages". */
export function madeBy(e: HistoryEntry, frames: readonly Frame[]): string {
  const who = e.kind === "prompt" ? (e.agent ?? "Agent").replace(/^Claude Code$/, "Claude") : e.who;
  const routes = [...new Set(e.steps.flatMap((s) => (s.route ? [s.route.split("?")[0]!] : [])))];
  if (!routes.length) return who;
  return `${who}, on ${routes.length === 1 ? pageName(frames, routes[0]!) : plural(routes.length, "page")}`;
}

export function HistoryPanel() {
  const steps = useSession((s) => s.steps);
  const cur = useSession((s) => s.cur);
  const you = useSession((s) => s.you?.name ?? null);
  const design = useSession((s) => s.designs?.designs.find((d) => d.slug === s.designs?.open));
  const first = useSession((s) => !s.designs?.original.direct);
  const base = useSession((s) => s.designs?.original.baseRef);
  const frames = useDoc((d) => d.frames);
  const viewing = useView((s) => s.historyViewing?.n ?? null);
  const at = useView((s) => s.historyAt);
  const view = useViewApi();
  const list = useRef<HTMLUListElement>(null);
  const entries = useMemo(() => entriesOf(steps, cur, you), [steps, cur, you]);

  // The times keep up while History is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  // Opened on one step (a landed change's "See changes"): its row takes focus.
  useEffect(() => {
    const e = at === null ? undefined : entries.find((x) => x.steps.some((s) => s.n === at));
    if (e) list.current?.querySelector<HTMLElement>(`[data-entry="${e.id}"]`)?.focus();
  }, [at]);

  const latest = entries.find((e) => !e.undone)?.id ?? 0;
  const viewed = viewing === null ? undefined : entries.find((e) => e.id === viewing);
  const since = viewing === null || viewed?.undone ? 0 : entries.filter((e) => !e.undone && e.id > viewing).length;
  const look = (n: number, time: number | undefined, changed: readonly string[]) => {
    const { focusedFrame, focusFrame, viewStep } = view.getState();
    // With one page open alone, a step on another page opens that page: the change would be on a page nobody sees.
    if (focusedFrame && changed.length && !changed.includes(focusedFrame)) focusFrame(changed[0]!);
    viewStep(n === latest ? null : { n, at: relativeTime(time, now).replace("just now", "a moment ago") || "an earlier point", frames: changed });
  };

  return (
    <>
      <PanelHeader title={design ? `History of ${design.name}` : "History"} />
      {!design && !entries.length ? (
        <div className="v-list">
          <div className="v-pstate" data-testid="history-empty">
            <b>Nothing has changed</b>
            <span>
              This is your app as it is.{" "}
              {first ? "The first change you make starts a design, and its steps are listed here." : "The changes you make are listed here."}
            </span>
          </div>
        </div>
      ) : (
        <ul ref={list} className="pl-list" aria-label="Steps, newest first" data-testid="history" onKeyDown={onRowKeys}>
          {entries.map((e, i) => (
            <Row
              key={e.id}
              id={e.id}
              glyph={e.kind === "prompt" ? null : GLYPH[e.kind]}
              title={quoteTitle(e.prompt ?? e.line)}
              sub={e.undone ? `${madeBy(e, frames)}, undone` : madeBy(e, frames)}
              time={e.id === latest ? "Now" : shortTime(e.at, now)}
              undone={e.undone}
              on={viewing === null ? e.id === latest : viewing === e.id}
              tabStop={i === 0}
              onClick={() => look(e.id, e.at, framesChanged(e, frames))}
            />
          ))}
          {design && (
            <Row
              id={0}
              glyph={GLYPH.created}
              title="Design created"
              sub={`From ${design.baseRef === base ? "the original app" : design.baseRef.replace(/^inspa\//, "")}`}
              time={latest === 0 ? "Now" : shortTime(Date.parse(design.created), now)}
              on={viewing === null ? latest === 0 : viewing === 0}
              tabStop={!entries.length}
              onClick={() => look(0, Date.parse(design.created), [])}
            />
          )}
        </ul>
      )}
      <p className="pl-foot" data-testid="history-foot">
        {viewed?.undone
          ? "Going back brings this change back, and takes back what was made after it. You can undo it."
          : since
            ? `Going back takes back ${since === 1 ? "the 1 change" : `the ${since} changes`} made after this. You can undo it.`
            : "Go back to any point. Nothing is lost: the steps after it stay in this list."}
      </p>
    </>
  );
}

function Row({
  id,
  glyph,
  title,
  sub,
  time,
  undone,
  on,
  tabStop,
  onClick,
}: {
  id: number;
  /** Null for an agent's step: its spark. */
  glyph: ReactElement | null;
  title: string;
  sub: string;
  time: string;
  undone?: boolean;
  on: boolean;
  tabStop: boolean;
  onClick: () => void;
}) {
  return (
    <li data-on={on ? "" : undefined} data-undone={undone ? "" : undefined}>
      <button
        type="button"
        className="hs-row"
        data-row=""
        data-entry={id}
        aria-current={on ? "step" : undefined}
        tabIndex={tabStop ? 0 : -1}
        data-testid="history-entry"
        onClick={onClick}
      >
        {glyph ? (
          <svg viewBox="0 0 16 16" aria-hidden="true">
            {glyph}
          </svg>
        ) : (
          <span className="hs-spark" aria-hidden="true" />
        )}
        <b>{title}</b>
        <span className="hs-sub">{sub}</span>
        <time>{time}</time>
      </button>
    </li>
  );
}
