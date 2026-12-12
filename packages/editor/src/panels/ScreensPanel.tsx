/**
 * The Screens panel (master doc › E08 Panels, PN-3; ⌘1), from the doc store's frames: every screen in flow order,
 * then the drafts (screens.ts). Flows are their own tab (⌘2, FlowsPanel.tsx), not a section here (PN-3, founder,
 * 30 Nov); a flow picked there narrows this list to its steps, numbered. Each row shows a thumbnail, the name, and the route, or the problem in danger.
 * "Find a screen" filters the rows and marks the hits; the filters are V3-06's All, Changed, Drafts and Problems, and
 * the rows sit under "In flow order · n" and "Drafts · n".
 * Drafts also lists the sets made in an earlier session under "Earlier explorations" (DX-12, drafts/EarlierExplorations.tsx).
 *
 * A row's click selects its frame and fits it in the canvas's safe area with 64 px clear on every side (V3-06 MO-LS-16),
 * then its ring pulses once; a double-click focuses it, as F does. The rows are a
 * listbox (SY-2): one tab stop, ↑ ↓ Home End move between rows, Enter flies to the row. Simple calls it Pages and
 * shows no routes.
 *
 * Its states (PN-2): skeleton rows while the document loads (shown only after 300 ms, the kit's), "No screens yet"
 * with Add a preview URL when there are none, and a line saying so when the filter or search keeps none.
 */
import { FilterThumb, GlideHover } from "../surfaces/GlideHover.js";
import { useChangedIds } from "../present/changed.js";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Frame } from "../doc.js";
import { useCommands, useDoc, useView, useViewApi } from "../stores.js";
import { flowLinks, stepNumbers } from "../flow/flows.js";
import { useFramesStore } from "../frames/facts.js";
import type { PanelCamera } from "./flights.js";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { PanelStore } from "./store.js";
import { focusTarget } from "./geometry.js";
import { fitFrames, type Insets } from "../camera.js";
import { canvasSafeArea } from "../canvasCamera.js";
import { SearchGlyph } from "./icons.js";
import { canvasSize, PanelHeader } from "./PanelHeader.js";
import { registerMenu } from "../surfaces/menu.js";
import { openMenu } from "../surfaces/Surfaces.js";
import { screenRowItems } from "./screens.js";
import { SHARED_SECTIONS_TITLE, sectionRows, selectSectionOn, type SectionRow } from "./sections.js";
import { onOverlayLink, overlayLink } from "../layers/overlayLink.js";
import type { ViewStore } from "../view.js";
import { EarlierExplorations } from "../drafts/EarlierExplorations.js";
import { filterCounts, groupLabel, markSegments, noRowsText, SCREEN_FILTERS, screenRows, visibleRows, type ScreenFilter, type ScreenRow } from "./screens.js";

const SKELETON = ["58%", "44%", "66%", "50%", "40%"];

/** V3-06 MO-LS-16: a row's click fits its frame with this much clear inside the safe area, on every side. */
export const ROW_FIT_MARGIN = 64;

/** The safe area over the canvas the panel sits on (camera.ts's, read from the chrome), or none off the editor. */
function rowSafeArea(from: Element | null): Insets | null {
  const canvas =
    from?.closest(".ed")?.querySelector<HTMLElement>('[data-testid="editor-canvas"]') ?? document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
  return canvas ? canvasSafeArea(canvas) : null;
}

/** MO-LS-16: the frame's ring pulses once (rail.css `[data-pulse]`); a second click restarts it. */
function pulseRing(id: string): void {
  const el = [...document.querySelectorAll<HTMLElement>(".ed-fr[data-frame]")].find((e) => e.dataset.frame === id);
  if (!el) return;
  el.removeAttribute("data-pulse");
  void el.offsetWidth;
  el.setAttribute("data-pulse", "");
  el.addEventListener("animationend", () => el.removeAttribute("data-pulse"), { once: true });
}
/** Read when the panel is drawn on its own (tests, stories): the filter is then the panel's own state. */
const NO_PANELS = createStore(() => ({ screensFilter: "all" as ScreenFilter }));

export function ScreensPanel({
  title,
  simple,
  width,
  camera,
  onClose,
  panels,
}: {
  title: string;
  simple: boolean;
  width: number;
  camera: PanelCamera;
  onClose: () => void;
  /** Where the filter is kept, so it outlives the panel: Drafts also shows the rejected options on the canvas (RN-8). */
  panels?: PanelStore;
}) {
  const view = useViewApi();
  const { addPreviewUrl, pointAtRoute, bringBackExploration } = useCommands();
  // V3-06 › Empty: "Add a screen" adds one by hand (a route), else points inspa at a URL.
  const addScreen = pointAtRoute ?? addPreviewUrl;
  const frames = useDoc((s) => s.frames);
  const arrows = useDoc((s) => s.arrows);
  const loaded = useDoc((s) => s.loaded);
  const selected = useView((s) => s.selected);
  const flows = useDoc((s) => s.flows);
  const sections = useDoc((s) => s.sections);
  const pickedId = useView((s) => s.flow);
  const picked = flows.find((f) => f.id === pickedId) ?? null;
  const [query, setQuery] = useState("");
  const [localFilter, setLocalFilter] = useState<ScreenFilter>("all");
  const keptFilter = useStore(panels ?? NO_PANELS, (s) => s.screensFilter);
  const filter = panels ? keptFilter : localFilter;
  const setFilter = (f: ScreenFilter) => (panels ? panels.getState().setScreensFilter(f) : setLocalFilter(f));
  const [active, setActive] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const uid = useId();

  const facts = useFramesStore();
  const changedIds = useChangedIds();
  const [factsAt, setFactsAt] = useState(0);
  useEffect(() => facts.subscribe((s, p) => s.frames !== p.frames && setFactsAt((n) => n + 1)), [facts]);
  // Each frame's state count and whether it is an explore draft come from the host's frame facts. Flow order (PN-3):
  // the flows' steps first (they draw no connector), then the links found in the code.
  const rows = useMemo(
    () =>
      screenRows(frames, [...flowLinks(flows), ...arrows], simple, (id) => {
        const f = facts.getState().frames[id];
        return f ? { states: f.states.length, explore: f.kind === "explore", changed: changedIds.has(id) } : null;
      }),
    [frames, flows, arrows, simple, facts, factsAt, changedIds],
  );
  const counts = useMemo(() => filterCounts(rows), [rows]);
  // A picked flow (FR-14) narrows the list to its steps, in step order, each with its number.
  const nums = useMemo(() => stepNumbers(picked), [picked]);
  const flowRows = useMemo(() => (picked ? picked.steps.flatMap((id) => rows.filter((r) => r.frame.id === id)) : rows), [picked, rows]);
  const shown = useMemo(() => visibleRows(flowRows, filter, query), [flowRows, filter, query]);
  // Screens › Shared sections (C07): an HTML/CSS project's partials, under the pages; hidden while a flow or a filter
  // other than All narrows the list. Search narrows them by name too.
  const sectionList = useMemo(() => {
    if (picked || filter !== "all") return [];
    const q = query.trim().toLowerCase();
    return sectionRows(sections, frames).filter((r) => !q || r.section.name.toLowerCase().includes(q));
  }, [sections, frames, picked, filter, query]);
  // The listbox's one tab stop: the row last focused, else the selected one, else the first.
  const stop = shown.find((r) => r.frame.id === active)?.frame.id ?? shown.find((r) => r.frame.id === selected)?.frame.id ?? shown[0]?.frame.id;

  const go = (f: Frame, focus: boolean) => {
    view.getState().select(f.id);
    const { w, h } = canvasSize(list.current);
    const from = list.current;
    if (focus) camera.fly(focusTarget(f, w, h, width));
    // MO-LS-16 fits in the safe area as it is once the selection has landed: selecting can open the inspector, which
    // takes the right of the canvas, so the safe area is read on the next frame, after it has started to open.
    else
      requestAnimationFrame(() => {
        const safe = rowSafeArea(from);
        const m = ROW_FIT_MARGIN;
        camera.fly(
          safe ? fitFrames([f], w, h, { top: safe.top + m, right: safe.right + m, bottom: safe.bottom + m, left: safe.left + m }) : focusTarget(f, w, h, width),
        );
      });
    // V3-06 MO-LS-16: the frame's ring pulses once (scale 1 → 1.01 → 1, its opacity .5 → 1); reduced motion: no pulse.
    if (!view.getState().reducedMotion) pulseRing(f.id);
  };

  // A Shared sections row (C07): go to the section's first page, as a screen row does, and select the section there
  // once the page has drawn it. A second click cancels the first one's wait.
  const selectedSection = useSelectedSection(view);
  const sectionWait = useRef<(() => void) | null>(null);
  useEffect(() => () => sectionWait.current?.(), []);
  const goSection = (r: SectionRow) => {
    if (!r.frame) return;
    sectionWait.current?.();
    go(r.frame, false);
    sectionWait.current = selectSectionOn(view, r.frame.id, r.section);
  };

  // A row's own short menu (E12 SF-3, "rail rows have their own short menus with the same verbs as their buttons"):
  // its context is the frame's id. `go` reads the latest camera through a ref, so the menu is registered once.
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(
    () =>
      registerMenu("rail-row", (id) => {
        const f = frames.find((x) => x.id === id);
        if (!f) return [];
        const sel = view.getState().selection;
        return screenRowItems({
          go: () => goRef.current(f, false),
          focus: () => goRef.current(f, true),
          toggleSelect: () => view.getState().selectMany(sel.includes(f.id) ? sel.filter((x) => x !== f.id) : [...sel, f.id]),
          inSelection: sel.includes(f.id),
        });
      }),
    [view, frames],
  );
  const rowMenu = (f: Frame, x: number, y: number) => openMenu("rail-row", x, y, f.id);

  const focusRow = (i: number) => {
    const opts = list.current?.querySelectorAll<HTMLElement>("[role=option]");
    const el = opts?.[Math.max(0, Math.min(i, opts.length - 1))];
    el?.focus();
  };

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = shown.findIndex((r) => r.frame.id === stop);
    const row = shown[at];
    // Arrows move from the focused option, which may be a shared section's row below the screens (C07).
    const opts = [...(list.current?.querySelectorAll<HTMLElement>("[role=option]") ?? [])];
    const focused = opts.indexOf(document.activeElement as HTMLElement);
    const from = focused >= 0 ? focused : at;
    switch (e.key) {
      case "ArrowDown":
        focusRow(from + 1);
        break;
      case "ArrowUp":
        focusRow(from - 1);
        break;
      case "Home":
        focusRow(0);
        break;
      case "End":
        focusRow(opts.length - 1);
        break;
      case "Enter":
      case " ":
        if (row) go(row.frame, false);
        break;
      case "f":
      case "F":
        // F focuses the row's screen, as the row menu's Focus says (and the canvas's F does for the selection).
        if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !row) return;
        go(row.frame, true);
        break;
      case "ContextMenu":
      case "F10": {
        // The keyboard's way to the row's menu (the menu key, or Shift+F10), at the row's corner.
        if (e.key === "F10" && !e.shiftKey) return;
        const el = list.current?.querySelector<HTMLElement>(`[data-frame-id="${row?.frame.id}"]`);
        const r = el?.getBoundingClientRect();
        if (!row || !r || !rowMenu(row.frame, r.left + 16, r.bottom)) return;
        break;
      }
      default:
        return;
    }
    // Taken here, so the canvas's own keys (arrows, Space to pan) leave it alone.
    e.preventDefault();
  };

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && shown.length) {
      e.preventDefault();
      focusRow(0);
    } else if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
    }
  };

  const screensRows = shown.filter((r) => r.group === "screens");
  const draftRows = shown.filter((r) => r.group === "drafts");
  const groups: { id: ScreenRow["group"]; label: string; rows: ScreenRow[] }[] = [
    {
      id: "screens",
      label: picked ? `${picked.name} · ${picked.steps.length} steps` : groupLabel("screens", screensRows.length, simple),
      rows: screensRows,
    },
    { id: "drafts", label: groupLabel("drafts", draftRows.length, simple), rows: draftRows },
  ];
  const what = simple ? "page" : "screen";

  return (
    <>
      <PanelHeader title={title} count={loaded ? frames.length : undefined} onClose={onClose} />
      <label className="v-search">
        <SearchGlyph />
        <input
          type="text"
          value={query}
          placeholder={`Find a ${what}`}
          aria-label={`Find a ${what}`}
          aria-controls={`${uid}-list`}
          autoComplete="off"
          spellCheck={false}
          data-testid="screens-search"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onSearchKey}
        />
      </label>
      <div className="v-filters" role="group" aria-label="Show">
        <FilterThumb />
        {SCREEN_FILTERS.map((f) => {
          const n = f.id === "all" ? 0 : counts[f.id];
          return (
            <button
              key={f.id}
              type="button"
              className="v-filter"
              aria-pressed={filter === f.id}
              data-testid={`screens-filter-${f.id}`}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
              {n > 0 && ` ${n}`}
            </button>
          );
        })}
      </div>
      {!loaded ? (
        <div className="v-list" role="listbox" aria-label={title} aria-busy="true" id={`${uid}-list`} data-testid="screens-loading">
          {SKELETON.map((w, i) => (
            <div key={i} className="v-li v-li--skel" aria-hidden="true">
              <span className="v-thumb" />
              <span className="v-skel" style={{ ["--v-w" as string]: w }} />
              <span className="v-skel" />
            </div>
          ))}
        </div>
      ) : !frames.length ? (
        <div className="v-list" id={`${uid}-list`}>
          <div className="v-pstate" data-testid="screens-empty">
            <b>{simple ? "No pages yet" : "No screens yet"}</b>
            <span>inspa adds a {what} for each route it finds. Add one by hand, or point it at a URL.</span>
            <button
              type="button"
              className="v-tb v-tb--fill"
              aria-disabled={addScreen ? undefined : "true"}
              title={addScreen ? undefined : "Coming in the new editor"}
              onClick={() => addScreen?.()}
            >
              Add a {what}
            </button>
          </div>
        </div>
      ) : !shown.length ? (
        <div className="v-list" id={`${uid}-list`}>
          <NoRows filter={filter} query={query} simple={simple} />
          {filter === "drafts" && <EarlierExplorations bringBack={bringBackExploration} query={query} />}
        </div>
      ) : (
        <div ref={list} className="v-list" role="listbox" aria-label={title} id={`${uid}-list`} data-testid="screens-list" onKeyDown={onListKey}>
          <GlideHover rows='[data-testid="screens-row"]' />
          {groups.map(
            (g) =>
              g.rows.length > 0 && (
                <div key={g.id} className="ed-pan-group" role="group" aria-labelledby={`${uid}-${g.id}`}>
                  <span className="v-gh" id={`${uid}-${g.id}`}>
                    {g.label}
                  </span>
                  {g.rows.map((r) => (
                    <ScreenOption
                      key={r.frame.id}
                      row={r}
                      query={query}
                      step={nums.get(r.frame.id)}
                      selected={r.frame.id === selected}
                      tabStop={r.frame.id === stop}
                      onFocus={() => setActive(r.frame.id)}
                      onClick={(e) => {
                        // ⇧ or ⌘-click adds the screen to the selection, in the order clicked: "select screens in order, then + New".
                        if (e?.shiftKey || e?.metaKey || e?.ctrlKey) {
                          const cur = view.getState().selection;
                          view.getState().selectMany(cur.includes(r.frame.id) ? cur.filter((x) => x !== r.frame.id) : [...cur, r.frame.id]);
                        } else go(r.frame, false);
                      }}
                      onDoubleClick={() => go(r.frame, true)}
                      onContextMenu={(e) => {
                        if (rowMenu(r.frame, e.clientX, e.clientY)) e.preventDefault();
                      }}
                    />
                  ))}
                </div>
              ),
          )}
          {sectionList.length > 0 && (
            <div className="ed-pan-group" role="group" aria-labelledby={`${uid}-sections`} data-testid="screens-sections">
              <span className="v-gh" id={`${uid}-sections`}>
                {SHARED_SECTIONS_TITLE}
              </span>
              {sectionList.map((r) => (
                <SectionOption key={r.section.file} row={r} query={query} selected={selectedSection === r.section.name} onClick={() => goSection(r)} />
              ))}
            </div>
          )}
          {/* DX-12: sets from an earlier session, brought back in one click (explore drafts are drafts, V3-06). */}
          {filter === "drafts" && <EarlierExplorations bringBack={bringBackExploration} query={query} />}
        </div>
      )}
    </>
  );
}

/** A shared section's row (C07): its diamond, its name and "2 pages" / "6 uses"; the click selects it on its first page. */
function SectionOption({ row, query, selected, onClick }: { row: SectionRow; query: string; selected: boolean; onClick: () => void }) {
  const s = row.section;
  return (
    <div
      role="option"
      className={`v-li ed-sec-row${selected ? " v-li--on" : ""}`}
      aria-selected={selected}
      aria-disabled={row.frame ? undefined : "true"}
      tabIndex={-1}
      title={`<${s.name}> · ${s.file}`}
      data-testid="screens-section"
      data-section={s.name}
      data-frame-id={row.frame?.id}
      onClick={onClick}
      onKeyDown={(e) => {
        // Enter or Space goes to the section's page here; the list's own Enter would go to its tab stop's screen.
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        e.stopPropagation();
        onClick();
      }}
    >
      <span className="ed-sec-dia" aria-hidden="true" />
      <span className="ed-pan-name">
        <Marked text={s.name} query={query} />
      </span>
      <span className="r">{s.label}</span>
    </div>
  );
}

/** The shared section the canvas has selected (C07: its row reads selected), through the overlay's link; else null. */
function useSelectedSection(view: ViewStore): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let off = () => {};
    const follow = () => {
      off();
      const link = overlayLink(view);
      const read = () => setName(link?.store.getState().selection[0]?.section ?? null);
      read();
      off = link ? link.store.subscribe((st, prev) => st.selection !== prev.selection && read()) : () => {};
    };
    follow();
    const unlink = onOverlayLink(view, follow);
    return () => {
      unlink();
      off();
    };
  }, [view]);
  return name;
}

function NoRows({ filter, query, simple }: { filter: ScreenFilter; query: string; simple: boolean }) {
  const t = noRowsText(filter, query, simple);
  return (
    <div className="v-pstate" data-testid="screens-none">
      <b>{t.title}</b>
      {t.body && <span>{t.body}</span>}
    </div>
  );
}

function Marked({ text, query }: { text: string; query: string }) {
  return <>{markSegments(text, query).map((s, i) => (s.hit ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}</>;
}

function ScreenOption({
  row,
  query,
  step,
  selected,
  tabStop,
  onFocus,
  onClick,
  onDoubleClick,
  onContextMenu,
}: {
  row: ScreenRow;
  query: string;
  /** Its number in the picked flow (FR-14). */
  step?: number;
  selected: boolean;
  tabStop: boolean;
  onFocus: () => void;
  onClick: (e?: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const f = row.frame;
  const thumb = `v-thumb${f.draft ? " v-thumb--draft" : ""}${row.problem ? " v-thumb--err" : ""}`;
  return (
    <div
      role="option"
      className={`v-li${selected ? " v-li--on" : ""}`}
      aria-selected={selected}
      tabIndex={tabStop ? 0 : -1}
      title={row.detail ? `${f.name} · ${row.detail}` : f.name}
      data-testid="screens-row"
      data-frame-id={f.id}
      onFocus={onFocus}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
    >
      {step !== undefined ? (
        <span className="d-num ed-step-num" data-testid="screens-step">
          {step}
        </span>
      ) : (
        <span className={thumb} aria-hidden="true" />
      )}
      <span className="ed-pan-name">
        <Marked text={f.name} query={query} />
      </span>
      {row.detail && (
        <span className={row.problem ? "r r--err" : "r"}>
          <Marked text={row.detail} query={query} />
        </span>
      )}
    </div>
  );
}
