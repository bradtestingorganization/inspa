/**
 * Pages, the list the tool bar opens (PagesMenu.tsx): every page on the canvas in the canvas's order, with its picture and its address, and
 * a blue dot on the ones the open design changes. A click picks a page and flies to it (⇧ or ⌘-click adds it to the picked
 * ones); Focus, a double-click or F opens it alone. Under them are the app's pages that are not on the canvas: a click
 * adds one.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent } from "react";
import { fitFrames } from "../camera.js";
import { canvasSafeArea } from "../canvasCamera.js";
import { isPage, useDeletes } from "../deletes/deletes.js";
import { Plus, PrototypeRows } from "../drafts/PrototypePanel.js";
import { compose } from "../composer/compose.js";
import { bare } from "../designs/model.js";
import type { Frame } from "../doc.js";
import { onOverlayLink, overlayLink } from "../layers/overlayLink.js";
import { useFrameCommands } from "../frames/facts.js";
import { NO_SNAPSHOTS, type SnapshotSource } from "../snapshots.js";
import { useCommands, useDoc, useSession, useView, useViewApi } from "../stores.js";
import { RowMenu } from "../surfaces/RowMenu.js";
import type { ViewStore } from "../view.js";
import type { PanelCamera } from "./flights.js";
import { SearchGlyph } from "./icons.js";
import { canvasSize, PanelHeader } from "./PanelHeader.js";
import { onRowKeys } from "./rowKeys.js";
import { detailOf, markSegments, matchesPage, offCanvas } from "./screens.js";
import { SHARED_SECTIONS_TITLE, sectionRows, selectSectionOn, type SectionRow } from "./sections.js";
import "./pages.css";

const SKELETON = ["58%", "44%", "66%", "50%", "40%"];

/** A row's click fits its page with this much clear on every side. */
const FIT_MARGIN = 64;

export function ScreensPanel({ camera, snapshots = NO_SNAPSHOTS }: { camera: PanelCamera; snapshots?: SnapshotSource }) {
  const view = useViewApi();
  const { addPreviewUrl, pointAtRoute, addPages } = useCommands();
  const addPage = pointAtRoute ?? addPreviewUrl;
  const all = useDoc((s) => s.frames);
  // A prototype's steps are listed with it, not as pages.
  const frames = useMemo(() => all.filter((f) => !f.id.startsWith("proto:")), [all]);
  const loaded = useDoc((s) => s.loaded);
  const blank = useDoc((s) => s.pages.blank === true);
  const { missing, names } = useDoc((s) => s.pages);
  const sections = useDoc((s) => s.sections);
  const selection = useView((s) => s.selection);
  const design = useSession((s) => s.designs?.designs.find((d) => d.slug === s.designs?.open));
  const deletes = useDeletes();
  const takeOff = useFrameCommands().remove;
  const [query, setQuery] = useState("");
  const list = useRef<HTMLUListElement>(null);

  const rows = frames.filter((f) => matchesPage(f, query));
  const sectionList = sectionRows(sections, frames).filter((r) => r.section.name.toLowerCase().includes(query.trim().toLowerCase()));
  const off = addPages && loaded ? offCanvas(missing, names, query) : [];
  // The list's one tab stop.
  const stop = (rows.find((f) => selection.includes(f.id)) ?? rows[0])?.id;
  const add = (routes: readonly string[]) => {
    // Its row goes with the click: the keys stay in the list.
    list.current?.querySelector<HTMLElement>("[data-row]")?.focus();
    addPages?.(routes);
  };

  const go = (f: Frame) => {
    const { focusedFrame, select, focusFrame } = view.getState();
    if (focusedFrame) return focusFrame(f.id);
    select(f.id);
    // Picking a page can open the panel on the right: the free canvas is read once it has started to.
    requestAnimationFrame(() => {
      const canvas = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
      if (!canvas) return;
      const { w, h } = canvasSize(list.current);
      const s = canvasSafeArea(canvas);
      camera.fly(fitFrames([f], w, h, { top: s.top + FIT_MARGIN, right: s.right + FIT_MARGIN, bottom: s.bottom + FIT_MARGIN, left: s.left + FIT_MARGIN }));
    });
  };
  const onRow = (f: Frame, e: MouseEvent) => {
    if (!e.shiftKey && !e.metaKey && !e.ctrlKey) return go(f);
    const { selectMany } = view.getState();
    selectMany(selection.includes(f.id) ? selection.filter((id) => id !== f.id) : [...selection, f.id]);
  };

  // A shared section's row: its first page, then the section there once the page has drawn it.
  const section = useSelectedSection(view);
  const wait = useRef<(() => void) | null>(null);
  useEffect(() => () => wait.current?.(), []);
  const goSection = (r: SectionRow) => {
    if (!r.frame) return;
    wait.current?.();
    go(r.frame);
    wait.current = selectSectionOn(view, r.frame.id, r.section);
  };

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      list.current?.querySelector<HTMLElement>("[data-row]")?.focus();
    } else if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
    }
  };

  return (
    <>
      <PanelHeader title="Pages" count={loaded ? frames.length : undefined} />
      <label className="v-search">
        <SearchGlyph />
        <input
          type="text"
          value={query}
          placeholder="Find a page"
          aria-label="Find a page"
          autoComplete="off"
          spellCheck={false}
          data-testid="screens-search"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onSearchKey}
        />
      </label>
      {!loaded ? (
        <div className="v-list" aria-busy="true" data-testid="screens-loading">
          {SKELETON.map((w, i) => (
            <div key={i} className="v-li v-li--skel" aria-hidden="true">
              <span className="v-skel" style={{ ["--v-w" as string]: w }} />
            </div>
          ))}
        </div>
      ) : !rows.length && !sectionList.length && !off.length ? (
        <div className="v-list">
          <div className="v-pstate" data-testid={frames.length ? "screens-none" : "screens-empty"}>
            <b>{frames.length ? `No pages match “${query.trim()}”` : "No pages yet"}</b>
            {!frames.length && (
              <span>{blank ? "Describe your first page in the chat, or start from one on the canvas." : "Inspa shows each page it finds in your app."}</span>
            )}
            {!frames.length && (blank || addPage) && (
              <button type="button" className="v-tb v-tb--fill" onClick={() => (blank ? compose({ where: "app" }) : addPage?.())}>
                {blank ? "Describe a page" : "Add a page"}
              </button>
            )}
          </div>
        </div>
      ) : (
        <ul ref={list} className="pl-list" aria-label="Pages" data-testid="screens-list" onKeyDown={onRowKeys}>
          {rows.map((f) => {
            const on = selection.includes(f.id);
            const { detail, problem } = detailOf(f);
            const changed = !!f.route && !!design?.changedPages.includes(bare(f.route));
            return (
              <li key={f.id} data-on={on ? "" : undefined}>
                <button
                  type="button"
                  className="pl-row"
                  data-row=""
                  aria-current={on ? "true" : undefined}
                  tabIndex={f.id === stop ? 0 : -1}
                  title={`${f.name} · ${detail}`}
                  data-testid="screens-row"
                  data-frame-id={f.id}
                  onClick={(e) => onRow(f, e)}
                  onDoubleClick={() => view.getState().focusFrame(f.id)}
                >
                  <Thumb id={f.id} snapshots={snapshots} />
                  <span className="pl-name">
                    <Marked text={f.name} query={query} />
                  </span>
                </button>
                {on && (
                  <button
                    type="button"
                    className="pl-focus"
                    aria-label={`Focus ${f.name}`}
                    data-testid="screens-focus"
                    onClick={() => view.getState().focusFrame(f.id)}
                  >
                    Focus
                  </button>
                )}
                {changed && <span className="pl-dot" role="img" aria-label="Changed in this design" data-testid="screens-changed" />}
                <span className="pl-route" data-problem={problem ? "" : undefined}>
                  <Marked text={detail} query={query} />
                </span>
                <RowMenu
                  label={`More for ${f.name}`}
                  testId="screens-more"
                  className="ed-more--quiet"
                  items={[
                    { id: "focus", label: "Focus", run: () => view.getState().focusFrame(f.id) },
                    ...(takeOff ? [{ id: "remove", label: "Remove from canvas", run: () => takeOff(f.id) }] : []),
                    ...(deletes && isPage(f)
                      ? [{ id: "delete", label: "Delete page", danger: true, run: (opener: HTMLElement | null) => void deletes.page(f, opener) }]
                      : []),
                  ]}
                />
              </li>
            );
          })}
          {off.length > 0 && (
            <li className="pl-head" data-testid="screens-off">
              Not on the canvas
              {off.length > 1 && (
                <button type="button" className="pl-focus" data-testid="screens-add-all" onClick={() => add(off.map((p) => p.route))}>
                  Add all
                </button>
              )}
            </li>
          )}
          {off.map((p, i) => (
            <li key={p.route} className="pl-off">
              <button
                type="button"
                className="pl-row"
                data-row=""
                tabIndex={!stop && i === 0 ? 0 : -1}
                aria-label={`Add ${p.name}, ${p.route}, to the canvas`}
                title={`Add ${p.name} to the canvas`}
                data-testid="screens-add"
                data-route={p.route}
                onClick={() => add([p.route])}
              >
                <span className="pl-plus">
                  <Plus />
                </span>
                <span className="pl-name">
                  <Marked text={p.name} query={query} />
                </span>
              </button>
              <span className="pl-route">
                <Marked text={p.route} query={query} />
              </span>
            </li>
          ))}
          {sectionList.length > 0 && (
            <li className="pl-head" data-testid="screens-sections">
              {SHARED_SECTIONS_TITLE}
            </li>
          )}
          {sectionList.map((r) => (
            <li key={r.section.file} data-on={section === r.section.name ? "" : undefined}>
              <button
                type="button"
                className="pl-row"
                data-row=""
                tabIndex={-1}
                disabled={!r.frame}
                aria-current={section === r.section.name ? "true" : undefined}
                title={`<${r.section.name}> · ${r.section.file}`}
                data-testid="screens-section"
                data-section={r.section.name}
                data-frame-id={r.frame?.id}
                onClick={() => goSection(r)}
              >
                <span className="ed-sec-dia" aria-hidden="true" />
                <span className="pl-name">
                  <Marked text={r.section.name} query={query} />
                </span>
              </button>
              <span className="pl-route">{r.section.label}</span>
            </li>
          ))}
        </ul>
      )}
      {!blank && frames.length > 0 && (
        <div className="pt-list">
          <button type="button" className="pt-new" data-testid="screens-new" onClick={() => compose({ text: "Add a page for ", where: "app", newChat: true })}>
            <Plus />
            New page
          </button>
        </div>
      )}
      <PrototypeRows />
      <p className="pl-foot">{design ? "A blue dot marks a page this design changes. " : ""}Focus opens one page alone, and the others stop loading.</p>
    </>
  );
}

function Thumb({ id, snapshots }: { id: string; snapshots: SnapshotSource }) {
  const src = useSyncExternalStore(
    (cb) => snapshots.subscribe((x) => x === id && cb()),
    () => snapshots.get(id),
  );
  return <span className="pl-thumb">{src && <img src={src} alt="" draggable={false} />}</span>;
}

function Marked({ text, query }: { text: string; query: string }) {
  return <>{markSegments(text, query).map((s, i) => (s.hit ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>))}</>;
}

/** The shared section selected on the canvas, whose row shows it. */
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
