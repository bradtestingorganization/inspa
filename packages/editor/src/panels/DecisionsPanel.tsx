/**
 * The Decisions panel (master doc › V3-06 state 7; E15 › PN-10), ⌘6: every pick between options, newest first, with
 * its reason, so anyone can find out later why it looks this way. All, or This screen (the selected frame's route).
 * A row opens what the pick made: the History step, else the draft. Loading, empty and error are the panels' own.
 */
import type { Decision } from "@inspa/protocol";
import { useMemo, useState } from "react";
import { FilterThumb, GlideHover } from "../surfaces/GlideHover.js";
import { useCommands, useDoc, useView } from "../stores.js";
import { PanelHeader } from "./PanelHeader.js";
import { PanelError, PanelState, Skeleton, useLoad } from "./PanelParts.js";

type Scope = "all" | "screen";

/** "28 Nov" from an ISO time; nothing for a bad one. */
function day(iso: string | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** The meta line: when · who · where. */
export function decisionMeta(d: Decision): string {
  const who = d.who.person ?? d.who.by ?? d.who.agent ?? null;
  return [day(d.when), who, d.about.screen ?? d.about.component ?? null].filter(Boolean).join(" · ");
}

export function DecisionsPanel({ title, onClose }: { title: string; onClose: () => void }) {
  const { loadDecisions, openDecision } = useCommands();
  const { state, reload } = useLoad(loadDecisions ? () => loadDecisions({}) : undefined);
  const [scope, setScope] = useState<Scope>("all");
  const selected = useView((s) => s.selected);
  const route = useDoc((s) => (selected ? (s.frames.find((f) => f.id === selected)?.route ?? null) : null));
  const all = state.status === "ready" ? state.data : [];
  const rows = useMemo(() => (scope === "screen" ? all.filter((d) => !!route && d.about.screen === route) : all), [all, scope, route]);
  const open = (d: Decision) => {
    if (!openDecision) return;
    if (d.links.step !== undefined) openDecision({ kind: "step", step: d.links.step, ...(d.links.session ? { session: d.links.session } : {}) }, d);
    else if (d.links.draft) openDecision({ kind: "draft", draft: d.links.draft }, d);
  };
  return (
    <>
      <PanelHeader title={title} {...(state.status === "ready" ? { count: all.length } : {})} onClose={onClose} />
      <div className="v-filters" role="group" aria-label="Show">
        <FilterThumb />
        {(
          [
            ["all", "All"],
            ["screen", "This screen"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" className="v-filter" aria-pressed={scope === id} data-testid={`decisions-filter-${id}`} onClick={() => setScope(id)}>
            {label}
          </button>
        ))}
      </div>
      {state.status === "loading" ? (
        <Skeleton label={title} thumb={false} />
      ) : state.status === "error" ? (
        <PanelError title="Couldn't read the decisions" message={state.message} onRetry={reload} />
      ) : state.status === "none" ? (
        <PanelState title="No decisions here" body="Decisions are kept when you pick between options." testid="decisions-empty" />
      ) : rows.length === 0 ? (
        <PanelState
          title={scope === "screen" ? "No decisions on this screen" : "No decisions yet"}
          body="When you pick between options, the pick and why are kept here."
          testid="decisions-empty"
        />
      ) : (
        <div className="v-list" role="list" aria-label={title} data-testid="decisions-list">
          <GlideHover rows='[data-testid="decisions-row"]' />
          {rows.map((d) => (
            <button key={d.id} type="button" role="listitem" className="v-li ed-dec-row" data-testid="decisions-row" onClick={() => open(d)}>
              <b>{d.chosen.summary || d.name}</b>
              {d.chosen.why ? <span className="ed-dec-why">{d.chosen.why}</span> : null}
              <span className="ed-dec-meta">{decisionMeta(d)}</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
