import type { ComponentProps, ReactNode } from "react";
import { AddLabel } from "../AddLabel.js";
import type { InspaApi, SessionInfo, SessionSummary } from "../api.js";
import { BlastRadius } from "../BlastRadiusStrip.js";
import { BreakpointScopeRow } from "../BreakpointScopeRow.js";
import type { CatalogDetail, ComponentView } from "../components.js";
import { groupKey } from "../design.js";
import { DesignEmptyLive } from "../DesignEmpty.js";
import { outcomeLine, type EditOutcome } from "../EditResult.js";
import { HistoryPanel, type HistoryNote, type HistoryPanelProps } from "../History.js";
import { Inspector, type InspectorProps } from "../Inspector.js";
import { ComponentUsages, InstanceProps, type InstancePropsProps } from "../InstanceProps.js";
import { InstanceSlotsFor } from "../InstanceSlots.js";
import { PrototypeLink, type PrototypeLinkProps } from "../PrototypeLink.js";
import type { A11yFacts, AriaState, EditScope, ForcedState, Selection, StateRule } from "../protocol.js";
import { RequestStateRow, type RequestStateRowProps } from "../RequestStates.js";
import { SelectionColours } from "../SelectionColours.js";
import { useSelectionProps } from "../selectionDepth.js";
import { StateScopeRow } from "../StateScopeRow.js";
import { useView, useViewApi } from "../stores/viewStore.js";
import type { RightTab } from "../stores/viewTypes.js";
import type { StateScope } from "../stateScope.js";
import { TidyUp } from "../TidyUp.js";
import type { tidyItems, TidyPlan } from "../tidyModel.js";
import type { Token } from "../tokens.js";
import { Panel, Placeholder, type TabDef } from "../Workspace.js";
import type { LandedEdit } from "./CanvasArea.js";

export type { RightTab } from "../stores/viewTypes.js";
/**
 * Three tabs (ui-revamp §10.3, Ink v8): Design (the selection's properties), Changes (everything this session has done,
 * which is what Hand off sends) and Review (the notes pinned to elements). "prompt" is kept as an id for callers that
 * ask for the thread: it shows Changes.
 */
export const RIGHT_TABS: Array<TabDef<RightTab>> = [
  { id: "inspector", label: "Design" },
  { id: "history", label: "Changes" },
  { id: "review", label: "Review" },
];

/**
 * Options (#148, master doc › C06 Options): Design · Options · Changes, shown only while the screen in focus has an
 * option set. Not in RIGHT_TABS, so the palette never offers an empty Options tab.
 */
export const OPTIONS_TAB: TabDef<RightTab> = { id: "options", label: "Options" };

/** Run (#147): between Design and Changes, only while a run is going or has just finished. */
export const RUN_TAB: TabDef<RightTab> = { id: "run", label: "Run" };

/**
 * The panel's tabs: Options and Run join them only while there is an option set or a run to show, each between Design
 * and Changes (C06, C05). The master doc never shows both at once; with both it is Design · Options · Run · Changes.
 */
export function rightTabs(run: boolean, options = false): Array<TabDef<RightTab>> {
  if (!run && !options) return RIGHT_TABS;
  return [RIGHT_TABS[0]!, ...(options ? [OPTIONS_TAB] : []), ...(run ? [RUN_TAB] : []), ...RIGHT_TABS.slice(1)];
}

/**
 * The tab the panel shows for the stored one: the thread is Changes, and Options without an option set, or Run with
 * no run to show, is Design.
 */
export function shownRightTab(stored: RightTab, hasOptions: boolean, hasRun = false): RightTab {
  if (stored === "prompt") return "history";
  if (stored === "options" && !hasOptions) return "inspector";
  if (stored === "run" && !hasRun) return "inspector";
  return stored;
}

type BpRow = ComponentProps<typeof BreakpointScopeRow>;
type StateRow = ComponentProps<typeof StateScopeRow>;

export interface RightPanelProps {
  api: InspaApi;

  /** Footer: the agent's status, whichever tab is open. */
  edit: { kind: "idle" } | { kind: "pending"; progress?: string } | EditOutcome;
  undoNote: string | null;
  variantsRunning: boolean;

  /** The prompt thread, shown at the top of Changes. The composer lives in the canvas dock (Ink v8). */
  thread: ReactNode;
  /** The Run tab's content (#147, `RunPanel`) while a run is going or has just finished; omitted = no Run tab. */
  run?: ReactNode;
  /** Changes (#1345): the prompt behind step n, drawn inside that step's row; the thread then leaves it out. */
  changeDetail?: (n: number) => ReactNode;

  /** Inspector tab. */
  appUrl: string | null | undefined;
  appOrigin: string | null;
  send: (msg: import("../protocol.js").UiToOverlayMessage) => void;
  routeField: () => { route?: string };
  /** An edit is running. */
  busy: boolean;
  historyBusy: boolean;
  session: SessionInfo | null;
  selection: Selection | null;
  /** Every selected element with a multi-selection (#257); empty or one otherwise. */
  multi: readonly Selection[];
  componentView: ComponentView | null;
  /** Instance vs component (#118) and the notes about the selection: the top of the Design tab (Ink v8). */
  scopeChoice: ReactNode;
  scope: EditScope;
  uses: number | undefined;
  protoSlug: string | null;
  loadPrototypes: PrototypeLinkProps["loadPrototypes"];
  onLink: PrototypeLinkProps["onLink"];
  readProps: InstancePropsProps["readProps"] | null;
  loadComponent: InstancePropsProps["loadDetail"];
  loadTokens: () => Promise<{ tokens: Token[] }>;
  onSetProp: InstancePropsProps["onSet"];
  /** Detach instance (#495): only passed when the server can detach. */
  onDetach?: () => void;
  /** Slots: hand a slot change Inspa can't write in place (a render function, code) to the agent. */
  onAskAgent?: (prompt: string) => void;
  propsVersion: number;
  /** The component whose usages "the component" scope lists (#212), and its loaded detail. */
  usagesFor: string | null;
  usageDetail: { name: string; detail: CatalogDetail } | null;
  onSelectSite: (src: string) => void;
  onShowComponent: (v: ComponentView) => void;
  target: InspectorProps["target"];
  computed: InspectorProps["computed"];
  mixed: readonly string[] | undefined;
  changes: InspectorProps["changes"];
  onSetStyle: InspectorProps["onSet"];
  /** Ink v8: the Design tab's token chips (QuickDesign), above the inspector. */
  quickDesign?: ReactNode;
  onApplyDesign: () => void;
  onDiscardDesign: () => void;
  onOptions: NonNullable<InspectorProps["onOptions"]>;
  note: string | null;
  clip: { source: string } | null;
  onCopyStyle: () => void;
  onPasteStyle: () => void;
  paste: InspectorProps["paste"];
  onPasteToggle: NonNullable<InspectorProps["onPasteToggle"]>;
  onPasteSuggest: NonNullable<InspectorProps["onPasteSuggest"]>;
  /** By element (`groupKey`). */
  a11y: Record<string, A11yFacts>;
  stateRules: Record<string, Partial<Record<ForcedState, StateRule[]>>>;
  ariaStates: Record<string, AriaState[]>;
  /** Show an edit made here like any other edit; `at` re-anchors the result on that element. */
  onLanded: (res: LandedEdit, at?: string) => void;
  /** Add label changed the code: read the accessible name again once hot reload lands. */
  onLabelLanded: () => void;
  forcedState: ForcedState | null;
  onForceState: NonNullable<InspectorProps["onState"]>;
  dataStates: InspectorProps["dataStates"];
  dataState: string | null;
  onDataState: NonNullable<InspectorProps["onDataState"]>;
  requests: RequestStateRowProps["status"];
  requestMatch: string;
  onRequestMatch: RequestStateRowProps["onMatch"];
  requestErrorMode: RequestStateRowProps["errorMode"];
  onRequestErrorMode: RequestStateRowProps["onErrorMode"];
  onRequestHold: RequestStateRowProps["onChange"];
  fontApi: InspectorProps["fonts"] | null;
  onFontAdded: () => void;
  makeToken: InspectorProps["makeToken"] | null;
  sessionId: string | null;
  onSwap: (() => void) | null;
  onReplaceImage: (() => void) | null;
  editState: InspectorProps["editState"];
  extraActions: ReactNode;
  stateTarget: StateRow["target"] | null;
  stateScope: StateScope;
  onStateScope: (s: StateScope) => void;
  scopeBp: BpRow["breakpoint"] | null;
  sizeScope: BpRow["scope"];
  scopeRule: BpRow["rule"];
  onSizeScope: BpRow["onScope"];
  tidy: TidyPlan | null;
  tidyIn: ReturnType<typeof tidyItems> | null;
  tidyToken: string;
  onTidyToken: (token: string) => void;
  onTidy: () => void;
  /** The last edit's files and diffs (#895: shared with the prompt tab). */
  editResult: ReactNode;
  /** The Design tab's footer (#149, `<WriteFooter>`): where a direct edit on the selection is written. */
  writeFooter?: ReactNode;
  /** Before and after (#1369): a change's thumbnails, by step number. */
  changeShots?: (n: number) => ReactNode;

  /** Options tab (#148): the focused screen's option set (OptionsTab); null = it has none, and there is no tab. */
  optionsTab?: ReactNode;

  /** History tab. */
  sessionApi: boolean;
  notesSection: ReactNode;
  historyNote: HistoryNote | null;
  onMoveSession: (action: "goto" | "drop" | "fork" | "switch", n?: number, id?: string) => void;
  sessions: SessionSummary[];
  /** Changes, undo: run a session action and apply its result (Undo this change, undo per group, the toast's Redo). */
  onSessionAct?: HistoryPanelProps["onAct"];
  /** Starred changes (#1378): star a step with a one-line reason, or remove its star. Omitted = no Star. */
  onStarStep?: ((n: number, reason: string | null) => void) | undefined;
  route: string | null;
  onOpenRoute: (route: string) => void;
  onViewDiff: (n: number) => void;
}

/**
 * The right side panel (#895): Prompt, Inspector and History, with the agent's status under them.
 * A new Inspector section or History control goes here (or in its own component rendered here).
 * Its tab, width and collapsed state it reads from the view store (#15), so a tab change or a resize renders the
 * panel and not App.
 */
export function RightPanel(p: RightPanelProps) {
  const { api, edit, busy, selection, componentView, appUrl, session, scope } = p;
  const multiOn = p.multi.length > 1;
  const shared = selection?.usage ? selection : null;
  const storedTab = useView((s) => s.rightTab);
  const width = useView((s) => s.rightWidth);
  const collapsed = useView((s) => s.rightCollapsed);
  const { setRightTab, setRightWidth, setRightCollapsed } = useViewApi().getState();
  const hasOptions = !!p.optionsTab;
  const hasRun = p.run != null && p.run !== false;
  const tab = shownRightTab(storedTab, hasOptions, hasRun);
  // Simple's selection is an outline and a plain name: Instance props and Slots are Pro only (master doc, What each
  // depth shows).
  const showProps = useSelectionProps();

  // The agent's status, whichever right-panel tab is open (e.g. Apply from the Inspector). While an edit runs it is
  // the screen reader's line only: the run strip above the dock shows the step, the time and Cancel (Ink v8).
  const statusFooter = (
    <div className="ip-panel-foot">
      <div className="ip-status" role="status" data-state={edit.kind}>
        {edit.kind === "pending" && (edit.progress ?? "Your agent is editing the code…")}
        {(edit.kind === "done" || edit.kind === "error") && outcomeLine(edit)}
        {p.undoNote && edit.kind !== "pending" && (
          <span className="ip-undo-note" data-testid="undo-note">
            {edit.kind === "idle" ? "" : " "}
            {p.undoNote}
          </span>
        )}
      </div>
    </div>
  );

  return (
    <Panel
      side="right"
      label="Panel"
      tabs={rightTabs(hasRun, hasOptions)}
      active={tab}
      onTab={setRightTab}
      width={width}
      onWidth={setRightWidth}
      collapsed={collapsed}
      onCollapsed={setRightCollapsed}
      footer={statusFooter}
    >
      {/* Ink v8: what the selection is, and how far an edit on it reaches: the Design tab's head (as in the prototype,
          Changes and Review list the session's changes and comments only). */}
      {/* Mounted on every tab (the selection's path renders into its slot), shown on Design only. */}
      <div className="ip-design-head-slot" hidden={tab !== "inspector"}>
        {p.scopeChoice}
      </div>
      {tab === "inspector" ? (
        <>
          {/* Blast radius (#233): the other screens this edit changes, before it lands. */}
          {!multiOn && <BlastRadius target={p.target} />}
          {p.quickDesign}
          {p.protoSlug && selection?.src && !multiOn && api.linkElement && (
            <PrototypeLink current={p.protoSlug} loadPrototypes={p.loadPrototypes} onLink={p.onLink} busy={busy || p.historyBusy} />
          )}
          {showProps && shared?.usage && !multiOn && scope === "instance" && p.readProps && api.editProp && (
            <InstanceProps
              site={shared.usage}
              component={shared.component}
              loadDetail={p.loadComponent}
              readProps={p.readProps}
              loadTokens={p.loadTokens}
              onSet={p.onSetProp}
              {...(p.onDetach && !componentView ? { onDetach: p.onDetach } : {})}
              version={`${p.propsVersion}:${session?.cur ?? 0}:${session?.steps.length ?? 0}`}
              busy={busy || p.historyBusy}
            />
          )}
          {showProps && shared?.usage && !multiOn && scope === "instance" && !componentView && api.readSlots && api.editSlot && (
            <InstanceSlotsFor
              api={api}
              send={p.send}
              site={shared.usage}
              component={shared.component}
              route={p.routeField}
              version={`${p.propsVersion}:${session?.cur ?? 0}:${session?.steps.length ?? 0}`}
              busy={busy || p.historyBusy}
              onApplied={(res) => p.onLanded(res, res.src)}
              onSelect={p.onSelectSite}
              {...(p.onAskAgent ? { onAskAgent: p.onAskAgent } : {})}
            />
          )}
          {p.usagesFor && (
            <ComponentUsages
              detail={p.usageDetail?.name === p.usagesFor ? p.usageDetail.detail : null}
              site={shared!.usage!}
              onSelectSite={p.onSelectSite}
              onView={p.onShowComponent}
            />
          )}
          <Inspector
            target={p.target}
            computed={p.computed}
            count={multiOn ? p.multi.length : 1}
            {...(p.mixed ? { mixed: p.mixed } : {})}
            loadTokens={p.loadTokens}
            changes={p.changes}
            onSet={p.onSetStyle}
            onApply={p.onApplyDesign}
            onDiscard={p.onDiscardDesign}
            onOptions={p.onOptions}
            note={p.note}
            clip={p.clip}
            onCopyStyle={p.onCopyStyle}
            onPasteStyle={p.onPasteStyle}
            paste={p.paste}
            onPasteToggle={p.onPasteToggle}
            onPasteSuggest={p.onPasteSuggest}
            busy={busy}
            a11y={selection && !multiOn ? (p.a11y[groupKey(selection)] ?? null) : null}
            {...(selection && !multiOn && !componentView && api.attrInfo && api.setAttr
              ? {
                  addLabel: (
                    <AddLabel
                      key={selection.src + (selection.usage ?? "") + scope}
                      element={{ src: selection.src, tag: selection.tag, component: selection.component, ...(selection.usage ? { usage: selection.usage } : {}) }}
                      scope={scope}
                      {...(p.uses !== undefined ? { uses: p.uses } : {})}
                      attrInfo={api.attrInfo}
                      setAttr={api.setAttr}
                      route={p.routeField}
                      busy={busy}
                      onApplied={(res) => {
                        p.onLanded(res, res.src);
                        if (res.files.length) p.onLabelLanded();
                      }}
                    />
                  ),
                }
              : {})}
            state={p.forcedState}
            onState={p.onForceState}
            {...(p.dataStates && !componentView ? { dataStates: p.dataStates, dataState: p.dataState, onDataState: p.onDataState } : {})}
            {...(!componentView
              ? {
                  requestRow: (
                    <RequestStateRow
                      status={p.requests}
                      match={p.requestMatch}
                      onMatch={p.onRequestMatch}
                      errorMode={p.requestErrorMode}
                      onErrorMode={p.onRequestErrorMode}
                      onChange={p.onRequestHold}
                    />
                  ),
                }
              : {})}
            {...(!p.target && !componentView ? { empty: <DesignEmptyLive api={api} /> } : {})}
            stateRules={selection ?(p.stateRules[groupKey(selection)]?.[p.forcedState ?? "hover"] ?? null) : null}
            ariaStates={selection && !multiOn ? (p.ariaStates[groupKey(selection)] ?? []) : []}
            {...(p.fontApi ? { fonts: p.fontApi, onFontAdded: p.onFontAdded } : {})}
            {...(p.makeToken ? { makeToken: p.makeToken } : {})}
            sessionId={p.sessionId}
            {...(p.onSwap ? { onSwap: p.onSwap } : {})}
            {...(p.onReplaceImage ? { onReplaceImage: p.onReplaceImage } : {})}
            editState={p.editState}
            extraActions={p.extraActions}
            {...(p.scopeBp || (p.forcedState && p.stateTarget)
              ? {
                  scopeRow: (
                    <>
                      {p.forcedState && p.stateTarget && (
                        <StateScopeRow state={p.forcedState} scope={p.stateScope} target={p.stateTarget} onScope={p.onStateScope} disabled={busy} />
                      )}
                      {p.scopeBp && (
                        <BreakpointScopeRow scope={p.sizeScope} breakpoint={p.scopeBp} rule={p.scopeRule} onScope={p.onSizeScope} disabled={busy} />
                      )}
                    </>
                  ),
                }
              : {})}
          />
          {p.tidy && p.tidyIn?.parent && <TidyUp plan={p.tidy} count={p.multi.length} parentLabel={p.tidyIn.parent.label} others={p.tidyIn.parent.children.length - p.multi.length} token={p.tidyToken} onToken={p.onTidyToken} onApply={p.onTidy} busy={busy} />}
          {selection && !multiOn && !componentView && appUrl && api.swapSelectionColour && (
            <SelectionColours
              appOrigin={p.appOrigin}
              send={p.send}
              selectionKey={selection.src + (selection.usage ?? "")}
              loadTokens={p.loadTokens}
              apply={api.swapSelectionColour}
              route={p.routeField}
              busy={busy}
              onApplied={(res) => p.onLanded(res)}
            />
          )}
          {selection && !multiOn && p.writeFooter}
          <div className="ip-insp-result">{p.editResult}</div>
        </>
      ) : tab === "options" ? (
        p.optionsTab
      ) : tab === "run" ? (
        p.run
      ) : tab === "review" ? (
        <>
          {/* Review (Ink v8): the notes pinned to elements, for whoever reviews the handoff. */}
          <div className="ip-review-head">
            <strong>Review</strong>
            <span>Notes stay pinned to their element through every change, and go in the handoff PR for the engineer.</span>
          </div>
          {p.notesSection}
        </>
      ) : p.sessionApi ? (
        <>
        {p.thread}
        <HistoryPanel
          {...(p.changeDetail ? { detailOf: p.changeDetail } : {})}
          {...(p.changeShots ? { shotsOf: p.changeShots } : {})}
          currentExtra={<div className="ip-insp-result">{p.editResult}</div>}
          session={session}
          busy={p.historyBusy || busy}
          note={p.historyNote}
          onGoto={(n) => p.onMoveSession("goto", n)}
          onDrop={(n) => p.onMoveSession("drop", n)}
          onFork={(n) => p.onMoveSession("fork", n)}
          {...(p.onSessionAct ? { onAct: p.onSessionAct } : {})}
          {...(p.onStarStep ? { onStar: p.onStarStep } : {})}
          {...(api.listSessions ? { sessions: p.sessions, onSwitch: (id: string) => p.onMoveSession("switch", undefined, id) } : {})}
          currentRoute={componentView ? null : p.route}
          {...(appUrl && !componentView ? { onOpenRoute: p.onOpenRoute } : {})}
          {...(api.sessionDiff ? { onViewDiff: p.onViewDiff } : {})}
        />
        </>
      ) : (
        <>
        {p.thread}
        <div className="ip-insp-result">{p.editResult}</div>
        <Placeholder title="Changes" icon="history">
          Every edit in this session will be listed here, to step back and forth. For now, Undo in the top bar
          reverts the last edit.
        </Placeholder>
        </>
      )}
    </Panel>
  );
}
