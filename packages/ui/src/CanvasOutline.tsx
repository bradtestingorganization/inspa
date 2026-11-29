/**
 * The Screens sidebar of the canvas home (#1365, ui-revamp §10.6): every screen under its section,
 * each row with its actions, so nothing has to be done on a title that is hard to hit when the
 * canvas is zoomed out. Its tabs: Screens, Flows (the flows, ./CanvasFlows.tsx) and System.
 *
 *  - Header: **Add** (a kit Menu with the canvas tools' choices: a screen from a page and viewport,
 *    all pages, a new screen, a section) and the hide button.
 *  - A screen row shows its viewport, its options count and a dot when it changed in this session;
 *    hover or focus shows **Open** and a **More** menu (Rename, Settings, Link, Duplicate, Delete).
 *  - Section rows collapse and have Rename, Ungroup and Delete.
 *  - Keyboard: ↑/↓ (Home/End) move between rows, Enter opens, F2 renames, Delete deletes,
 *    ←/→ collapse and expand a section. `[` hides and shows the sidebar, like the editor's.
 *  - Its width, whether it is hidden and which sections are collapsed are remembered in this browser.
 *
 * It only shows and asks: every change goes through the callbacks, which are the canvas's own
 * handlers (so Undo covers them).
 */
import { type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { componentsOf, resolveSize, type Screen, SCREEN_VIEWPORTS, type ScreenSizeId, screenTitle, sectionsOf, viewportLabel, type WorkspaceDoc } from "./canvasModel.js";
import { matchRoute } from "./canvasAutoLayout.js";
import { byKind, KIND_INFO, sectionKind } from "./canvasGroupsModel.js";
import type { ScratchKind } from "./scratchModel.js";
import { Icon } from "./Icon.js";
import { Menu, type MenuEntry, Select } from "./kit/index.js";
import { ResolutionPicker } from "./ResolutionPicker.js";
import type { OutlineView } from "./stores/viewTypes.js";
import { PANEL_LEFT, PANEL_MAX, PANEL_MIN } from "./Workspace.js";

export interface CanvasOutlineProps {
  /** A screen's editor is open over the canvas (Ink v8 focus): the outline is hidden under it and takes no keys. */
  inactive?: boolean;
  doc: WorkspaceDoc;
  /** Selected screens and section on the canvas. */
  selected: string[];
  selectedSection: string | null;
  /** Screens with an options run, by id → how many (#521). */
  options?: Record<string, number>;
  /** Sessions view (#1378): the "Only screens this session changed" control, drawn first in the list. */
  filter?: ReactNode;
  /** #1378: whether a screen is dimmed by that filter. */
  dimmed?: (id: string) => boolean;
  /** Screens whose page changed in this session. */
  changed?: ReadonlySet<string>;
  /** Pages with no screen yet: offered as "Add N more" (#1374). */
  missing?: string[];
  /** Routes with parameters that no screen shows: they need a real URL (#1374). */
  needsExample?: string[];

  // Add: the same choices as the canvas tools.
  routeOptions: string[];
  addRoute: string;
  onAddRoute: (route: string) => void;
  /** The new screen's size: a viewport class or a resolution preset (canvasModel's `ScreenSizeId`). */
  addViewport: ScreenSizeId;
  onAddViewport: (v: ScreenSizeId) => void;
  onAddScreen: () => void;
  onAddAll: () => void;
  canAddAll: boolean;
  /** Omitted = no agent to make a new screen. */
  onNewScreen?: () => void;
  onAddSection: () => void;
  onAddMissing: () => void;
  onAddExample: (pattern: string, path: string) => void;

  /** Select a screen and bring it into view. */
  onSelect: (s: Screen) => void;
  onSelectSection: (id: string) => void;
  onOpen: (s: Screen) => void;
  onRename: (id: string, label: string) => void;
  onSettings: (id: string) => void;
  onLink: (id: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  onRenameSection: (id: string, name: string) => void;
  /** Remove the section, keep its screens. */
  onUngroup: (id: string) => void;
  /** Remove the section and its screens. */
  onDeleteSection: (id: string) => void;
  /** Screen rows dropped on a section row (into it) or on the loose list (`null`, out of their section). */
  onMoveToSection?: (screenIds: string[], sectionId: string | null) => void;
  /** The Flows tab's contents (./CanvasFlows.tsx). */
  flows: ReactNode;
  /** The tab shown; omitted = the outline keeps its own. The canvas sets it to open Flows (+ Flow, the dock's Flows, ⌘K). */
  view?: OutlineView;
  onView?: (view: OutlineView) => void;
  /** Ink v8 (B2): Scratch, the group that is not in the repo: notes, drafts, sketches and reference images. */
  scratch?: ReadonlyArray<{ id: string; kind: ScratchKind; label: string }>;
  onFocusScratch?: (id: string) => void;
  /** Ink v8 (B2): bring a component node (in System) into view; omitted = its row only shows it. */
  onFocusComponent?: (id: string) => void;
  /** Ink v8 (B4): the System tab's contents (components and tokens). */
  system?: ReactNode;
}

/** The left bar's tabs (they live with the view store, #15). */
export type { OutlineView } from "./stores/viewTypes.js";

// ---- What this browser remembers ----

export const OUTLINE_PREFS_KEY = "inspa.canvas.outline";

interface OutlinePrefs {
  width: number;
  collapsed: boolean;
  /** Sections shown closed, by id. */
  closed: string[];
}

const clampWidth = (w: number) => Math.min(PANEL_MAX, Math.max(PANEL_MIN, Math.round(w)));

export function loadOutlinePrefs(): OutlinePrefs {
  const base: OutlinePrefs = { width: PANEL_LEFT, collapsed: false, closed: [] };
  try {
    const o = JSON.parse(window.localStorage.getItem(OUTLINE_PREFS_KEY) ?? "null") as Partial<OutlinePrefs> | null;
    if (!o || typeof o !== "object") return base;
    return {
      width: typeof o.width === "number" && Number.isFinite(o.width) ? clampWidth(o.width) : base.width,
      collapsed: o.collapsed === true,
      closed: Array.isArray(o.closed) ? o.closed.filter((x): x is string => typeof x === "string").slice(0, 200) : [],
    };
  } catch {
    return base; // no storage (private mode, sandbox): the defaults
  }
}

function saveOutlinePrefs(p: OutlinePrefs) {
  try {
    window.localStorage.setItem(OUTLINE_PREFS_KEY, JSON.stringify(p));
  } catch {
    /* not remembered, still works */
  }
}

/** Is `v` a real URL path for the route pattern (`/invoices/1042` for `/invoices/:id`)? */
export const isExampleFor = (pattern: string, v: string) => /^\/(?![/\\])/.test(v.trim()) && !/[:*\s]/.test(v.trim()) && matchRoute(pattern, v.trim());

/** "Desktop", "Phone", a preset ("iPhone 15", "iPad landscape"), or a custom screen's size. */
const viewportShort = (s: Screen) => (s.viewport === "custom" ? `${s.w}×${s.h}` : viewportLabel(s));

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

/**
 * A menu item that opens something which takes focus (a rename field, a popover): run it once
 * the menu has closed and given focus back to its button, or that would take the focus away again.
 */
const afterMenu = (fn: () => void) => () => {
  window.setTimeout(fn, 0);
};

export function CanvasOutline(p: CanvasOutlineProps) {
  const { doc } = p;
  const [prefs, setPrefsState] = useState(loadOutlinePrefs);
  const setPrefs = (patch: Partial<OutlinePrefs>) =>
    setPrefsState((cur) => {
      const next = { ...cur, ...patch };
      saveOutlinePrefs(next);
      return next;
    });
  /** The row the arrow keys are on (roving tabindex): `screen:<id>`, `section:<id>`, `flow:<id>`, `example:<pattern>`. */
  const [active, setActive] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** The "screen from a page" form under the header. */
  const [adding, setAdding] = useState(false);
  const [ownView, setOwnView] = useState<OutlineView>("screens");
  const view = p.view === "system" && !p.system ? "screens" : (p.view ?? ownView);
  const setView = (v: OutlineView) => (p.onView ? p.onView(v) : setOwnView(v));
  /** The route whose example URL is being typed. */
  const [example, setExample] = useState<string | null>(null);
  /** The sidebar row a dragged screen row is over: a section id, "" for the loose list (the Canvas grouping docs page). */
  const [dropAt, setDropAt] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  /** After a rename or a delete: the row (by key, else by position) that gets focus back. */
  const refocus = useRef<{ key?: string; index?: number } | null>(null);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const inactiveRef = useRef(p.inactive);
  inactiveRef.current = p.inactive;

  // Asked to show Flows (+ Flow, the dock's Flows, ⌘K): a hidden sidebar comes back.
  useEffect(() => {
    if (p.view !== "flows") return;
    setPrefsState((cur) => {
      if (!cur.collapsed) return cur;
      const next = { ...cur, collapsed: false };
      saveOutlinePrefs(next);
      return next;
    });
  }, [p.view]);

  // `[` hides and shows the sidebar, as in the editor.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "[" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || isTyping(e.target) || inactiveRef.current) return;
      setPrefsState((cur) => {
        const next = { ...cur, collapsed: !cur.collapsed };
        saveOutlinePrefs(next);
        return next;
      });
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.classList.remove("ip-resizing");
    };
  }, []);

  const rowEls = () => Array.from(body.current?.querySelectorAll<HTMLElement>("[data-outline-row]") ?? []);
  useEffect(() => {
    const want = refocus.current;
    if (!want || renaming) return;
    refocus.current = null;
    const rows = rowEls();
    const el = (want.key !== undefined ? rows.find((r) => r.dataset.outlineRow === want.key) : undefined) ?? rows[Math.min(want.index ?? 0, rows.length - 1)];
    el?.focus();
  });

  if (prefs.collapsed) {
    return (
      <div className="ip-rail ip-rail--left ip-home-outline-rail" data-testid="canvas-outline-rail">
        <button type="button" className="ip-icon-btn" aria-label="Show screens sidebar" title="Show screens sidebar ([)" onClick={() => setPrefs({ collapsed: false })}>
          »
        </button>
      </div>
    );
  }

  // Ink v8 (B2): groups by kind, in the prototype's order: route areas (the screens no section covers, by their
  // route's first segment, then the sections), the system, then Scratch.
  const sections = [...sectionsOf(doc)].sort(byKind);
  // Screens in no section are listed first, flat, in canvas order (the Canvas grouping docs page: no automatic groups).
  const inSection = new Set(sections.flatMap((s) => s.screens));
  const loose = doc.screens.filter((s) => !inSection.has(s.id));
  const nodeIn = new Set(sections.flatMap((s) => s.components ?? []));
  const looseNodes = componentsOf(doc).filter((c) => !nodeIn.has(c.id));
  const nodeRows = (ids: readonly string[]): ReactNode =>
    componentsOf(doc)
      .filter((c) => ids.includes(c.id))
      .map((c) => (
        <li key={c.id} className="ip-outline-item" data-testid="outline-component" data-component={c.id}>
          <button type="button" className="ip-outline-row ip-outline-row--component" title={`${c.file}: show it on the canvas`} onClick={() => p.onFocusComponent?.(c.id)}>
            <Icon name="component" />
            <span className="ip-outline-name">{c.name}</span>
            <span className="ip-outline-meta">component</span>
          </button>
        </li>
      ));
  const closed = new Set(prefs.closed);
  const toggleSection = (id: string, open?: boolean) => {
    const isOpen = !closed.has(id);
    const want = open ?? !isOpen;
    if (want === isOpen) return;
    setPrefs({ closed: want ? prefs.closed.filter((x) => x !== id) : [...prefs.closed, id] });
  };

  // The roving tab stop: the active row if it is still there, else the first selected screen, else the first row.
  const keys = [
    ...loose.map((s) => `screen:${s.id}`),
    ...sections.flatMap((sec) => [`section:${sec.id}`, ...(closed.has(sec.id) ? [] : doc.screens.filter((s) => sec.screens.includes(s.id)).map((s) => `screen:${s.id}`))]),
    ...(p.needsExample ?? []).map((r) => `example:${r}`),
  ];
  const stop = active && keys.includes(active) ? active : (keys.find((k) => p.selected.some((id) => k === `screen:${id}`)) ?? keys[0] ?? null);
  const tab = (key: string) => (key === stop ? 0 : -1);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    const row = (e.target as HTMLElement).closest<HTMLElement>("[data-outline-row]");
    if (!row || (e.target as HTMLElement) !== row) return; // keys on a row itself, not on its buttons
    const rows = rowEls();
    const i = rows.indexOf(row);
    const [kind, ...rest] = (row.dataset.outlineRow ?? "").split(":");
    const id = rest.join(":");
    const go = (to: number) => {
      e.preventDefault();
      rows[Math.max(0, Math.min(rows.length - 1, to))]?.focus();
    };
    if (e.key === "ArrowDown") return go(i + 1);
    if (e.key === "ArrowUp") return go(i - 1);
    if (e.key === "Home") return go(0);
    if (e.key === "End") return go(rows.length - 1);
    if (kind === "screen") {
      const s = doc.screens.find((x) => x.id === id);
      if (!s) return;
      if (e.key === "Enter") {
        e.preventDefault();
        p.onOpen(s);
      } else if (e.key === "F2") {
        e.preventDefault();
        setRenaming(`screen:${id}`);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        refocus.current = { index: i };
        p.onDelete(id);
      }
    } else if (kind === "section") {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        toggleSection(id, false);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        toggleSection(id, true);
      } else if (e.key === "F2") {
        e.preventDefault();
        setRenaming(`section:${id}`);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        // As on the canvas: Delete on a section removes the section and keeps its screens.
        e.preventDefault();
        refocus.current = { index: i };
        p.onUngroup(id);
      }
    }
  };

  // Dragging the edge: the screens' frames would swallow the pointer, so the body class turns them off.
  const onResizeDown = (e: ReactPointerEvent) => {
    e.preventDefault();
    drag.current = { x: e.clientX, w: prefs.width };
    document.body.classList.add("ip-resizing");
    const move = (ev: PointerEvent) => {
      if (drag.current) setPrefs({ width: clampWidth(drag.current.w + ev.clientX - drag.current.x) });
    };
    const up = () => {
      drag.current = null;
      document.body.classList.remove("ip-resizing");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const onResizeKey = (e: ReactKeyboardEvent) => {
    if (e.key === "ArrowRight") setPrefs({ width: clampWidth(prefs.width + 16) });
    else if (e.key === "ArrowLeft") setPrefs({ width: clampWidth(prefs.width - 16) });
    else return;
    e.preventDefault();
  };

  const endRename = (key: string) => {
    refocus.current = { key };
    setRenaming(null);
  };

  /** Drag a screen row onto a section row to put it in that section, or onto the loose list to take it out. */
  const DRAG_TYPE = "application/x-inspa-screen";
  const dropProps = (sectionId: string | null) =>
    p.onMoveToSection
      ? {
          "data-drop": dropAt === (sectionId ?? "") || undefined,
          onDragOver: (e: ReactDragEvent) => {
            if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = "move";
            setDropAt(sectionId ?? "");
          },
          onDragLeave: (e: ReactDragEvent) => {
            if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) setDropAt(null);
          },
          onDrop: (e: ReactDragEvent) => {
            const id = e.dataTransfer.getData(DRAG_TYPE);
            setDropAt(null);
            if (!id) return;
            e.preventDefault();
            e.stopPropagation();
            // A selected row drags the whole selection.
            p.onMoveToSection!(p.selected.includes(id) ? p.selected : [id], sectionId);
          },
        }
      : {};
  const screenRow = (s: Screen): ReactNode => {
    const key = `screen:${s.id}`;
    const title = screenTitle(s);
    const count = p.options?.[s.id] ?? 0;
    const items: MenuEntry[] = [
      { label: "Rename", shortcut: "F2", onSelect: afterMenu(() => setRenaming(key)) },
      { label: "Settings", onSelect: () => p.onSettings(s.id) },
      { label: "Link to the next screen", onSelect: () => p.onLink(s.id) },
      { label: "Duplicate", onSelect: () => p.onDuplicate(s.id) },
      { separator: true },
      { label: "Delete", danger: true, onSelect: () => p.onDelete(s.id) },
    ];
    return (
      <li key={s.id} className="ip-outline-item" data-testid="outline-screen" data-screen={s.id} data-route={s.route}>
        {renaming === key ? (
          <RenameField
            label="Screen name"
            value={title}
            icon="screen"
            onCommit={(v) => {
              if (v.trim() !== title) p.onRename(s.id, v === s.route ? "" : v);
              endRename(key);
            }}
            onCancel={() => endRename(key)}
          />
        ) : (
          <button
            type="button"
            className="ip-outline-row"
            data-outline-row={key}
            draggable={!!p.onMoveToSection}
            onDragStart={(e) => {
              e.dataTransfer.setData(DRAG_TYPE, s.id);
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragEnd={() => setDropAt(null)}
            data-dim={p.dimmed?.(s.id) || undefined}
            tabIndex={tab(key)}
            aria-current={p.selected.includes(s.id) || undefined}
            title="Click to find it on the canvas; double-click or Enter opens it"
            onFocus={() => setActive(key)}
            onClick={() => p.onSelect(s)}
            onDoubleClick={() => p.onOpen(s)}
          >
            <Icon name="screen" />
            <span className="ip-outline-name">{title}</span>
            <span className="ip-outline-meta">
              {p.changed?.has(s.id) && <span className="ip-outline-dot" role="img" aria-label="Changed in this session" title="Changed in this session" data-testid="outline-changed" />}
              {count > 0 && (
                <span className="ip-outline-count" data-testid="outline-options">
                  {count} option{count === 1 ? "" : "s"}
                </span>
              )}
              <span data-testid="outline-viewport">{viewportShort(s)}</span>
            </span>
          </button>
        )}
        <span className="ip-outline-actions">
          <button type="button" className="ip-link-btn" tabIndex={tab(key)} aria-label={`Open ${title}`} title="Open it in the editor (Enter)" onClick={() => p.onOpen(s)}>
            Open
          </button>
          <Menu
            align="end"
            aria-label={`Actions for ${title}`}
            trigger={
              <button type="button" className="ip-icon-btn" tabIndex={tab(key)} aria-label={`More actions for ${title}`} title="More actions">
                <Icon name="more" />
              </button>
            }
            items={items}
          />
        </span>
      </li>
    );
  };

  return (
    <aside className="ip-panel ip-panel--left ip-home-outline" aria-label="Screens" data-testid="canvas-outline" style={{ width: prefs.width }}>
      <div className="ip-panel-head">
        <span className="ip-outline-tabs" role="tablist" aria-label="Outline">
          <button type="button" role="tab" aria-selected={view === "screens"} className="ip-outline-tab" data-testid="outline-screens-tab" onClick={() => setView("screens")}>
            Screens
          </button>
          <button type="button" role="tab" aria-selected={view === "flows"} aria-controls="ip-flows-panel" className="ip-outline-tab" data-testid="outline-flows-tab" onClick={() => setView("flows")}>
            Flows
          </button>
          {p.system && (
            <button type="button" role="tab" aria-selected={view === "system"} className="ip-outline-tab" data-testid="outline-system-tab" onClick={() => setView("system")}>
              System
            </button>
          )}
        </span>
        <span className="ip-topbar-spacer" />
        <Menu
          align="end"
          aria-label="Add to the canvas"
          trigger={
            <button type="button" className="ip-icon-btn" aria-label="Add to the canvas" title="Add a screen, all pages, a new screen or a section" data-testid="outline-add">
              <Icon name="plus" />
            </button>
          }
          items={[
            { label: "Screen from a page…", onSelect: afterMenu(() => setAdding(true)) },
            { label: "All pages", onSelect: p.onAddAll, disabled: !p.canAddAll },
            ...(p.onNewScreen ? [{ label: "New screen…", onSelect: afterMenu(p.onNewScreen) }] : []),
            { label: "Section", onSelect: afterMenu(p.onAddSection) },
          ]}
        />
        <button type="button" className="ip-icon-btn" aria-label="Hide screens sidebar" title="Hide screens sidebar ([)" onClick={() => setPrefs({ collapsed: true })}>
          «
        </button>
      </div>
      {adding && (
        <form
          className="ip-outline-add"
          aria-label="Add a screen from a page"
          onSubmit={(e) => {
            e.preventDefault();
            p.onAddScreen();
          }}
        >
          <Select<string> aria-label="Page for the screen" value={p.addRoute} onValueChange={p.onAddRoute} options={p.routeOptions.map((r) => ({ value: r, label: r }))} />
          <ResolutionPicker label="Viewport for the screen" value={resolveSize(p.addViewport) ?? { viewport: "desktop", w: SCREEN_VIEWPORTS[0]!.w, h: SCREEN_VIEWPORTS[0]!.h }} onChange={p.onAddViewport} />
          <button type="submit" className="ip-toggle">
            Add screen
          </button>
          <button type="button" className="ip-icon-btn" aria-label="Close this form" title="Close" onClick={() => setAdding(false)}>
            <Icon name="close" />
          </button>
        </form>
      )}
      {view === "flows" ? (
        <div className="ip-panel-body" role="tabpanel" aria-label="Flows" id="ip-flows-panel" data-testid="flows-panel">
          {p.flows}
        </div>
      ) : view === "system" && p.system ? (
        <div className="ip-panel-body ip-outline-system" data-testid="outline-system">
          {p.system}
        </div>
      ) : (
      <div className="ip-panel-body" ref={body} onKeyDown={onKeyDown}>
        {p.filter}
        <ul className="ip-outline" aria-label="Screens on the canvas" {...(loose.length ? {} : dropProps(null))}>
          {loose.length > 0 && (
            <li className="ip-outline-group" data-testid="outline-loose" {...dropProps(null)}>
              <ul className="ip-outline ip-outline--nested" aria-label="Screens in no section">
                {loose.map(screenRow)}
              </ul>
            </li>
          )}
          {sections.map((sec) => {
            const key = `section:${sec.id}`;
            const open = !closed.has(sec.id);
            const members = doc.screens.filter((s) => sec.screens.includes(s.id));
            const kind = sectionKind(sec);
            return (
              <li key={sec.id} className="ip-outline-group" data-testid="outline-section" data-section={sec.id} data-name={sec.name} data-kind={kind} {...dropProps(sec.id)}>
                <div className="ip-outline-item">
                  <button
                    type="button"
                    className="ip-icon-btn ip-outline-twist"
                    tabIndex={tab(key)}
                    aria-expanded={open}
                    aria-label={`${open ? "Collapse" : "Expand"} ${sec.name}`}
                    onClick={() => toggleSection(sec.id)}
                  >
                    <Icon name={open ? "chevron-down" : "chevron-right"} />
                  </button>
                  {renaming === key ? (
                    <RenameField
                      label="Section name in the sidebar"
                      value={sec.name}
                      onCommit={(v) => {
                        if (v.trim() && v.trim() !== sec.name) p.onRenameSection(sec.id, v);
                        endRename(key);
                      }}
                      onCancel={() => endRename(key)}
                    />
                  ) : (
                    <button
                      type="button"
                      className="ip-outline-row ip-outline-row--section"
                      data-outline-row={key}
                      tabIndex={tab(key)}
                      aria-current={p.selectedSection === sec.id || undefined}
                      title="Click to find the section on the canvas"
                      onFocus={() => setActive(key)}
                      onClick={() => p.onSelectSection(sec.id)}
                      onDoubleClick={() => setRenaming(key)}
                    >
                      {kind !== "pages" && <Icon name={KIND_INFO[kind].icon} />}
                      <span className="ip-outline-name">{sec.name}</span>
                      <span className="ip-outline-meta">{members.length + (sec.components?.length ?? 0) + (sec.scratch?.length ?? 0)}</span>
                    </button>
                  )}
                  <span className="ip-outline-actions">
                    <Menu
                      align="end"
                      aria-label={`Actions for section ${sec.name}`}
                      trigger={
                        <button type="button" className="ip-icon-btn" tabIndex={tab(key)} aria-label={`More actions for section ${sec.name}`} title="More actions">
                          <Icon name="more" />
                        </button>
                      }
                      items={[
                        { label: "Rename", shortcut: "F2", onSelect: afterMenu(() => setRenaming(key)) },
                        { label: "Ungroup (keep what is in it)", onSelect: () => p.onUngroup(sec.id) },
                        { separator: true },
                        { label: members.length || sec.components?.length || sec.scratch?.length ? "Delete with what is in it" : "Delete", danger: true, onSelect: () => p.onDeleteSection(sec.id) },
                      ]}
                    />
                  </span>
                </div>
                {open && members.length > 0 && (
                  <ul className="ip-outline ip-outline--nested" aria-label={`Screens in ${sec.name}`}>
                    {members.map(screenRow)}
                  </ul>
                )}
                {open && !!sec.components?.length && (
                  <ul className="ip-outline ip-outline--nested" aria-label={`Components in ${sec.name}`}>
                    {nodeRows(sec.components)}
                  </ul>
                )}
              </li>
            );
          })}
          {looseNodes.length > 0 && (
            <li className="ip-outline-group" data-testid="outline-group" data-kind="system" data-name="System">
              <div className="ip-outline-label ip-outline-label--group" title={`${KIND_INFO.system.name}: ${KIND_INFO.system.where}`}>
                <span>
                  <Icon name={KIND_INFO.system.icon} /> System <span className="ip-outline-sub">{KIND_INFO.system.where}</span>
                </span>
              </div>
              <ul className="ip-outline ip-outline--nested" aria-label="Components on the canvas">
                {nodeRows(looseNodes.map((c) => c.id))}
              </ul>
            </li>
          )}
        </ul>
        {!!p.missing?.length && (
          <button type="button" className="ip-link-btn ip-outline-more" data-testid="outline-add-more" title={`Add the pages that are not on the canvas yet, each in the section for its path, and tidy the canvas: ${p.missing.slice(0, 8).join(", ")}${p.missing.length > 8 ? "…" : ""}`} onClick={p.onAddMissing}>
            Add {p.missing.length} more
          </button>
        )}
        {!!p.needsExample?.length && (
          <>
            <div className="ip-outline-label">Routes with parameters</div>
            <ul className="ip-outline" aria-label="Routes that need an example">
              {p.needsExample.map((pattern) => {
                const key = `example:${pattern}`;
                return (
                  <li key={pattern} className="ip-outline-item" data-testid="outline-needs-example" data-route={pattern}>
                    {example === pattern ? (
                      <RenameField
                        label={`A real URL for ${pattern}`}
                        value={pattern}
                        icon="screen"
                        valid={(v) => isExampleFor(pattern, v)}
                        onCommit={(v) => {
                          refocus.current = { index: rowEls().length };
                          setExample(null);
                          p.onAddExample(pattern, v.trim());
                        }}
                        onCancel={() => {
                          refocus.current = { key };
                          setExample(null);
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        className="ip-outline-row"
                        data-outline-row={key}
                        tabIndex={tab(key)}
                        title="This route has parameters, so it needs a real URL (for example /invoices/1042) before it can be a screen. Click to type one; the screen goes into the section for its path and the canvas is tidied."
                        onFocus={() => setActive(key)}
                        onClick={() => setExample(pattern)}
                      >
                        <Icon name="screen" />
                        <span className="ip-outline-name">{pattern}</span>
                        <span className="ip-outline-meta">needs an example</span>
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {p.scratch && p.scratch.length > 0 && (
          <>
            <div className="ip-outline-label ip-outline-label--group" data-testid="outline-scratch">
              <span>
                <Icon name={KIND_INFO.scratch.icon} /> Scratch <span className="ip-outline-count">{p.scratch.length}</span>
              </span>
            </div>
            <ul className="ip-outline" aria-label="Scratch">
              {p.scratch.map((x) => (
                <li key={x.id}>
                  <button type="button" className="ip-outline-row ip-outline-row--scratch" onClick={() => p.onFocusScratch?.(x.id)} title="Show it on the canvas">
                    <Icon name={x.kind === "note" ? "sticky" : x.kind === "draft" ? "draft" : x.kind === "sketch" ? "draw" : x.kind === "proposal" ? "component" : "image"} />
                    <span className="ip-outline-name">{x.label}</span>
                    <span className="ip-outline-meta">{x.kind}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      )}
      <div
        className="ip-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize screens sidebar"
        aria-valuenow={prefs.width}
        aria-valuemin={PANEL_MIN}
        aria-valuemax={PANEL_MAX}
        tabIndex={0}
        onPointerDown={onResizeDown}
        onKeyDown={onResizeKey}
      />
    </aside>
  );
}

/** How long after a rename field appears a closing menu may still move focus (ms). */
const RENAME_SETTLE_MS = 120;

/**
 * A row's name as a text field: Enter or leaving it commits, Esc cancels. It takes focus when it
 * appears and once more a moment later, because the menu that opened it gives focus back to its
 * own button as it closes.
 */
function RenameField({ label, value, icon, valid, onCommit, onCancel }: { label: string; value: string; icon?: "screen"; valid?: (v: string) => boolean; onCommit: (v: string) => void; onCancel: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const born = useRef(Date.now());
  /** Enter or Esc already answered: the blur that follows must not answer again. */
  const done = useRef(false);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    const el = input.current;
    el?.focus();
    el?.select();
    // Again once the menu that opened this has closed and returned focus to its button.
    const t = window.setTimeout(() => {
      if (document.activeElement === el) return;
      el?.focus();
      el?.select();
    }, RENAME_SETTLE_MS);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <span className="ip-outline-row ip-outline-rename">
      {icon && <Icon name={icon} />}
      <input
        ref={input}
        aria-label={label}
        aria-invalid={bad || undefined}
        defaultValue={value}
        onChange={(e) => setBad(!!valid && !!e.target.value.trim() && !valid(e.target.value))}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key !== "Enter" && e.key !== "Escape") return;
          e.preventDefault();
          const v = (e.target as HTMLInputElement).value;
          // A value that doesn't fit stays in the field, marked, until it is fixed or Esc.
          if (e.key === "Enter" && valid && !valid(v)) return setBad(true);
          done.current = true;
          if (e.key === "Enter") onCommit(v);
          else onCancel();
        }}
        onBlur={(e) => {
          if (done.current) return;
          // Right after it appeared, the blur is the closing menu taking focus back, not the designer leaving.
          if (Date.now() - born.current < RENAME_SETTLE_MS) return;
          if (valid && !valid(e.target.value)) onCancel();
          else onCommit(e.target.value);
        }}
      />
    </span>
  );
}
