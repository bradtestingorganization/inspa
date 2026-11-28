import { memo, type ReactNode, useLayoutEffect, useMemo, useRef } from "react";
import type { InspaApi } from "../api.js";
import { formatKeys, shortcutKeys } from "../commands.js";
import type { ComponentsPanelProps } from "../ComponentsPanel.js";
import { initialProps, insertSpec } from "../library.js";
import { LayersPanel, type LayersPanelProps } from "../LayersPanel.js";
import { LibraryPanel, type LibraryPanelProps } from "../LibraryPanel.js";
import { useDepthFlags } from "../modes/index.js";
import { PagesPanel, type PagesPanelProps } from "../PagesPanel.js";
import type { LayerNode } from "../protocol.js";
import { useView, useViewApi } from "../stores/viewStore.js";
import { type ComponentAction, SystemView } from "../SystemView.js";
import type { TokensPanelProps } from "../TokensPanel.js";
import { Panel, type TabDef } from "../Workspace.js";

export type LeftTab = "layers" | "components" | "library" | "pages";
/**
 * Two tabs (ui-revamp §10.6): the outline of the screen (Layers) and the design system (System: tokens and
 * components, with the Library as its second view). "library" and "pages" stay as ids: the Library shows under
 * System, and Pages opens from the breadcrumb's page button.
 */
export const LEFT_TABS: Array<TabDef<LeftTab>> = [
  { id: "layers", label: "Layers" },
  { id: "components", label: "System" },
];

export interface LeftPanelProps {
  api: InspaApi;
  /** Under the tabs' content (Ink v8: Try the loop). */
  footer?: ReactNode;
  appUrl: string | null | undefined;
  /** Something is selected on the canvas (Layers offers Select matching). */
  hasSelection: boolean;
  /** Components + Library: the catalog loader, null when the server has none. */
  loadComponents: ComponentsPanelProps["load"] | null;
  loadComponent: ComponentsPanelProps["loadDetail"];
  onSelectSite: (src: string, srcs?: string[]) => void;
  missingSite: string | null;
  componentView: ComponentsPanelProps["viewing"];
  onShowComponent: NonNullable<ComponentsPanelProps["onView"]>;
  /** Tokens (Components tab). */
  loadTokens: TokensPanelProps["load"];
  onPickToken: TokensPanelProps["onPick"];
  tokenFocus: TokensPanelProps["focus"];
  onWhereUsed: NonNullable<TokensPanelProps["onWhereUsed"]>;
  tokenUsage: TokensPanelProps["usage"];
  onSelectTokenUses: TokensPanelProps["onSelectAll"];
  loadTokenRefs: TokensPanelProps["loadRefs"];
  previewToken: NonNullable<TokensPanelProps["onPreview"]>;
  keepToken: TokensPanelProps["onKeep"];
  planTokenRename: TokensPanelProps["planRename"];
  renameToken: TokensPanelProps["onRename"];
  /** New token (#494): the Tokens tab's + New token → Keep. */
  addToken: TokensPanelProps["onAdd"];
  /** Library tab. */
  libraryFocus: LibraryPanelProps["focus"];
  onLibraryToken: LibraryPanelProps["onToken"];
  onInsert: NonNullable<LibraryPanelProps["onInsert"]>;
  inserting: string | null;
  onAddVariant: NonNullable<LibraryPanelProps["onAddVariant"]>;
  /** Components on the canvas (#1377): the Library's "Add to canvas"; omitted = not offered (no canvas home). */
  onAddToCanvas?: NonNullable<LibraryPanelProps["onAddToCanvas"]>;
  /** Layers tab. */
  layerTree: { nodes: LayerNode[]; truncated: boolean } | null;
  selectedNode: string | null;
  selectedNodes: readonly string[];
  onSelectNode: LayersPanelProps["onSelect"];
  onHoverNode: LayersPanelProps["onHover"];
  findRequest: number;
  layersHidden: LayersPanelProps["hiddenOverride"];
  onMoveLayer: NonNullable<LayersPanelProps["onMove"]>;
  onToggleHidden: NonNullable<LayersPanelProps["onToggleHidden"]>;
  onSelectMatching: () => void;
  /** #279: the selected component's uses across the app (the scope pills' count), for the Select matching card. */
  selectionUses?: number | undefined;
  /** Pages tab. */
  routes: PagesPanelProps["routes"];
  visited: string[];
  route: string | null;
  onOpenRoute: (route: string) => void;
  onReplaceText: () => void;
  /** The System tab's health: the screen's off-system values (null: not checked yet); undefined = not shown. */
  checkCount?: number | null;
  /** Open the screen's design check. */
  onOpenCheck?: () => void;
}

/**
 * The left side panel (#895): Layers, Components (+ Tokens), Library and Pages. A new left-panel
 * tab or section goes here, not in App.
 *
 * It renders only when what it shows changes. App renders on every key typed in the composer and
 * hands this panel fresh `on…` callbacks each time, so the whole layer tree, the tokens and the
 * components rendered again for each key and each step of a send, keeping the main thread busy
 * while you write and as you leave the field. The `on…` props go down as stable functions that call
 * the latest ones, and the panel's body is memoised on everything else (data, loaders, `footer`).
 * Its tab, width and collapsed state it reads from the view store (#15), so a tab change or a resize renders the
 * panel and not App.
 */
export function LeftPanel(p: LeftPanelProps) {
  const latest = useRef(p);
  useLayoutEffect(() => {
    latest.current = p;
  });
  const handlers = useRef(new Map<string, Handler>());
  const view: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    if (!/^on[A-Z]/.test(k) || typeof v !== "function") {
      view[k] = v;
      continue;
    }
    let h = handlers.current.get(k);
    if (!h) {
      h = (...args) => (latest.current as unknown as Record<string, Handler | undefined>)[k]?.(...args);
      handlers.current.set(k, h);
    }
    view[k] = h;
  }
  return <LeftPanelBody {...(view as unknown as LeftPanelProps)} />;
}

type Handler = (...args: unknown[]) => unknown;

/** Simple hides the layers tree (#53): no Layers tab, and a Layers choice shows System instead. */
const SIMPLE_TABS = LEFT_TABS.filter((t) => t.id !== "layers");

const LeftPanelBody = memo(function LeftPanelBody(p: LeftPanelProps) {
  const { layers } = useDepthFlags();
  const { api, appUrl, loadComponents, componentView } = p;
  // The System tab reads tokens as a list (the Tokens API answers with the files too).
  const loadTokens = useMemo(() => async () => (await p.loadTokens()).tokens, [p.loadTokens]);
  const actions = useSystemActions(p);
  // The System tab leads with the tokens and components the open page is made of.
  const routeList = p.routes?.routes;
  const current = routeList?.find((r) => r.path === p.route);
  const systemContext = useMemo(() => (current && routeList ? { route: current, routes: routeList } : null), [current, routeList]);
  const storedTab = useView((s) => s.leftTab);
  const tab = layers || storedTab !== "layers" ? storedTab : "components";
  const width = useView((s) => s.leftWidth);
  const collapsed = useView((s) => s.leftCollapsed);
  const { setLeftTab, setLeftWidth, setLeftCollapsed } = useViewApi().getState();
  return (
    <Panel
      side="left"
      label="Sidebar"
      tabs={layers ? LEFT_TABS : SIMPLE_TABS}
      active={tab === "library" ? "components" : tab}
      onTab={setLeftTab}
      width={width}
      onWidth={setLeftWidth}
      collapsed={collapsed}
      onCollapsed={setLeftCollapsed}
      footer={p.footer}
    >
      {tab === "components" || tab === "library" ? (
        <SystemView
          loadComponents={loadComponents}
          loadTokens={loadTokens}
          appUrl={appUrl ?? null}
          thumbnails={!!loadComponents}
          health={p.checkCount === undefined ? null : { off: p.checkCount, onOpen: p.onOpenCheck }}
          view={tab === "library" ? "library" : "system"}
          onView={(v) => setLeftTab(v === "library" ? "library" : "components")}
          library={
            loadComponents ? (
              <LibraryPanel
                load={loadComponents}
                loadDetail={p.loadComponent}
                loadTokens={p.loadTokens}
                appUrl={appUrl ?? null}
                focus={p.libraryFocus}
                onToken={p.onLibraryToken}
                onFindInstances={(srcs) => srcs[0] && p.onSelectSite(srcs[0], srcs)}
                missing={p.missingSite}
                {...(api.insert ? { onInsert: p.onInsert, inserting: p.inserting } : {})}
                {...(api.addVariantPlan ? { onAddVariant: p.onAddVariant } : {})}
                {...(p.onAddToCanvas ? { onAddToCanvas: p.onAddToCanvas } : {})}
              />
            ) : (
              <p className="ip-placeholder">This server has no component catalog (/api/components).</p>
            )
          }
          detail={{ loadDetail: p.loadComponent, onSelectSite: p.onSelectSite, missing: p.missingSite, onView: p.onShowComponent, viewing: componentView }}
          componentActions={actions}
          loadAudit={api.getSystemAudit ?? null}
          fixSystem={api.systemFix}
          context={systemContext}
          onPickToken={p.onPickToken}
          tokenFocus={p.tokenFocus}
          onWhereUsed={p.onWhereUsed}
          usage={p.tokenUsage}
          onSelectTokenUses={p.onSelectTokenUses}
          loadRefs={p.loadTokenRefs}
          {...(p.keepToken || p.addToken ? { onPreview: p.previewToken } : {})}
          {...(p.keepToken ? { onKeep: p.keepToken } : {})}
          {...(p.planTokenRename && p.renameToken ? { planRename: p.planTokenRename, onRename: p.renameToken } : {})}
          {...(p.addToken ? { onAdd: p.addToken } : {})}
        />
      ) : tab === "layers" ? (
        <LayersPanel
          tree={p.layerTree?.nodes ?? null}
          truncated={!!p.layerTree?.truncated}
          selectedId={p.selectedNode}
          selectedIds={p.selectedNodes}
          onSelect={p.onSelectNode}
          onHover={p.onHoverNode}
          findRequest={p.findRequest}
          hiddenOverride={p.layersHidden}
          onMove={p.onMoveLayer}
          {...(appUrl ? { onToggleHidden: p.onToggleHidden, toggleHiddenKeys: formatKeys(shortcutKeys("toggle-hidden")) } : {})}
          {...(p.hasSelection && appUrl ? { onSelectMatching: p.onSelectMatching, selectMatchingKeys: formatKeys(shortcutKeys("select-matching")), selectionUses: p.selectionUses } : {})}
        />
      ) : (
        <>
          <div className="ip-pages-head">
            <span className="ip-t-title">Pages</span>
            <button type="button" className="ip-icon-btn" aria-label={layers ? "Back to Layers" : "Back to System"} title={layers ? "Back to Layers" : "Back to System"} onClick={() => setLeftTab(layers ? "layers" : "components")}>
              ×
            </button>
          </div>
          {api.findText && api.replaceText && (
            <button type="button" className="ip-link-btn ip-replace-open" data-testid="open-replace-text" disabled={!appUrl} onClick={p.onReplaceText}>
              Find and replace text…
            </button>
          )}
          <PagesPanel
            routes={p.routes}
            visited={p.visited}
            current={componentView ? null : p.route}
            enabled={!!appUrl && !componentView}
            onOpen={p.onOpenRoute}
          />
        </>
      )}
    </Panel>
  );
});

/**
 * The System tab's ⋯ menu on a component: Go to uses (select them on the page), Insert (then click a spot), Add to
 * canvas, Edit component (the component view, where a prompt changes every usage).
 */
function useSystemActions(p: LeftPanelProps): ComponentAction[] {
  const { api, loadComponent, onSelectSite, onInsert, onAddToCanvas, onShowComponent } = p;
  const insert = !!api.insert;
  return useMemo(() => {
    const out: ComponentAction[] = [
      {
        id: "uses",
        label: "Go to uses",
        run: (_c, id) =>
          void loadComponent(id).then(
            (d) => {
              const srcs = d.callSites.map((s) => s.src);
              if (srcs[0]) onSelectSite(srcs[0], srcs);
            },
            () => undefined,
          ),
      },
    ];
    if (insert)
      out.push({
        id: "insert",
        label: "Insert",
        run: (_c, id) => void loadComponent(id).then((d) => onInsert(insertSpec(d, initialProps(d, d.callSites))), () => undefined),
      });
    if (onAddToCanvas) out.push({ id: "canvas", label: "Add to canvas", run: (_c, id) => void loadComponent(id).then((d) => onAddToCanvas(d), () => undefined) });
    out.push({ id: "edit", label: "Edit component", run: (c) => onShowComponent({ name: c.name, file: c.file }) });
    return out;
  }, [loadComponent, onSelectSite, onInsert, onAddToCanvas, onShowComponent, insert]);
}
