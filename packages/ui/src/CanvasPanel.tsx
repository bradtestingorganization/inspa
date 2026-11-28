/**
 * The canvas's right panel (Ink v8, change list B5): Design, Changes and Review, the same three tabs as in a screen's
 * editor, so the chrome does not change when you focus a screen. On the canvas, Design shows the session (what it
 * changed; flows live in the left bar's Flows tab) or the selected screen (its preview settings, Focus); Changes lists the session's steps;
 * Review lists the notes pinned to elements. With nothing selected and `empty` given, Design is that instead of the
 * session (#146; master doc › Canvas screens › C03: Nothing selected, Project, Design check; ./DesignEmpty.tsx).
 */
import { useEffect, useMemo, useState } from "react";
import type { DesignerNoteInfo } from "./api/notes.js";
import type { SessionAction, SessionActionResult, SessionStep } from "./api/session.js";
import { screenTitle, sizeSettings, viewportLabel, type Screen, type ScreenSettings, type WorkspaceDoc } from "./canvasModel.js";
import { groupChanges, pageOf, screenTitles } from "./changeScope.js";
import { ChangeGroupHead, ChangeUndoToast, undoableSteps, UndoChangeButton, useChangeUndo } from "./ChangeUndo.js";
import { Menu } from "./shell/Menu.js";
import { Icon } from "./Icon.js";
import { ResolutionPicker } from "./ResolutionPicker.js";
import { PANEL_RIGHT, Panel, type TabDef } from "./Workspace.js";

type Tab = "design" | "changes" | "review";
const TABS: Array<TabDef<Tab>> = [
  { id: "design", label: "Design" },
  { id: "changes", label: "Changes" },
  { id: "review", label: "Review" },
];

export interface CanvasPanelProps {
  doc: WorkspaceDoc;
  /** The one selected screen, or null for the session. */
  screen: Screen | null;
  sessionName?: string | undefined;
  steps?: readonly SessionStep[] | undefined;
  changedRoutes?: readonly string[] | undefined;
  themes: readonly string[];
  dataStates: readonly string[];
  loadNotes?: (() => Promise<DesignerNoteInfo[]>) | undefined;
  onSettings: (id: string, patch: ScreenSettings) => void;
  onFocus: (s: Screen) => void;
  onSelect: (id: string) => void;
  onHandOff?: (() => void) | undefined;
  /** The step the files are at (the session's `cur`): later steps are undone. */
  cur?: number | undefined;
  /** Changes, undo: run a session action and follow its session. Adds Undo this change, undo per group and the toast. */
  onAct?: ((action: SessionAction, body: { n?: number; steps?: number[] }) => Promise<SessionActionResult>) | undefined;
  /** The Design of something else selected on the canvas (a component proposal's ./CanvasProposals.tsx panel). */
  selectedView?: React.ReactNode;
  /** Nothing selected on the canvas (#146): the Design tab shows this (./DesignEmpty.tsx) instead of the session. */
  empty?: React.ReactNode;
}

const changed = (s: Screen, routes: readonly string[] | undefined) => !!routes?.some((r) => r === s.route || r.split("?")[0] === s.route.split("?")[0]);

export function CanvasPanel(p: CanvasPanelProps) {
  const [tab, setTab] = useState<Tab>("design");
  const [width, setWidth] = useState(PANEL_RIGHT);
  const [collapsed, setCollapsed] = useState(false);
  const [notes, setNotes] = useState<DesignerNoteInfo[] | null>(null);
  /** Changes: the groups closed by the designer. */
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const cur = p.cur ?? Math.max(0, ...(p.steps ?? []).map((s) => s.n));
  const undo = useChangeUndo({ cur: p.steps ? cur : null, act: p.onAct });
  const titles = useMemo(() => screenTitles(p.doc.screens), [p.doc.screens]);
  // A screen picked on the canvas shows its Design (as in the prototype: the chrome follows the selection).
  useEffect(() => {
    if (p.screen || p.selectedView) setTab("design");
  }, [p.screen?.id, !!p.selectedView]);
  useEffect(() => {
    if (tab !== "review" || !p.loadNotes) return;
    let live = true;
    p.loadNotes().then(
      (n) => live && setNotes(n),
      () => live && setNotes([]),
    );
    return () => {
      live = false;
    };
  }, [tab, p.loadNotes]);

  const steps = (p.steps ?? []).filter((s) => s.n > 0);
  const touched = p.doc.screens.filter((s) => changed(s, p.changedRoutes));
  const section = (title: string, body: React.ReactNode) => (
    <div className="ip-cp-section">
      <div className="ip-cp-title">{title}</div>
      {body}
    </div>
  );

  const sessionView = (
    <>
      <div className="ip-cp-head">
        <div className="ip-cp-name">
          <b>{p.sessionName ?? "Canvas"}</b>
          <span className="ip-cp-badge">Draft</span>
        </div>
        <span className="ip-cp-src">{steps.length ? "not pushed yet" : "nothing changed yet"}</span>
      </div>
      {section(
        "This session",
        touched.length ? (
          <div className="ip-cp-rows">
            {touched.map((s) => (
              <button key={s.id} type="button" className="ip-cp-row" onClick={() => p.onSelect(s.id)}>
                <Icon name="frame" />
                <span className="ip-cp-row-name">{screenTitle(s)}</span>
                <span className="ip-cp-row-meta">edited</span>
              </button>
            ))}
          </div>
        ) : (
          <span className="ip-cp-note">No changes yet. Select anything on a screen and describe the change in the bar below.</span>
        ),
      )}
      <div className="ip-cp-empty">
        <span className="ip-px ip-px-pointer" aria-hidden="true" />
        <p>Nothing selected. Click any screen to focus it, or its title to select it.</p>
      </div>
    </>
  );

  const s = p.screen;
  const screenView = s ? (
    <>
      <div className="ip-cp-head">
        <div className="ip-cp-name">
          <Icon name="frame" />
          <b>{screenTitle(s)}</b>
          {changed(s, p.changedRoutes) && <span className="ip-cp-badge">Edited</span>}
        </div>
        <span className="ip-cp-src">
          {s.route} · {viewportLabel(s)}
        </span>
      </div>
      {section(
        "Preview",
        <div className="ip-cp-kv">
          <span>Viewport</span>
          {/* Resolution presets: device type, preset, Rotate; Custom keeps the screen's own size. */}
          <ResolutionPicker label="Viewport" data-testid="panel-resolution" value={s} allowCustom onChange={(id) => p.onSettings(s.id, sizeSettings(id))} />
          <span>Theme</span>
          <span className="ip-seg" role="group" aria-label="Theme">
            <button type="button" className="ip-toggle" aria-pressed={!s.theme} onClick={() => p.onSettings(s.id, { theme: null })}>
              System
            </button>
            {(p.themes.length ? p.themes : ["light", "dark"]).slice(0, 3).map((t) => (
              <button key={t} type="button" className="ip-toggle" aria-pressed={s.theme === t} onClick={() => p.onSettings(s.id, { theme: t })}>
                {t[0]!.toUpperCase() + t.slice(1)}
              </button>
            ))}
          </span>
          {p.dataStates.length > 0 && (
            <>
              <span>Data</span>
              <span className="ip-seg" role="group" aria-label="Data">
                <button type="button" className="ip-toggle" aria-pressed={!s.dataState} onClick={() => p.onSettings(s.id, { dataState: null })}>
                  Live
                </button>
                {p.dataStates.slice(0, 3).map((d) => (
                  <button key={d} type="button" className="ip-toggle" aria-pressed={s.dataState === d} onClick={() => p.onSettings(s.id, { dataState: d })}>
                    {d[0]!.toUpperCase() + d.slice(1)}
                  </button>
                ))}
              </span>
            </>
          )}
        </div>,
      )}
      <span className="ip-cp-note ip-cp-pad">Preview settings, not code changes. They never go into the handoff.</span>
      <div className="ip-cp-section">
        <div className="ip-cp-btns">
          <button type="button" className="ip-toggle ip-cp-grow" data-testid="panel-focus" onClick={() => p.onFocus(s)}>
            <Icon name="open" />
            Focus <kbd className="ip-kbd">↵</kbd>
          </button>
        </div>
      </div>
    </>
  ) : null;

  const changesView = steps.length ? (
    <>
      <div className="ip-cp-changes">
        {/* Grouped by where each change applies: the design system, then each screen; newest first in each. */}
        {groupChanges([...steps].reverse(), { titles }).map((g) => {
          const screenOf = g.scope.kind === "screen" ? p.doc.screens.find((x) => !x.branch && pageOf(x.route) === (g.scope as { route: string }).route) : undefined;
          return (
          <div key={g.key} className="ip-cp-group" data-testid="changes-group" data-scope={g.scope.kind}>
            <ChangeGroupHead
              group={g}
              open={!closed.has(g.key)}
              onToggle={() =>
                setClosed((prev) => {
                  const next = new Set(prev);
                  if (next.has(g.key)) next.delete(g.key);
                  else next.add(g.key);
                  return next;
                })
              }
              undoable={undoableSteps(g, cur).length}
              {...(p.onAct ? { onUndoAll: () => undo.undoGroup(g) } : {})}
              {...(screenOf ? { onOpenScreen: () => p.onFocus(screenOf) } : {})}
              disabled={!undo.can}
            />
        {!closed.has(g.key) &&
          g.steps.map((st) => {
            const undone = st.n > cur;
            const also = g.also.get(st.n);
            return (
          <div key={st.n} className="ip-cp-ch" data-testid={`changes-step-${st.n}`} data-undone={undone || undefined}>
            <div className="ip-cp-ch-head">
              <Icon name={st.kind === "prompt" ? "ask" : st.kind === "revert" ? "undo" : "check"} />
              <b>{st.prompt || st.summary || `Change ${st.n}`}</b>
              {undone && <span className="ip-cp-row-meta">undone</span>}
              {p.onAct && !undone && (
                <>
                  <UndoChangeButton n={st.n} onUndo={undo.undoChange} disabled={!undo.can} />
                  <Menu label={`Actions for change ${st.n}`} testId={`changes-menu-${st.n}`} plain align="end" closeOnSelect triggerClass="ip-icon-btn ip-history-more-btn" value={<Icon name="more" />}>
                    <button type="button" className="ip-history-drop" data-testid={`changes-undo-change-${st.n}`} disabled={!undo.can} onClick={() => undo.undoChange(st.n)}>
                      Undo this change
                    </button>
                  </Menu>
                </>
              )}
            </div>
            {st.component && (
              <span className="ip-chip">
                <b>{`<${st.component}>`}</b>
              </span>
            )}
            {also && <span className="ip-change-also">{also}</span>}
          </div>
            );
          })}
          </div>
          );
        })}
      </div>
      <ChangeUndoToast toast={undo.toast} onDismiss={undo.dismiss} busy={undo.running} />
    </>
  ) : (
    <div className="ip-cp-empty">
      <span className="ip-px ip-px-history" aria-hidden="true" />
      <p>No changes yet. Every edit lands here as one row: a prompt, a direct edit or a picked option. Hand off sends all of them.</p>
    </div>
  );

  const reviewView = (
    <>
      <div className="ip-cp-head">
        <div className="ip-cp-name">
          <b>Review</b>
        </div>
        <span className="ip-cp-note">Reviewers comment on the live app for free. A comment stays pinned to its element through every change, and becomes an agent task in one click.</span>
      </div>
      {notes && notes.length ? (
        notes.map((n) => (
          <div key={n.id} className="ip-cp-thread" data-resolved={n.resolved || undefined}>
            <p>{n.text}</p>
            <span className="ip-chip">
              <b>{n.component ? `<${n.component}>` : n.src}</b>
              {n.route && <span>{n.route}</span>}
            </span>
          </div>
        ))
      ) : (
        <div className="ip-cp-empty">
          <span className="ip-px ip-px-note" aria-hidden="true" />
          <p>No comments yet. Press N and click any element to start a thread.</p>
        </div>
      )}
    </>
  );

  return (
    <Panel
      side="right"
      label="Panel"
      tabs={TABS}
      active={tab}
      onTab={setTab}
      width={width}
      onWidth={setWidth}
      collapsed={collapsed}
      onCollapsed={setCollapsed}
      footer={
        tab === "changes" && steps.length && p.onHandOff ? (
          <div className="ip-panel-foot ip-cp-foot">
            <span>
              <b>
                {steps.length} change{steps.length === 1 ? "" : "s"}
              </b>{" "}
              on {touched.length} screen{touched.length === 1 ? "" : "s"}
            </span>
            <button type="button" className="ip-handoff" onClick={p.onHandOff}>
              Hand off
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="ip-cp" data-testid="canvas-panel">
        {tab === "design" ? (p.selectedView ?? screenView ?? p.empty ?? sessionView) : tab === "changes" ? changesView : reviewView}
      </div>
    </Panel>
  );
}
