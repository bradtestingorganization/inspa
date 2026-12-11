/**
 * The Library panel (master doc › E08 Panels, PN-5 to PN-7; ⌘4), three tabs on the same panel frame.
 *
 * - Components (PN-5): every component in the repo by folder (count per folder), each a card with a live preview at its
 *   default props (the app's component harness, when it has one), its variants and "used on N". Click one with an
 *   element selected and it goes inside it; with none selected, select where it goes next (Esc cancels). The host
 *   writes the JSX and its import as one step (`POST /api/insert`). Search matches the name, folder or a prop.
 * - Tokens (PN-6): the repo's tokens by kind, colour light and dark side by side, spacing as a bar, with use counts.
 *   Click one: where it is used, Select on the screen (every use, as one selection), Edit the value (live on the page
 *   until Keep, with the blast radius beside it) and Rename everywhere (previewed, one step). + New adds a token.
 * - Assets (PN-7): the images in the assets folder; click one with an image selected to swap its source; drop files on
 *   the panel to add them; Fonts adds a Google font with its token.
 *
 * Every tab has the panel's empty, loading and error states. A command the host leaves out disables its control.
 */
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { useEffect, useId, useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent } from "react";
import "./library.css";
import { overlayLink } from "../layers/overlayLink.js";
import { useCommands, useDocApi, useSession, useViewApi } from "../stores.js";
import { registerMenu, type MenuItem } from "../surfaces/menu.js";
import { openMenu } from "../surfaces/Surfaces.js";
import type { ElementRef } from "../overlay/selection.js";
import "./commands.js";
import type { LibAsset, LibComponent, LibToken, LibTokenRef, SystemAuditLite } from "./commands.js";
import { useFrameBridge } from "./frameBridge.js";
import { sceneDrop } from "../scene/sceneDrop.js";
import { boxTreeOf, CARD_MIME, frameAt, landingPoint, slotsIn, spotIn, toScreen, type DropSpot } from "./libraryDrag.js";
import { hideNativeDragImage, pulseInserted, startGhost, type Ghost, type GhostHost } from "./libraryGhost.js";
import { createBridge, frameOrigin } from "../overlay/bridge.js";
import { iframeOf } from "../layers/LayersPanel.js";
import type { Frame } from "../doc.js";
import {
  filterComponents,
  componentKey,
  filterTokens,
  groupByFolder,
  groupTokens,
  KIND_LABELS,
  lengthPx,
  resolveValue,
  swatches,
  tokenLabel,
  usageProperties,
  variantLine,
} from "./library.js";
import { PanelHeader } from "./PanelHeader.js";
import { Marked, PanelError, PanelSearch, PanelState, Skeleton, useLoad } from "./PanelParts.js";

type Tab = "components" | "tokens" | "assets";
const TABS: readonly { id: Tab; label: string }[] = [
  { id: "components", label: "Components" },
  { id: "tokens", label: "Tokens" },
  { id: "assets", label: "Assets" },
];

export function LibraryPanel({ title, onClose }: { title: string; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("components");
  return (
    <>
      <PanelHeader title={title} onClose={onClose} />
      <div className="v-filters" role="group" aria-label="Library">
        {TABS.map((t) => (
          <button key={t.id} type="button" className="v-filter" aria-pressed={tab === t.id} data-testid={`library-tab-${t.id}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === "components" ? <ComponentsTab /> : tab === "tokens" ? <TokensTab /> : <AssetsTab />}
    </>
  );
}

/** A line under the list: what the last action did, or why it didn't. */
function Note({ note, kind }: { note: string | null; kind?: "err" }) {
  if (!note) return null;
  return (
    <div className={`ed-lib-note${kind === "err" ? " ed-lib-note--err" : ""}`} role={kind === "err" ? "alert" : "status"} data-testid="library-note">
      {note}
    </div>
  );
}

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ---- Components ----

/** The props a component can't do without (a choice's first value, a number, a placeholder), so a render or an insert never crashes. */
export function cardProps(c: LibComponent): Record<string, string | number> {
  const props: Record<string, string | number> = {};
  for (const p of c.props) {
    if (p.optional || p.default !== undefined || p.name === "children" || /^on[A-Z]/.test(p.name)) continue;
    if (p.values?.length) props[p.name] = p.values[0]!;
    else if (/^\s*number\s*$/.test(p.type)) props[p.name] = 1;
    else if (/string/.test(p.type)) props[p.name] = p.name;
  }
  return props;
}

/** A list type (`Invoice[]`, `readonly Row[]`, `Array<Row>`): a preview gets it empty, so `.map` has something to walk. */
const LIST_TYPE = /^\s*(readonly\s+)?([\w.]+(<[^>]*>)?\[\]|(ReadonlyArray|Array)<.+>)\s*$/;

/**
 * The props a card's preview renders with (#1256: InvoiceTable's preview threw "reading 'map'" on first open): the
 * insert's (cardProps) plus an empty list for each required list prop. `needsData` when a required prop is still
 * missing (an object, say): the card then shows "Needs data" instead of a preview that would throw.
 */
export function previewProps(c: LibComponent): { props: Record<string, string | number | never[]>; needsData: boolean } {
  const props: Record<string, string | number | never[]> = cardProps(c);
  let needsData = false;
  for (const p of c.props) {
    if (p.optional || p.default !== undefined || p.name === "children" || /^on[A-Z]/.test(p.name) || p.name in props) continue;
    if (LIST_TYPE.test(p.type)) props[p.name] = [];
    else needsData = true;
  }
  return { props, needsData };
}

function harnessUrl(appUrl: string | null, c: LibComponent): string | null {
  if (!appUrl) return null;
  const { props, needsData } = previewProps(c);
  if (needsData) return null;
  try {
    const u = new URL("/__inspa/component", new URL(appUrl).origin);
    u.searchParams.set("name", c.name);
    u.searchParams.set("file", c.file);
    u.searchParams.set("single", "1");
    if (Object.keys(props).length) u.searchParams.set("props", JSON.stringify(props));
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * A Library card's short menu (E12 SF-3: "rail rows have their own short menus with the same verbs as their buttons"):
 * the card's click (Insert, ↵) and its i button (Props and variants). An item whose handler this host lacks is left
 * out, never shown disabled.
 */
export function libraryCardItems(h: { insert?: () => void; props?: () => void }): MenuItem[] {
  return [
    { id: "insert", label: "Insert", keys: "↵", run: h.insert },
    { id: "props", label: "Props and variants", run: h.props },
  ];
}

function ComponentsTab() {
  const panels = useCommands().panels;
  const view = useViewApi();
  const appUrl = useSession((s) => s.app.url);
  const { state, reload } = useLoad(panels?.loadComponents);
  const { bridge } = useFrameBridge();
  const [query, setQuery] = useState("");
  const [placing, setPlacing] = useState<LibComponent | null>(null);
  const [note, setNote] = useState<{ text: string; err?: boolean } | null>(null);
  const uid = useId();

  // Insert: with an element selected the component goes inside it; with none, inside the next one picked on the
  // screen. A leaf (an image, a line of text) can't hold it, so it goes after that element instead. Esc cancels.
  const insertInto = (c: LibComponent, el: ElementRef) => {
    const target = el.usage ?? el.src;
    const put = (where: "inside" | "after") => panels!.insertComponent!({ target, where, component: { name: c.name, file: c.file }, props: cardProps(c) });
    put("inside")
      .catch((e: unknown) => (/void|inside|not allowed|can't hold|leaf/i.test(reasonOf(e)) ? put("after") : Promise.reject(e)))
      .then(
        (r) => {
          setNote({ text: r.message || `Added <${c.name}>` });
          bridge?.post({ type: "inspa:select-src", version: PROTOCOL_VERSION, src: r.src });
          const f = doc.getState().frames.find((x) => x.id === el.frameId);
          if (f) void pulseInserted(ghostHost()!, f, r.src);
          selectWhenThere(el.frameId, r.src);
        },
        (e: unknown) => setNote({ text: `Couldn't add <${c.name}>: ${reasonOf(e)}`, err: true }),
      );
  };
  useEffect(() => {
    const link = overlayLink(view);
    if (!placing || !link || !panels?.insertComponent) return;
    const c = placing;
    const off = link.store.subscribe((s, prev) => {
      const el = s.selection[0];
      if (!el || s.selection === prev.selection) return;
      setPlacing(null);
      insertInto(c, el);
    });
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setPlacing(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      off();
      window.removeEventListener("keydown", onKey, true);
    };
  }, [placing, view, panels, bridge]);

  // Drag a card onto a frame: the canvas hears the drop (frames are shielded), and the spot is found in the frame.
  const doc = useDocApi();
  const [detail, setDetail] = useState<LibComponent | null>(null);
  const draggingRef = useRef<LibComponent | null>(null);
  const ghostRef = useRef<Ghost | null>(null);
  const ghostHost = (): GhostHost | null => {
    const canvas = document.querySelector<HTMLElement>(".ed-canvas");
    return canvas
      ? {
          canvas,
          frames: () => doc.getState().frames,
          camera: () => view.getState().camera,
          setCamera: (c) => view.getState().setCamera(c),
          reduced: () => view.getState().reducedMotion,
        }
      : null;
  };
  /** Writes the component at `spot`, then selects the new layer in its frame and pulses its outline once. */
  const commit = (c: LibComponent, spot: DropSpot, frame: Frame) => {
    const put = (where: "before" | "after" | "inside") =>
      panels!.insertComponent!({ target: spot.site, where, component: { name: c.name, file: c.file }, props: cardProps(c) });
    put(spot.where)
      .catch((err: unknown) => (spot.where === "inside" && /void|inside|can't hold|leaf/i.test(reasonOf(err)) ? put("after") : Promise.reject(err)))
      .then(
        (res) => {
          // V3-06 › Keys: the live region says what landed where ("StatusPill placed in InvoiceTable").
          setNote({ text: `${c.name} placed in ${spot.name}` });
          settled(frame, res.src);
        },
        (err: unknown) => setNote({ text: `Couldn't add <${c.name}>: ${reasonOf(err)}`, err: true }),
      );
  };
  /** The insert landed: select the new layer, and pulse its outline. */
  const settled = (frame: Frame, src: string | undefined) => {
    const origin = frame.src ? frameOrigin(frame.src, location.href) : null;
    const host = ghostHost();
    if (!src || !origin || !host) return;
    const b = createBridge(window, () => iframeOf(frame.id)?.contentWindow, origin);
    b.post({ type: "inspa:select-src", version: PROTOCOL_VERSION, src });
    b.close();
    void pulseInserted(host, frame, src);
    // MO-LS-11: the new element's selection ring takes over from the ghost. The canvas's overlay selects it once the
    // frame's boxes (after the hot reload) have it.
    selectWhenThere(frame.id, src);
  };
  const selectWhenThere = (frameId: string, src: string, tries = 40) => {
    const link = overlayLink(view);
    const found = link?.resolve(frameId, src, 0);
    if (found) return link!.store.getState().select(found);
    if (tries > 0) setTimeout(() => selectWhenThere(frameId, src, tries - 1), 250);
  };
  useEffect(() => {
    if (!panels?.insertComponent) return;
    const canvas = document.querySelector<HTMLElement>(".ed-canvas");
    if (!canvas) return;
    // The canvas-level scene takes the drop where no live screen is, and on a drawn frame (which wins over a screen under it).
    const blank = (e: { clientX: number; clientY: number }) => {
      const s = sceneDrop();
      const r = canvas.getBoundingClientRect();
      return !!s && (s.frameUnder(e.clientX, e.clientY) || !frameAt(doc.getState().frames, view.getState().camera, r, e.clientX, e.clientY));
    };
    // The pointer, for the ghost: dragover fires on the document wherever the pointer is (never 0,0 but at the very end).
    const track = (e: DragEvent) => {
      if (!draggingRef.current) return;
      if (e.dataTransfer?.types.includes(CARD_MIME) && (e.clientX || e.clientY))
        ghostRef.current?.move(e.clientX, e.clientY, blank(e), canvas.contains(e.target as Node));
    };
    const over = (e: DragEvent) => {
      if (!draggingRef.current || !e.dataTransfer?.types.includes(CARD_MIME)) return;
      e.preventDefault();
      // Off a screen the cursor says not-allowed (the browser's), and no drop is fired.
      e.dataTransfer.dropEffect = blank(e) || ghostRef.current?.valid(e.clientX, e.clientY) ? "copy" : "none";
    };
    const drop = (e: DragEvent) => {
      const c = draggingRef.current;
      if (!c || !e.dataTransfer?.types.includes(CARD_MIME)) return;
      e.preventDefault();
      if (blank(e)) {
        // A component layer in the scene, with the same settle as any drop.
        ghostRef.current?.land({ x: e.clientX, y: e.clientY });
        ghostRef.current = null;
        sceneDrop()?.put({ name: c.name, props: cardProps(c) }, e.clientX, e.clientY);
        draggingRef.current = null;
        return;
      }
      const r = canvas.getBoundingClientRect();
      const at = frameAt(doc.getState().frames, view.getState().camera, r, e.clientX, e.clientY);
      const lit = ghostRef.current?.spot();
      ghostRef.current?.land();
      ghostRef.current = null;
      draggingRef.current = null;
      if (!at) return setNote({ text: "Drop it on a screen.", err: true });
      // The spot the canvas was showing is the one that lands; the screen is asked again only if it hadn't answered.
      void (lit && lit.frameId === at.frame.id ? Promise.resolve(lit) : spotIn(at.frame, at.x, at.y)).then((spot) => {
        if (!spot) return setNote({ text: "That screen didn't say what is there.", err: true });
        commit(c, spot, at.frame);
      });
    };
    // MO-LS-9 › Interrupted: Esc puts the ghost back on its card and nothing lands.
    const esc = (e: globalThis.KeyboardEvent) => {
      if (!draggingRef.current || e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      ghostRef.current?.end();
      ghostRef.current = null;
      draggingRef.current = null;
    };
    window.addEventListener("keydown", esc, true);
    document.addEventListener("dragover", track, true);
    canvas.addEventListener("dragover", over);
    canvas.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("keydown", esc, true);
      document.removeEventListener("dragover", track, true);
      canvas.removeEventListener("dragover", over);
      canvas.removeEventListener("drop", drop);
    };
  }, [panels, doc, view]);

  // V3-06 › Keys, Library drag's keyboard path: Enter on a card enters placing (`library-placing`): the slots of the
  // selected element (else of the selected screen, else the screen at the canvas's middle) show as the insertion line;
  // ↑ ↓ (or ← →) pick a slot, Enter drops it there (the ghost flies from the card), Esc cancels.
  const [keyPlace, setKeyPlace] = useState<{ c: LibComponent; frame: Frame; slots: DropSpot[]; i: number; card: HTMLElement } | null>(null);
  const placeByKey = async (c: LibComponent, card: HTMLElement) => {
    setNote(null);
    setPlacing(null);
    const host = ghostHost();
    const sel = overlayLink(view)?.store.getState().selection[0];
    const frames = doc.getState().frames;
    const centre = host?.canvas.getBoundingClientRect();
    const frame =
      (sel && frames.find((f) => f.id === sel.frameId)) ||
      frames.find((f) => f.id === view.getState().selected && !f.draft && f.src) ||
      (centre ? frameAt(frames, view.getState().camera, centre, centre.left + centre.width / 2, centre.top + centre.height / 2)?.frame : undefined);
    if (!frame || !host) return setNote({ text: "Select a screen first, then pick where the component goes.", err: true });
    const tree = await boxTreeOf(frame);
    const slots = tree ? slotsIn(tree, frame.id, sel ? (sel.usage ?? sel.src) : null) : [];
    if (!slots.length) return setNote({ text: "That screen didn't say what is there.", err: true });
    setKeyPlace({ c, frame, slots, i: 0, card });
  };
  useEffect(() => {
    const host = ghostHost();
    if (!keyPlace || !host) return;
    const { c, frame, slots, i, card } = keyPlace;
    const slot = slots[i]!;
    // The slot, drawn as a drag draws it: the 2 px line (or the marker in an empty container).
    const lay = document.createElement("div");
    lay.className = "ed-ld";
    lay.setAttribute("aria-hidden", "true");
    lay.dataset.testid = "library-slot";
    const mark = document.createElement("div");
    mark.className = slot.line ? "ed-ld-line" : "ed-ld-mark";
    mark.setAttribute("data-on", "");
    lay.appendChild(mark);
    const cam = view.getState().camera;
    const r = host.canvas.getBoundingClientRect();
    const at = slot.line ?? { x: slot.marker!.x, y: slot.marker!.y, w: 0, h: 0 };
    const p = toScreen(frame, cam, r, at.x, at.y);
    mark.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
    if (slot.line) {
      mark.style.width = `${Math.max(2, slot.line.w * cam.zoom)}px`;
      mark.style.height = `${Math.max(2, slot.line.h * cam.zoom)}px`;
    }
    document.body.appendChild(lay);
    const onKey = (e: globalThis.KeyboardEvent) => {
      const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
      if (!step && e.key !== "Enter" && e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (step) return setKeyPlace((k) => (k ? { ...k, i: (k.i + step + k.slots.length) % k.slots.length } : k));
      setKeyPlace(null);
      if (e.key === "Escape") return;
      const cr = card.getBoundingClientRect();
      const land = landingPoint(slot);
      startGhost(host, card, { x: cr.left + cr.width / 2, y: cr.top + cr.height / 2 }).land(
        toScreen(frame, view.getState().camera, host.canvas.getBoundingClientRect(), land.x, land.y),
      );
      commit(c, slot, frame);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      lay.remove();
    };
  }, [keyPlace, view]);

  const pick = (c: LibComponent) => {
    setNote(null);
    const sel = overlayLink(view)?.store.getState().selection[0];
    if (sel) return insertInto(c, sel);
    if (!bridge) return setNote({ text: "Select a screen first, then pick where the component goes.", err: true });
    setPlacing((p) => (p?.name === c.name && p.file === c.file ? null : c));
  };

  // The card menu reads the latest components and handlers when it opens, so it is registered once per tab.
  const cardItems = useRef<(key: string) => MenuItem[]>(() => []);
  cardItems.current = (key) => {
    if (state.status !== "ready") return [];
    const c = state.data.components.find((x) => `${x.file}#${x.name}` === key);
    if (!c) return [];
    return libraryCardItems({
      insert: panels?.insertComponent ? () => pick(c) : undefined,
      props: () => setDetail((d) => (d === c ? null : c)),
    });
  };
  useEffect(() => registerMenu("library-card", (key) => cardItems.current(String(key))), []);

  if (state.status === "none")
    return <PanelState title="Library isn't available here" body="This project can't list its components yet." testid="library-none" />;
  if (state.status === "loading") return <Skeleton label="Components" thumb={false} />;
  if (state.status === "error") return <PanelError title="Couldn't read your components" message={state.message} onRetry={reload} />;
  const { components, harness } = state.data;
  const shown = filterComponents(components, query);
  const groups = groupByFolder(shown);
  return (
    <>
      <PanelSearch value={query} onChange={setQuery} label="Find a component" testid="library-search" />
      {!components.length ? (
        <PanelState title="No components yet" body="Only components that live in this repo show here." testid="library-empty" />
      ) : !shown.length ? (
        <PanelState title={`No components match "${query.trim()}"`} testid="library-none-match" />
      ) : (
        <div className="v-list" id={`${uid}-list`} data-testid="library-components">
          {groups.map((g) => (
            <div key={g.folder} className="ed-pan-group" role="group" aria-label={g.folder}>
              <span className="v-gh">
                {g.folder || "src"}
                <span className="r">{g.components.length}</span>
              </span>
              <div className="v-lib">
                {g.components.map((c) => {
                  const url = harness ? harnessUrl(appUrl, c) : null;
                  const needsData = harness && !!appUrl && previewProps(c).needsData;
                  const on = placing?.name === c.name && placing.file === c.file;
                  const line = variantLine(c);
                  return (
                    <div key={`${c.file}#${c.name}`} className="ed-lib-cell">
                      <button
                        type="button"
                        className={`v-libc${on ? " v-libc--lift" : ""}`}
                        aria-pressed={on}
                        title={c.description ?? `${c.name}, ${c.file}:${c.line}`}
                        data-testid="library-card"
                        data-name={c.name}
                        draggable={!!panels?.insertComponent}
                        onDragStart={(e) => {
                          e.dataTransfer.setData(CARD_MIME, JSON.stringify({ name: c.name, file: c.file }));
                          e.dataTransfer.setData("text/plain", `<${c.name} />`);
                          e.dataTransfer.effectAllowed = "copy";
                          hideNativeDragImage(e.nativeEvent);
                          const host = ghostHost();
                          ghostRef.current = host ? startGhost(host, e.currentTarget, { x: e.clientX, y: e.clientY }) : null;
                          draggingRef.current = c;
                        }}
                        onDragEnd={() => {
                          // A drag that didn't land (Esc, or dropped off the canvas): the ghost flies back to its card.
                          ghostRef.current?.end();
                          ghostRef.current = null;
                          draggingRef.current = null;
                        }}
                        disabled={!panels?.insertComponent}
                        onClick={() => pick(c)}
                        onContextMenu={(e) => {
                          if (openMenu("library-card", e.clientX, e.clientY, `${c.file}#${c.name}`)) e.preventDefault();
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && panels?.insertComponent) {
                            e.preventDefault();
                            return void placeByKey(c, e.currentTarget);
                          }
                          // The keyboard's way to the card's menu (the menu key, or Shift+F10), at the card's corner.
                          if (e.key !== "ContextMenu" && !(e.key === "F10" && e.shiftKey)) return;
                          const r = e.currentTarget.getBoundingClientRect();
                          if (openMenu("library-card", r.left + 16, r.bottom, `${c.file}#${c.name}`)) e.preventDefault();
                        }}
                      >
                        <span className="pv" aria-hidden="true">
                          {url && <iframe src={url} title="" loading="lazy" tabIndex={-1} className="ed-lib-pv" />}
                          {needsData && (
                            <span className="ed-lib-nodata" data-testid="library-needs-data">
                              Needs data
                            </span>
                          )}
                        </span>
                        <b>
                          <Marked text={c.name} query={query} />
                        </b>
                        <small>{[line, c.uses ? `used on ${c.uses}` : ""].filter(Boolean).join(" · ") || g.folder}</small>
                      </button>
                      <button
                        type="button"
                        className="ed-lib-info"
                        aria-label={`About ${c.name}`}
                        aria-pressed={detail === c}
                        title="Props and variants"
                        data-testid="library-info"
                        onClick={() => setDetail(detail === c ? null : c)}
                      >
                        i
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
      {detail && <ComponentDetail component={detail} all={components} onNote={(text, err) => setNote({ text, ...(err ? { err } : {}) })} />}
      {keyPlace ? (
        <div className="ed-lib-note" role="status" data-testid="library-placing" data-slot={keyPlace.i}>
          Placing &lt;{keyPlace.c.name}&gt; in {keyPlace.slots[keyPlace.i]!.name}: arrows pick the slot, Enter places it, Esc cancels.
        </div>
      ) : placing ? (
        <div className="ed-lib-note" role="status" data-testid="library-placing">
          Pick the element &lt;{placing.name}&gt; goes in on the screen. Esc cancels.
        </div>
      ) : (
        <Note note={note?.text ?? null} kind={note?.err ? "err" : undefined} />
      )}
      {!placing && !keyPlace && !note && (
        <p className="ed-lib-hint">Select an element, then click a component to add it inside. Only components that live in this repo.</p>
      )}
    </>
  );
}

/** A component's props, and Add variant: a new value for a union prop, started from an existing one. */
function ComponentDetail({
  component: c,
  all,
  onNote,
}: {
  component: LibComponent;
  all: readonly LibComponent[];
  onNote: (text: string, err?: boolean) => void;
}) {
  const addVariant = useCommands().panels?.addVariant;
  const unions = c.props.filter((p) => p.values && p.values.length > 1);
  const [prop, setProp] = useState(unions[0]?.name ?? "");
  const [name, setName] = useState("");
  const [look, setLook] = useState("");
  const [busy, setBusy] = useState(false);
  const chosen = unions.find((p) => p.name === prop) ?? unions[0];
  const problem = !name.trim()
    ? "Give the new variant a name"
    : !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(name.trim())
      ? "Letters, digits, - or _, starting with a letter"
      : chosen?.values?.includes(name.trim())
        ? `There already is a "${name.trim()}" variant`
        : !look.trim()
          ? "Describe how it should look"
          : null;
  return (
    <div className="ed-lib-detail" data-testid="library-detail">
      <p className="ed-lib-line">
        <b>{c.name}</b> · {c.file}:{c.line}
        {c.uses ? ` · used on ${c.uses}` : ""}
      </p>
      <ul className="ed-lib-refs">
        {c.props.slice(0, 8).map((p) => (
          <li key={p.name} title={p.type}>
            {p.name}
            {p.optional ? "?" : ""}: {p.values?.length ? p.values.join(" | ") : p.type}
          </li>
        ))}
      </ul>
      {addVariant && chosen && (
        <>
          <div className="ed-lib-form">
            <select aria-label="Prop" value={chosen.name} onChange={(e) => setProp(e.target.value)}>
              {unions.map((p) => (
                <option key={p.name}>{p.name}</option>
              ))}
            </select>
            <input aria-label="New variant" placeholder="New value" value={name} onChange={(e) => setName(e.target.value)} data-testid="library-variant-name" />
          </div>
          <div className="ed-lib-form">
            <input aria-label="How it should look" placeholder="How it should look" value={look} onChange={(e) => setLook(e.target.value)} />
            <button
              type="button"
              className="v-tb v-tb--sm v-tb--fill"
              disabled={busy || !!problem}
              title={problem ?? undefined}
              data-testid="library-variant-add"
              onClick={() => {
                setBusy(true);
                addVariant({
                  component: componentKey(c, all),
                  prop: chosen.name,
                  value: name.trim(),
                  base: chosen.default ?? chosen.values![0]!,
                  description: look.trim(),
                })
                  .then(
                    (r) => {
                      onNote(r.message);
                      setName("");
                      setLook("");
                    },
                    (e: unknown) => onNote(`Add variant failed: ${reasonOf(e)}`, true),
                  )
                  .finally(() => setBusy(false));
              }}
            >
              Add variant
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ---- Tokens ----

/** How many lines and files a token's uses are in: the blast radius of changing it. */
function reach(refs: readonly LibTokenRef[]): string {
  const uses = refs.filter((r) => !r.definition);
  const files = new Set(uses.map((r) => r.file)).size;
  return `${uses.length} ${uses.length === 1 ? "use" : "uses"} in ${files} ${files === 1 ? "file" : "files"}`;
}

const editable = (t: LibToken) => t.file !== "tailwind" && !t.file.endsWith(".json");

function TokensTab() {
  const panels = useCommands().panels;
  const tokens = useLoad(panels?.loadTokens);
  const audit = useLoad<SystemAuditLite | null>(panels?.loadAudit ? () => panels.loadAudit!().catch(() => null) : undefined);
  const { bridge } = useFrameBridge();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState<{ text: string; err?: boolean } | null>(null);

  // Outlines of the open token's uses on the screen, taken off when it closes.
  useEffect(() => {
    if (!open || !bridge || tokens.state.status !== "ready") return;
    const t = tokens.state.data.tokens.find((x) => x.name === open);
    if (!t) return;
    bridge.post({ type: "inspa:token-usage", version: PROTOCOL_VERSION, name: t.name, value: t.value, properties: usageProperties(t) });
    return () => {
      bridge.post({ type: "inspa:token-usage", version: PROTOCOL_VERSION, name: null });
      bridge.post({ type: "inspa:token-preview", version: PROTOCOL_VERSION, name: open, value: null });
    };
  }, [open, bridge, tokens.state]);

  const changed = () => {
    tokens.reload();
    audit.reload();
  };

  if (tokens.state.status === "none")
    return <PanelState title="Tokens aren't available here" body="This project can't list its tokens yet." testid="library-tokens-none" />;
  if (tokens.state.status === "loading") return <Skeleton label="Tokens" thumb={false} />;
  if (tokens.state.status === "error") return <PanelError title="Tokens didn't load" message={tokens.state.message} onRetry={tokens.reload} />;
  const all = tokens.state.data.tokens;
  const uses = audit.state.status === "ready" ? audit.state.data?.uses : undefined;
  const shown = filterTokens(all, query);
  return (
    <>
      <PanelSearch value={query} onChange={setQuery} label="Find a token" testid="library-token-search" />
      {panels?.addToken && (
        <div className="v-filters">
          <button type="button" className="v-filter" aria-pressed={adding} data-testid="library-token-new" onClick={() => setAdding((a) => !a)}>
            + New token
          </button>
        </div>
      )}
      {adding && (
        <NewToken
          onAdd={async (name, value) => {
            try {
              await panels!.addToken!({ name, value });
              setAdding(false);
              setNote({ text: `Added ${name}` });
              changed();
            } catch (e) {
              setNote({ text: reasonOf(e), err: true });
            }
          }}
        />
      )}
      {!all.length ? (
        <PanelState
          title="No tokens yet"
          body="inspa reads the Tailwind theme, CSS variables or a tokens file. Add one with + New token."
          testid="library-tokens-empty"
        />
      ) : !shown.length ? (
        <PanelState title={`No tokens match "${query.trim()}"`} />
      ) : (
        <div className="v-list" data-testid="library-tokens">
          {groupTokens(shown).map((g) => (
            <div key={g.kind} className="ed-pan-group" role="group" aria-label={KIND_LABELS[g.kind]}>
              <span className="v-gh">
                {KIND_LABELS[g.kind]}
                {g.kind === "color" && <span className="r">light · dark</span>}
              </span>
              {g.tokens.map((t) => (
                <TokenRow
                  key={t.name}
                  token={t}
                  all={all}
                  uses={uses?.[t.name]?.n ?? null}
                  query={query}
                  open={open === t.name}
                  onToggle={() => setOpen(open === t.name ? null : t.name)}
                  bridge={bridge}
                  onChanged={(text, err) => {
                    setNote({ text, ...(err ? { err } : {}) });
                    if (!err) changed();
                  }}
                />
              ))}
            </div>
          ))}
        </div>
      )}
      <Note note={note?.text ?? null} kind={note?.err ? "err" : undefined} />
    </>
  );
}

function NewToken({ onAdd }: { onAdd: (name: string, value: string) => void }) {
  const [name, setName] = useState("--");
  const [value, setValue] = useState("");
  const ok = /^--[\w-]+$/.test(name) && value.trim().length > 0;
  const submit = () => ok && onAdd(name, value.trim());
  const onKey = (e: KeyboardEvent) => e.key === "Enter" && submit();
  return (
    <div className="ed-lib-form" data-testid="library-token-form">
      <input aria-label="Token name" value={name} spellCheck={false} onChange={(e) => setName(e.target.value)} onKeyDown={onKey} />
      <input
        aria-label="Token value"
        value={value}
        placeholder="A colour, or a size like 12px"
        spellCheck={false}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={onKey}
      />
      <button type="button" className="v-tb v-tb--sm v-tb--fill" disabled={!ok} onClick={submit}>
        Add
      </button>
    </div>
  );
}

function TokenRow({
  token,
  all,
  uses,
  query,
  open,
  onToggle,
  bridge,
  onChanged,
}: {
  token: LibToken;
  all: readonly LibToken[];
  uses: number | null;
  query: string;
  open: boolean;
  onToggle: () => void;
  bridge: ReturnType<typeof useFrameBridge>["bridge"];
  onChanged: (text: string, err?: boolean) => void;
}) {
  const sw = swatches(token, all);
  const resolved = resolveValue(token.value, all) ?? token.value;
  const px = lengthPx(resolved);
  const label = tokenLabel(token.name);
  const right = uses !== null ? `${uses} ${uses === 1 ? "use" : "uses"}` : sw ? "" : resolved;
  const spacing = px !== null && /space|spacing|gap|pad|margin|inset|gutter/.test(token.name);
  return (
    <>
      <button
        type="button"
        className={spacing ? "v-sp" : sw ? "v-tok" : "v-li"}
        aria-expanded={open}
        title={`${token.name}: ${token.value}`}
        data-testid="library-token"
        data-name={token.name}
        onClick={onToggle}
      >
        <span className={sw || spacing ? "n" : "ed-pan-name"}>
          <Marked text={label} query={query} />
        </span>
        {sw ? (
          <>
            <i style={{ ["--v-c" as string]: sw.light }} />
            <i style={{ ["--v-c" as string]: sw.dark }} />
          </>
        ) : spacing ? (
          <i style={{ ["--v-w" as string]: `${Math.min(px!, 64)}px` }} />
        ) : null}
        <span className={sw || spacing ? "v" : "r"}>{spacing ? `${px}px` : right}</span>
      </button>
      {open && <TokenDetail token={token} bridge={bridge} onChanged={onChanged} />}
    </>
  );
}

function TokenDetail({
  token,
  bridge,
  onChanged,
}: {
  token: LibToken;
  bridge: ReturnType<typeof useFrameBridge>["bridge"];
  onChanged: (text: string, err?: boolean) => void;
}) {
  const panels = useCommands().panels;
  const refs = useLoad<{ refs: LibTokenRef[]; truncated: boolean }>(panels?.tokenRefs ? () => panels.tokenRefs!(token.name) : undefined);
  // Modes: a token that a theme overrides has a value per mode (base, dark, ...), each edited on its own.
  const modes = ["base", ...Object.keys(token.themes ?? {})];
  const [mode, setMode] = useState("base");
  const current = mode === "base" ? token.value : (token.themes?.[mode] ?? token.value);
  const [value, setValue] = useState(token.value);
  const [rename, setRename] = useState(token.name);
  const [plan, setPlan] = useState<string | null>(null);
  const [matched, setMatched] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const canEdit = editable(token) && !!panels?.setTokenValue;
  const radius = refs.state.status === "ready" ? reach(refs.state.data.refs) : null;

  useEffect(() => {
    if (!bridge) return;
    return bridge.onMessage((m) => {
      if (m.type === "inspa:token-usage-result" && m.name === token.name) setMatched(m.count);
    });
  }, [bridge, token.name]);

  const preview = (v: string) => {
    setValue(v);
    bridge?.post({ type: "inspa:token-preview", version: PROTOCOL_VERSION, name: token.name, value: v.trim() && v !== current ? v : null });
  };
  const run = async (what: () => Promise<void>, done: string) => {
    setBusy(true);
    try {
      await what();
      onChanged(done);
    } catch (e) {
      onChanged(reasonOf(e), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ed-lib-detail" data-testid="library-token-detail">
      <p className="ed-lib-line">
        {refs.state.status === "loading"
          ? "Looking for uses…"
          : refs.state.status === "error"
            ? refs.state.message
            : (radius ?? "Where it is used isn't known here.")}
        {refs.state.status === "ready" && refs.state.data.truncated && " or more"}
      </p>
      {refs.state.status === "ready" && refs.state.data.refs.filter((r) => !r.definition).length > 0 && (
        <ul className="ed-lib-refs">
          {refs.state.data.refs
            .filter((r) => !r.definition)
            .slice(0, 5)
            .map((r) => (
              <li key={`${r.file}:${r.line}`} title={r.text}>
                {r.file}:{r.line}
              </li>
            ))}
        </ul>
      )}
      <div className="ed-lib-actions">
        <button
          type="button"
          className="v-tb v-tb--sm"
          disabled={!bridge}
          title={bridge ? undefined : "Select a screen first"}
          data-testid="library-token-select"
          onClick={() =>
            bridge?.post({
              type: "inspa:token-usage",
              version: PROTOCOL_VERSION,
              name: token.name,
              value: token.value,
              properties: usageProperties(token),
              select: true,
            })
          }
        >
          {matched !== null ? `Select ${matched} on this screen` : "Select every use"}
        </button>
      </div>
      {canEdit && (
        <div className="ed-lib-form">
          {modes.length > 1 && (
            <select
              aria-label="Mode"
              value={mode}
              data-testid="library-token-mode"
              onChange={(e) => {
                setMode(e.target.value);
                setValue(e.target.value === "base" ? token.value : (token.themes?.[e.target.value] ?? token.value));
              }}
            >
              {modes.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          )}
          <input
            aria-label={`Value of ${token.name}`}
            value={value}
            spellCheck={false}
            onChange={(e) => preview(e.target.value)}
            data-testid="library-token-value"
          />
          <button
            type="button"
            className="v-tb v-tb--sm v-tb--fill"
            disabled={busy || !value.trim() || value === current}
            title={radius ? `Changes ${radius}` : undefined}
            data-testid="library-token-keep"
            onClick={() =>
              run(
                () => panels!.setTokenValue!(token.name, value.trim(), modes.length > 1 ? mode : undefined),
                `${token.name}${modes.length > 1 ? ` (${mode})` : ""} is now ${value.trim()}`,
              )
            }
          >
            Keep{radius ? ` · ${radius}` : ""}
          </button>
        </div>
      )}
      {editable(token) && panels?.planTokenRename && panels.renameToken && (
        <div className="ed-lib-form">
          <input
            aria-label="New name"
            value={rename}
            spellCheck={false}
            onChange={(e) => {
              setRename(e.target.value);
              setPlan(null);
            }}
            data-testid="library-token-rename"
          />
          {plan === null ? (
            <button
              type="button"
              className="v-tb v-tb--sm"
              disabled={busy || rename === token.name || !/^--[\w-]+$/.test(rename)}
              onClick={() =>
                run(async () => {
                  const p = await panels.planTokenRename!(token.name, rename);
                  if (p.truncated) throw new Error("Too many places to rename in one step.");
                  setPlan(`${p.changes.length} lines in ${p.files.length} ${p.files.length === 1 ? "file" : "files"}`);
                }, "")
              }
            >
              Rename…
            </button>
          ) : (
            <button
              type="button"
              className="v-tb v-tb--sm v-tb--fill"
              disabled={busy}
              data-testid="library-token-rename-go"
              onClick={() => run(() => panels.renameToken!(token.name, rename), `Renamed ${token.name} to ${rename}`)}
            >
              Rename everywhere · {plan}
            </button>
          )}
        </div>
      )}
      {!editable(token) && <p className="ed-lib-line">Its value lives in {token.file === "tailwind" ? "the Tailwind theme" : token.file}, edit it there.</p>}
    </div>
  );
}

// ---- Assets ----

function AssetsTab() {
  const panels = useCommands().panels;
  const view = useViewApi();
  const { state, reload } = useLoad(panels?.loadAssets);
  const [over, setOver] = useState(false);
  const [note, setNote] = useState<{ text: string; err?: boolean } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const add = async (files: File[]) => {
    if (!panels?.addAsset || !files.length) return;
    try {
      for (const f of files) await panels.addAsset(f);
      setNote({ text: files.length === 1 ? `Added ${files[0]!.name}` : `Added ${files.length} files` });
      reload();
    } catch (e) {
      setNote({ text: reasonOf(e), err: true });
    }
  };
  const drop = (e: ReactDragEvent) => {
    e.preventDefault();
    setOver(false);
    void add([...e.dataTransfer.files]);
  };
  const use = (a: LibAsset) => {
    // The selected image takes it as its source.
    const sel = overlayLink(view)?.store.getState().selection ?? [];
    const img = sel.length === 1 && sel[0]!.name === "img" ? sel[0]! : null;
    if (!img || !panels?.replaceImage) return setNote({ text: "Select an image on a screen, then pick the file that replaces it.", err: true });
    panels.replaceImage(img.usage ?? img.src, a.path).then(
      (r) => setNote({ text: r.message || `Swapped the image for ${a.name}` }),
      (e: unknown) => setNote({ text: `Couldn't swap the image: ${reasonOf(e)}`, err: true }),
    );
  };

  if (state.status === "none")
    return <PanelState title="Assets aren't available here" body="This project can't list its images yet." testid="library-assets-none" />;
  if (state.status === "loading") return <Skeleton label="Assets" thumb={false} />;
  if (state.status === "error") return <PanelError title="Assets didn't load" message={state.message} onRetry={reload} />;
  return (
    <>
      <div
        className={`v-list${over ? " v-list--drop" : ""}`}
        data-testid="library-assets"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            setOver(true);
          }
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
      >
        <span className="v-gh">
          {state.data.folder || "public/images"}
          <span className="r">{state.data.assets.length}</span>
        </span>
        {state.data.assets.length ? (
          <div className="v-assets">
            {state.data.assets.map((a) => (
              <button key={a.path} type="button" title={`${a.name}, ${a.path}`} aria-label={a.name} data-testid="library-asset" onClick={() => use(a)}>
                <img src={a.url} alt="" loading="lazy" />
              </button>
            ))}
          </div>
        ) : (
          <div className="v-pstate" data-testid="library-assets-empty">
            <b>No images yet</b>
            <span>Drop files here to add them to the project.</span>
          </div>
        )}
        {panels?.addAsset && (
          <div className="ed-lib-actions">
            <button type="button" className="v-tb v-tb--sm" onClick={() => input.current?.click()}>
              Add a file
            </button>
            <input
              ref={input}
              type="file"
              accept="image/svg+xml,image/png,image/jpeg,image/webp"
              multiple
              hidden
              onChange={(e) => void add([...(e.target.files ?? [])]).then(() => (e.target.value = ""))}
            />
          </div>
        )}
        {panels?.searchFonts && <Fonts onNote={(text, err) => setNote({ text, ...(err ? { err } : {}) })} />}
      </div>
      <Note note={note?.text ?? null} kind={note?.err ? "err" : undefined} />
    </>
  );
}

function Fonts({ onNote }: { onNote: (text: string, err?: boolean) => void }) {
  const panels = useCommands().panels!;
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Array<{ family: string; category: string }>>([]);
  useEffect(() => {
    if (!q.trim()) return setFound([]);
    let live = true;
    const t = setTimeout(
      () =>
        panels.searchFonts!(q.trim()).then(
          (f) => live && setFound(f.slice(0, 6)),
          () => live && setFound([]),
        ),
      200,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, panels]);
  return (
    <>
      <span className="v-gh">Fonts</span>
      <label className="v-search">
        <input
          type="text"
          value={q}
          placeholder="Add a font"
          aria-label="Add a font"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setQ(e.target.value)}
          data-testid="library-font-search"
        />
      </label>
      {found.map((f) => (
        <div key={f.family} className="v-li" data-testid="library-font">
          <span className="ed-pan-name">{f.family}</span>
          <span className="r">
            {panels.addFont && (
              <button
                type="button"
                className="v-tb v-tb--sm"
                onClick={() =>
                  panels.addFont!(f.family, f.category).then(
                    (r) => onNote(`Added ${f.family} as ${r.token}`),
                    (e: unknown) => onNote(reasonOf(e), true),
                  )
                }
              >
                Add
              </button>
            )}
          </span>
        </div>
      ))}
    </>
  );
}
