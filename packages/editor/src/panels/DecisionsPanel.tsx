/**
 * The Decisions panel (master doc › E15 Trust › PN-10, behind INSPA_EDITOR=2; the seventh rail panel, ⌘7): every pick,
 * the takes it beat (kept as drafts or explore drafts, each with a Rejected chip and its reasons), the criteria, the
 * votes with their reasons, and who and when. Searchable, and filtered by screen or component.
 *
 * It reads `GET /api/decisions?q=&screen=&component=` through the host's `loadDecisions` (protocol
 * `listDecisionsCommand`): each key sends the query again and the daemon searches its cached index, so nothing is
 * filtered here. The screen and component filters come from the `about` of every pick, read once with no query.
 * The rows use kit's .v-dec (rail.css). No git words: a loser lives in a "draft" or an "explore draft".
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { Decision } from "@inspa/protocol";
import type { DecisionLink, DecisionQuery, EditorCommands } from "../stores.js";
import { PanelHeader } from "./PanelHeader.js";
import { SearchGlyph } from "./icons.js";
import { registerMenu, type MenuItem } from "../surfaces/menu.js";
import { openMenu } from "../surfaces/Surfaces.js";
import { tip } from "../surfaces/tips.js";

/** Loading rows show only after 300 ms (kit .v-pstate). */
export const SKELETON_DELAY_MS = 300;

type Load = { state: "loading" } | { state: "ready"; decisions: Decision[] } | { state: "error"; reason: string };

export interface DecisionsPanelProps {
  title: string;
  load?: EditorCommands["loadDecisions"];
  open?: EditorCommands["openDecision"];
  onClose: () => void;
}

/** The screens and components the picks are about, for the filters, sorted, each once. */
export function decisionFilters(decisions: readonly Decision[]): { screens: string[]; components: string[] } {
  const screens = new Set<string>();
  const components = new Set<string>();
  for (const d of decisions) {
    if (d.about.screen) screens.add(d.about.screen);
    if (d.about.component) components.add(d.about.component);
  }
  const sort = (s: Set<string>) => [...s].sort((a, b) => a.localeCompare(b));
  return { screens: sort(screens), components: sort(components) };
}

/** "2 votes", "1 vote", or nothing. */
function votesLabel(n: number): string | undefined {
  return n ? `${n} vote${n === 1 ? "" : "s"}` : undefined;
}

/** A short "29 Nov" for the pick's time; the full time is in the title. */
function shortWhen(when?: string): string | undefined {
  if (!when) return undefined;
  const d = new Date(when);
  if (Number.isNaN(d.getTime())) return undefined;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/**
 * A decision row's short menu (E12 SF-3: rail rows have their own short menus with the same verbs as their buttons):
 * the row's links (the draft, the step) and each losing option's chip. Without `open` (no host to open them) it is empty.
 */
export function decisionRowItems(d: Decision, open?: (link: DecisionLink, d: Decision) => void): MenuItem[] {
  if (!open) return [];
  const items: MenuItem[] = [];
  const draft = d.links.draft;
  const step = d.links.step;
  if (draft) items.push({ id: "draft", label: "Open the draft", run: () => open({ kind: "draft", draft }, d) });
  if (step !== undefined) items.push({ id: "step", label: `Open step ${step}`, run: () => open({ kind: "step", step, session: d.links.session }, d) });
  d.losers.forEach((l, i) =>
    items.push({
      id: `loser-${l.letter}`,
      label: `Open option ${l.letter}`,
      group: i === 0 && items.length > 0,
      run: () =>
        open(l.lives.kind === "explore-draft" ? { kind: "explore-draft", id: l.lives.id } : { kind: "draft", draft: l.lives.draft, letter: l.letter }, d),
    }),
  );
  return items;
}

function whoLabel(who: Decision["who"]): string | undefined {
  return who.person ?? who.by ?? who.agent;
}

export function DecisionsPanel({ title, load, open, onClose }: DecisionsPanelProps) {
  const uid = useId();
  const [query, setQuery] = useState("");
  const [screen, setScreen] = useState("");
  const [component, setComponent] = useState("");
  const [result, setResult] = useState<Load>({ state: "loading" });
  const [filters, setFilters] = useState<{ screens: string[]; components: string[] }>({ screens: [], components: [] });
  const [skeleton, setSkeleton] = useState(false);
  const [retry, setRetry] = useState(0);
  const seq = useRef(0);

  // The filters: every pick's about, read once with no query.
  useEffect(() => {
    if (!load) return;
    let live = true;
    load({}).then(
      (all) => live && setFilters(decisionFilters(all)),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [load, retry]);

  // The list: sent again on every key and filter change; only the newest reply is drawn.
  useEffect(() => {
    if (!load) {
      setResult({ state: "ready", decisions: [] });
      return;
    }
    const n = ++seq.current;
    const q: DecisionQuery = {};
    if (query.trim()) q.q = query.trim();
    if (screen) q.screen = screen;
    if (component) q.component = component;
    load(q).then(
      (decisions) => n === seq.current && setResult({ state: "ready", decisions }),
      (e: unknown) => n === seq.current && setResult({ state: "error", reason: e instanceof Error ? e.message : String(e) }),
    );
  }, [load, query, screen, component, retry]);

  useEffect(() => {
    if (result.state !== "loading") return setSkeleton(false);
    const t = setTimeout(() => setSkeleton(true), SKELETON_DELAY_MS);
    return () => clearTimeout(t);
  }, [result.state]);

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape" && query) {
      e.stopPropagation();
      setQuery("");
    }
  };

  const filtered = !!(query.trim() || screen || component);
  const list = result.state === "ready" ? result.decisions : [];
  // The row menu reads the latest list and host when it opens, so it is registered once per panel.
  const rows = useRef({ list, open });
  rows.current = { list, open };
  useEffect(
    () =>
      registerMenu("decision-row", (id) => {
        const d = rows.current.list.find((x) => x.id === id);
        return d ? decisionRowItems(d, rows.current.open) : [];
      }),
    [],
  );

  return (
    <>
      <PanelHeader title={title} count={result.state === "ready" ? list.length : undefined} onClose={onClose} />
      <label className="v-search">
        <SearchGlyph />
        <input
          type="text"
          value={query}
          placeholder="Search picks and reasons"
          aria-label="Search picks and reasons"
          aria-controls={`${uid}-list`}
          autoComplete="off"
          spellCheck={false}
          data-testid="decisions-search"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onSearchKey}
        />
      </label>
      {(filters.screens.length > 0 || filters.components.length > 0) && (
        <div className="v-filters" role="group" aria-label="Filter">
          {filters.screens.length > 0 && (
            <select className="v-filter" aria-label="Screen" value={screen} data-testid="decisions-screen" onChange={(e) => setScreen(e.target.value)}>
              <option value="">Every screen</option>
              {filters.screens.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          )}
          {filters.components.length > 0 && (
            <select
              className="v-filter"
              aria-label="Component"
              value={component}
              data-testid="decisions-component"
              onChange={(e) => setComponent(e.target.value)}
            >
              <option value="">Every component</option>
              {filters.components.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      <div
        className="v-list"
        role="list"
        aria-label={title}
        id={`${uid}-list`}
        aria-busy={result.state === "loading" || undefined}
        data-testid="decisions-list"
      >
        {result.state === "loading" ? (
          skeleton &&
          [0, 1, 2].map((i) => (
            <div key={i} className="v-li v-li--skel" aria-hidden="true" data-testid="decisions-loading">
              <span className="v-thumb" />
              <span className="v-skel" />
              <span className="v-skel" />
            </div>
          ))
        ) : result.state === "error" ? (
          <div className="v-pstate v-pstate--err" role="alert" data-testid="decisions-error">
            <b>Decisions didn't load</b>
            <span className="m">{result.reason}</span>
            <button type="button" className="v-tb" onClick={() => setRetry((r) => r + 1)}>
              Try again
            </button>
          </div>
        ) : !list.length ? (
          <div className="v-pstate" data-testid="decisions-empty">
            <b>{filtered ? "No picks match" : "No picks yet"}</b>
            <span>
              {filtered ? "Try another word from the reason, or clear the filters." : "Run ×3 and pick one: what you chose, what it beat and why shows here."}
            </span>
          </div>
        ) : (
          list.map((d) => <DecisionRow key={d.id} d={d} open={open} />)
        )}
      </div>
    </>
  );
}

function DecisionRow({ d, open }: { d: Decision; open?: EditorCommands["openDecision"] }) {
  const go = (link: DecisionLink) => open?.(link, d);
  const when = shortWhen(d.when);
  const who = whoLabel(d.who);
  const about = d.about.component ?? d.about.screen;
  const chosen = d.chosen.letter === "mix" ? "Mix" : d.chosen.letter;
  return (
    <article
      className="v-dec"
      role="listitem"
      aria-label={`${d.name}: picked ${chosen}`}
      data-testid="decision-row"
      data-id={d.id}
      onContextMenu={(e) => {
        if (openMenu("decision-row", e.clientX, e.clientY, d.id)) e.preventDefault();
      }}
      onKeyDown={(e) => {
        // The keyboard's way to the row's menu (the menu key, or Shift+F10) from any of its links, at the row's corner.
        if (e.key !== "ContextMenu" && !(e.key === "F10" && e.shiftKey)) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (openMenu("decision-row", r.left + 16, r.top + 28, d.id)) e.preventDefault();
      }}
    >
      <div className="t">
        <span className="v-thumb" aria-hidden="true" />
        <b>
          {d.name} · {chosen}
          {d.chosen.summary ? ` · ${d.chosen.summary}` : ""}
        </b>
        {votesLabel(d.votes.length) && <span className="r">{votesLabel(d.votes.length)}</span>}
      </div>
      {d.chosen.why && (
        <p className="why" data-testid="decision-why">
          {d.chosen.why}
        </p>
      )}
      {d.losers.length > 0 && (
        <ul
          className="lost"
          aria-label="Beat"
          data-testid="decision-losers"
          style={{ listStyle: "none", margin: 0, padding: 0, flexDirection: "column", alignItems: "flex-start" }}
        >
          {d.losers.map((l) => (
            <li key={l.letter} style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
              <span className="v-thumb v-thumb--draft" aria-hidden="true" />
              {open ? (
                <button
                  type="button"
                  className="ed-dec-chip"
                  data-testid="decision-loser"
                  // Named as the row menu's item is (E12 SF-3: a menu item and its button share a name).
                  {...tip(`Open option ${l.letter}`)}
                  onClick={() =>
                    go(l.lives.kind === "explore-draft" ? { kind: "explore-draft", id: l.lives.id } : { kind: "draft", draft: l.lives.draft, letter: l.letter })
                  }
                >
                  {l.letter}
                  {l.summary ? ` · ${l.summary}` : ""}
                </button>
              ) : (
                <span className="ed-dec-chip" data-testid="decision-loser">
                  {l.letter}
                  {l.summary ? ` · ${l.summary}` : ""}
                </span>
              )}
              <span className="ed-dec-chip" data-testid="decision-rejected">
                Rejected
              </span>
              {l.reasons.length > 0 && <span data-testid="decision-loser-reason">{l.reasons.join("; ")}</span>}
            </li>
          ))}
        </ul>
      )}
      {d.criteria.length > 0 && (
        <span className="m" data-testid="decision-criteria">
          Picked for: {d.criteria.join(", ")}
        </span>
      )}
      {d.votes.some((v) => v.reason || v.who) && (
        <ul
          className="m"
          aria-label="Votes"
          data-testid="decision-votes"
          style={{ listStyle: "none", margin: 0, padding: 0, flexDirection: "column", alignItems: "flex-start" }}
        >
          {d.votes.map((v, i) => (
            <li key={i}>
              {v.letter}
              {v.who ? ` · ${v.who}` : ""}
              {v.reason ? `: "${v.reason}"` : ""}
            </li>
          ))}
        </ul>
      )}
      <div className="m">
        <span data-testid="decision-meta" title={d.when}>
          {[about, who, when].filter(Boolean).join(" · ")}
        </span>
        {open && d.links.draft && (
          <a
            className="step"
            href="#"
            data-testid="decision-open-draft"
            aria-label="Open the draft"
            {...tip("Open the draft")}
            onClick={(e) => {
              e.preventDefault();
              go({ kind: "draft", draft: d.links.draft! });
            }}
          >
            Draft
          </a>
        )}
        {open && d.links.step !== undefined && (
          <a
            className="step"
            href="#"
            data-testid="decision-open-step"
            aria-label={`Open step ${d.links.step}`}
            {...tip(`Open step ${d.links.step}`)}
            onClick={(e) => {
              e.preventDefault();
              go({ kind: "step", step: d.links.step!, session: d.links.session });
            }}
          >
            Step {d.links.step}
          </a>
        )}
        {!open && d.links.step !== undefined && (
          <span className="step" data-testid="decision-step">
            Step {d.links.step}
          </span>
        )}
      </div>
    </article>
  );
}
