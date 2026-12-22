/**
 * Inspa overlay client. Runs inside the user's app (dev server or preview
 * build) and is injected by the Vite plugin; never in a normal production build.
 *
 * - Hover: 1px dashed accent outline + label `<Component> path:line` around the
 *   nearest element stamped with `data-inspa-src`.
 * - Click: selects (solid outline, stays until Esc / another click / clear)
 *   and posts `inspa:select` to `window.parent`. The app's own click
 *   handlers don't run while select mode is on.
 * - Alt+ArrowUp (or `inspa:navigate`, the Inspa UI's Select parent on its
 *   element bar) selects the nearest stamped ancestor; Alt+ArrowDown walks back to the child it came
 *   from. Each step posts a normal `inspa:select`.
 * - Select mode is controlled by the parent with `inspa:mode`. Holding Alt
 *   (Option on macOS) turns it on temporarily, so it also works when the app
 *   is opened directly, outside the Inspa UI.
 * - Comment mode (`inspa:mode` with `mode: "comment"`, used by Inspa
 *   Cloud reviewers): a click posts `inspa:pin` with the element's anchor
 *   instead of selecting it. Pins go only to the origin that sent
 *   `inspa:hello`; none are sent before that.
 *
 * - Design mode (#190, `inspa:mode` with `mode: "design"`): clicks select
 *   as in edit mode, and the selection gets handles: resize corners/edges,
 *   padding knobs inside and margin knobs outside each side, and dragging
 *   the element itself among the children of a flex/grid parent. Drags snap
 *   to the app's `--space-*` scale (Shift: free, off-system; Alt: all sides),
 *   preview with inline styles, and post `inspa:style-preview` /
 *   `inspa:reorder-preview` when they end. Geometry: ./design.ts.
 *   Reorder (#340): ⌘/Ctrl+Alt+↑/↓ (edit and design modes) moves the selection
 *   among its siblings the same way; list items (same source line) post
 *   `list: true` and aren't previewed; `inspa:clear-order` drops `order`.
 * - Full-screen variants (#187): `inspa:highlight` outlines the element the
 *   designer selected in the main app (without selecting it),
 *   `inspa:get-view` answers with the URL and scroll, `inspa:goto` scrolls.
 *
 * - Hot reload: the selection is re-found after Vite HMR or a full reload of
 *   the frame (see "Keeping the selection" in ./protocol.ts), or reported lost.
 *
 * The overlay is a fixed, `pointer-events: none` layer appended to <html>, so
 * it never changes the app's layout. Message shapes: ./protocol.ts.
 *
 * How this file is put together (./features.ts): `installOverlay()` owns the selection,
 * the mode, the hover / select outlines, the event listeners and the order things are
 * drawn in. Everything else is a feature module (./features/*.ts and the older
 * ./design-mode.ts, ./text-edit.ts, ./force-theme.ts, ./eyedropper.ts, ./presence.ts,
 * ./stress.ts, ./check.ts) that owns its state, its DOM and the messages it answers, and gets the
 * shared `OverlayContext` (./context.ts). Incoming messages go through one dispatch
 * table built from the features' `onMessage` maps. A new feature is a new file under
 * ./features/ plus one line in ./features/index.ts, not more code here.
 *
 * Layers (#235): after `inspa:get-tree` the overlay sends `inspa:tree`
 * (./layers.ts) to that origin and again after DOM changes; `inspa:select-node`
 * selects a tree node and `inspa:hover-node` outlines one like a hover.
 *
 * Measure (#280): with a selection, holding Alt while hovering another element
 * draws redlines (distances, labelled with spacing tokens or "off-scale") and
 * hovering a padding/gap region labels its token; `inspa:measure` reports
 * it. `inspa:grid` shows a layout grid / baseline overlay. Math: ./measure.ts.
 *
 * Style inspector (#189): posts `inspa:computed-style` just before each
 * `inspa:select`, and previews the parent's `inspa:style-preview` with a
 * temporary attribute + injected `!important` rule (never the app's inline
 * style) until an empty preview or `inspa:discard-preview`.
 *
 * Accessibility (#281): posts `inspa:a11y` (./a11y.ts) for the primary
 * selection just before its `inspa:computed-style`, again on
 * `inspa:get-a11y`, and with each `inspa:styles` answer.
 * `inspa:focus-order` numbers the page's focusable elements in tab order.
 * Tokens (#356): `inspa:token-usage` outlines every element whose computed style
 * resolves to a token (./tokenUsage.ts) and answers `inspa:token-usage-result`;
 * `select: true` makes them one multi-selection.
 * Select matching (#445): `inspa:select-matching` selects every element matching the
 * primary (./matching.ts) as one multi-selection; its `inspa:select` carries `matching`.
 *
 * States (#265): `inspa:force-state` forces hover / focus-visible / active /
 * disabled on the selection by copying the app's matching pseudo-class rules
 * onto a `data-inspa-force` attribute (./states.ts); `null` clears it.
 *
 * Themes (#289): `inspa:themes` reports the app's theme mechanisms
 * (./theme.ts); `inspa:force-theme` forces one (attribute/class on
 * `<html>`/`<body>`, `prefers-color-scheme` rules rewritten in place); `null`
 * puts the system theme back.
 *
 * Eyedropper (#382): `inspa:eyedropper` turns pick mode on/off; while on, every
 * pointer event and Esc go to ./eyedropper.ts first (hover → colours, click → pick).
 *
 * Stress test (#428): `inspa:stress` applies the stress modes (./stress.ts: long
 * text, RTL, 200% text, empty text, long words; DOM only, restored exactly when off)
 * and answers `inspa:stress-result` with the broken elements; `inspa:stress-select`
 * selects one. Inline text editing doesn't start while a text mode is on.
 */
import { hideViteErrorOverlay } from "./vite-overlay.js";
import { createCheckOverlay } from "./check.js";
import type { OverlayContext } from "./context.js";
import {
  CHIP_FADE_MS,
  CHIP_LABEL,
  COMPONENT_ACCENT,
  COMPONENT_ATTRIBUTE,
  MOTION_CSS,
  OVERLAY_ATTRIBUTE,
  SELCHIP_ABOVE,
  SELCHIP_HEIGHT,
  SELECTION_STORAGE_KEY,
  SRC_ATTRIBUTE,
  USAGE_ATTRIBUTE,
  USAGE_OF_ATTRIBUTE,
} from "./constants.js";
import { KIT_CSS } from "./kit-css.js";
import { createSheet } from "./sheets.js";
import { describeElement, findStamped, labelOf, selectMessage, labelPosition, labelText, pinAnchor, stampedAncestor, toRect } from "./element.js";
import { pointedElement, pointedTarget } from "./pointed.js";
import { createEyedropper } from "./eyedropper.js";
import { type FeatureInstaller, type OverlayFeature, createDispatch } from "./features.js";
import { installA11y } from "./features/a11y.js";
import { installAudit } from "./features/audit.js";
import { installEdits } from "./features/edits.js";
import { installFind } from "./features/find.js";
import { installHighlight } from "./features/highlight.js";
import * as featureInstallers from "./features/index.js";
import { installInsert } from "./features/insert.js";
import { installLayers } from "./features/layers.js";
import { installMeasure } from "./features/measure.js";
import { installNotes } from "./features/notes.js";
import { installRoutes } from "./features/routes.js";
import { installSourceLookup } from "./features/runtime-source.js";
import { installSelectionColours } from "./features/selection-colours.js";
import { installReorderRoom } from "./features/reorder-room.js";
import { installStylePreview } from "./features/style-preview.js";
import { installTokens } from "./features/tokens.js";
import { createDesignMode } from "./design-mode.js";
import { createForceTheme } from "./force-theme.js";
import { installStyleSync } from "./style-sync.js";
import { createTextEdit } from "./text-edit.js";
import {
  MAX_SELECTION,
  type OverlayMode,
  type OverlayToUiMessage,
  PRESENT_QUERY,
  PROTOCOL_VERSION,
  type PinMessage,
  type SelectMessage,
  forwardsKey,
  isPeekKey,
  isWheelKey,
  isInspaMessage,
  modeOf,
  parseDataStates,
  presentForwardsKey,
} from "./protocol.js";
import { type RequestStates, installRequestStates } from "./requests.js";
import { type SelectionKey, currentPeers, refindSelection, sameFingerprint, sameStamp, selectionKey } from "./selection-key.js";
import { createPresence } from "./presence.js";
import { baseRule, matchingRules, offeredStates } from "./states.js";
import { installStress } from "./stress.js";
import { readComputedStyle } from "./styles.js";

export * from "./constants.js";
export * from "./element.js";
export * from "./selection-key.js";
export * from "./styles.js";

export interface OverlayOptions {
  window?: Window;
  /**
   * Where messages go. Default `window.parent` (which is `window` itself when not framed).
   * `targetOrigin` is set for messages that must only reach one origin (`inspa:pin`).
   */
  post?: (message: OverlayToUiMessage, targetOrigin?: string) => void;
  /** Initial mode (`true` = `edit`). Default off: the parent turns it on with `inspa:mode`. */
  mode?: boolean | OverlayMode;
  /** Where the selection is kept across full reloads. Default `window.sessionStorage`; null disables. */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  /** After a full reload, how long to wait for the app to render the selected element. Default 6000 ms (#1058: slow under load). */
  restoreTimeoutMs?: number;
  /**
   * After a hot reload, how long the selected element may stay missing before it is reported lost
   * (#1058): HMR can pass through in-between DOM states (a module swapped, React re-rendering),
   * and under load those can outlast `settleMs`. Every DOM change in that window re-checks. Default 1500 ms; 0 = at once.
   */
  lostGraceMs?: number;
  /** Forced request states (#307): how to reload the page so it fetches its data again. Default `location.reload()`. */
  reload?: () => void;
  /** Quiet period after DOM changes before re-finding the selection. Default 30 ms. */
  settleMs?: number;
}

export interface OverlayHandle {
  /** `true` = `edit`, `false` = `off`. */
  setMode(mode: boolean | OverlayMode): void;
  /** True unless the mode is `off`. */
  readonly mode: boolean;
  readonly overlayMode: OverlayMode;
  /** Origin that said `inspa:hello` (pins go only there), or null before that. */
  readonly parentOrigin: string | null;
  readonly selected: Element | null;
  /** Multi-select (#257): every selected element, oldest first; the primary (`selected`) is last. */
  readonly selection: Element[];
  readonly hovered: Element | null;
  select(el: Element | null): void;
  /** Multi-select (#257): add `el` to the selection (it becomes the primary), or remove it if selected. */
  toggle(el: Element): void;
  /** Select the nearest stamped ancestor of the selection. Returns false (and does nothing) at the root. */
  selectParent(): boolean;
  /** Return to the child the last `selectParent` came from. Returns false when there is none. */
  selectChild(): boolean;
  /** The element outlined by `inspa:highlight` (#187), or null. */
  readonly highlighted: Element | null;
  /** The elements `inspa:mark-edits` outlined (#272), in document order. */
  readonly edited: Element[];
  destroy(): void;
}

/** A mutation that adds, removes or rewrites a `<style>` / `<link>` (the app's styles changed). */
function touchesStyles(r: MutationRecord): boolean {
  const isStyle = (n: Node | null | undefined) => !!n && (n.nodeName === "STYLE" || n.nodeName === "LINK");
  return isStyle(r.target) || [...Array.from(r.addedNodes ?? []), ...Array.from(r.removedNodes ?? [])].some(isStyle);
}

/** The UI messages a presenting overlay (#331) still answers: theme, navigation and the view. */
const PRESENT_MESSAGES: ReadonlySet<string> = new Set(["inspa:force-theme", "inspa:route-go", "inspa:get-view", "inspa:request-hold"]);

const BLOCKED_EVENTS = ["click", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "auxclick", "contextmenu"] as const;

/** Install the overlay into a window. Idempotent: a second call returns the existing handle. */
export function installOverlay(options: OverlayOptions = {}): OverlayHandle {
  const win = options.window ?? window;
  const existing = (win as unknown as { __INSPA_OVERLAY__?: OverlayHandle }).__INSPA_OVERLAY__;
  if (existing) return existing;
  const doc = win.document;
  const post =
    options.post ??
    ((msg: OverlayToUiMessage, targetOrigin?: string) => {
      // The parent's origin isn't known in advance (local UI, or Inspa Cloud);
      // these messages only carry source locations the parent already has.
      // Pins carry page text, so they name the hello origin (see onMessage).
      win.parent.postMessage(msg, targetOrigin ?? "*");
    });

  const toMode = (m: boolean | OverlayMode | undefined): OverlayMode => (m === true ? "edit" : m === false || m === undefined ? "off" : m);
  let current: OverlayMode = toMode(options.mode);
  const modeFromParent = () => current !== "off";
  let parentOrigin: string | null = null;
  let altHeld = false;
  /** Last pointer position (viewport px), for token hover and the wheel. */
  let pointer: { x: number; y: number } | null = null;
  let hovered: Element | null = null;
  /** When the pointer moved onto a new element and its outline isn't placed yet (speed budget, #742). */
  let hoverSince: number | null = null;
  let selected: Element | null = null;
  /** Multi-select (#257): the other selected elements, oldest first, each with its key for hot reload. */
  let extras: Array<{ el: Element; key: SelectionKey }> = [];
  /** One outline + label per extra, made on demand. */
  const extraBoxes: Array<{ box: HTMLDivElement; label: HTMLDivElement }> = [];
  /** Counts `inspa:select` posts, so a hot-reload check posts at most one. */
  let selectPosts = 0;
  /** Children we walked up from with selectParent, innermost first popped last. */
  let trail: Element[] = [];
  let frame = 0;
  /** Key of the current selection, or of the one waiting to be restored after a reload. */
  let key: SelectionKey | null = null;
  /** True while restoring a selection from storage after a full reload. */
  let restoring = false;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let restoreTimer: ReturnType<typeof setTimeout> | undefined;
  /** Pending `lost()` after a hot reload left the selected element missing (#1058). */
  let lostTimer: ReturnType<typeof setTimeout> | undefined;
  const settleMs = options.settleMs ?? 30;
  // The kit's sheet and the tokens it reads, scoped to the layer: the app's origin cannot read the editor's sheets.
  // Adopted as constructable sheets, so a strict CSP style-src cannot drop them; a <style> in the layer otherwise
  // (./sheets.ts). Up here, like the observer below, because render() re-adopts them.
  const sheets = [createSheet(win, doc, "kit", KIT_CSS), createSheet(win, doc, "motion", MOTION_CSS)];
  const sheetNodes = sheets.flatMap((sh) => (sh.node ? [sh.node] : []));
  // #768: declared up here so a synchronous render() during install can already use it.
  const SelectionMO = (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver;
  const selectionObserver = typeof SelectionMO === "function" ? new SelectionMO(() => scheduleHoverRefresh()) : null;
  let watchedSelection: Element[] = [];
  const lostGraceMs = options.lostGraceMs ?? 1500;
  const storage = (() => {
    if (options.storage !== undefined) return options.storage;
    try {
      return win.sessionStorage ?? null;
    } catch {
      return null; // sandboxed frame or blocked storage
    }
  })();
  const pathname = () => String(win.location?.pathname ?? "");
  /** Present mode (#331): every Inspa tool is off and no overlay element is in the page. */
  let presenting = (() => {
    try {
      return new URLSearchParams(String(win.location?.search ?? "")).get(PRESENT_QUERY) === "1";
    } catch {
      return false;
    }
  })();

  // ── Inline text editing (#236): ./text-edit.ts ──
  const te = createTextEdit({
    win,
    doc,
    post,
    parentOrigin: () => parentOrigin,
    selected: () => selected,
    textLocked: () => stress.textLocked,
    cancelDrag: () => dm.cancelDrag(),
    focusSelf,
    schedule,
  });

  const layer = doc.createElement("div");
  layer.setAttribute(OVERLAY_ATTRIBUTE, "");
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;margin:0;padding:0;border:0;background:none;overflow:visible;";
  /** What the feature modules share with this closure (./context.ts); the state stays here. */
  const ctx: OverlayContext = {
    win,
    doc,
    layer,
    post,
    schedule,
    get mode() {
      return current;
    },
    get parentOrigin() {
      return parentOrigin;
    },
    get selected() {
      return selected;
    },
    get extras() {
      return extras.map((x) => x.el);
    },
    get hovered() {
      return hovered;
    },
    get altHeld() {
      return altHeld;
    },
    get pointer() {
      return pointer;
    },
    get presenting() {
      return presenting;
    },
    get stampsPending() {
      return source.pending();
    },
    select,
    toggle,
    selectAll,
    setHovered,
    postComputed,
    focusSelf,
    makeBox,
    makeLabel,
    place,
    perfMark,
  };
  /** The self-contained features (./features/index.ts), filled in once everything they may call exists. */
  // Where the stamps come from (#1420): the build plugin's, or the runtime lookup this installs when there are none. ./features/runtime-source.ts
  const source = installSourceLookup(ctx);
  const installed: OverlayFeature[] = [source];
  // Pages (#264) and the view (#187, #272): ./features/routes.ts
  const routes = installRoutes(ctx);
  const hoverBox = makeBox("dashed");
  const hoverLabel = makeLabel();
  // The canvas kit (#63, @inspa/kit/canvas.css): the selection is a 1.5 px --sel stroke with four 7 px white handles
  // (the master doc's "Blue is you"), its component's name on a chip riding with the box; hover is 1 px dashed.
  const selectBox = makeBox("solid");
  const selectLabel = makeLabel();
  const selectChip = doc.createElement("div");
  selectChip.setAttribute(OVERLAY_ATTRIBUTE, "selchip");
  selectChip.className = "k-selchip";
  selectChip.style.cssText = "left:0;top:0;display:none;";
  // The designer's selection from the main app, outlined inside a variant (#187): ./features/highlight.ts
  const highlight = installHighlight(ctx);
  // Select by source, instances or matching (#210, #338, #445): ./features/find.ts
  const finds = installFind(ctx);
  // Layers (#235): ./features/layers.ts. Accessibility (#281): ./features/a11y.ts
  const tree = installLayers(ctx);
  const a11y = installA11y(ctx);
  layer.append(...sheetNodes, hoverBox, selectBox, highlight.box, hoverLabel, selectLabel, selectChip, highlight.label);
  // Tokens (#356 where used, #423 preview): ./features/tokens.ts. Style-inspector previews (#189): ./features/style-preview.ts
  const tokens = installTokens(ctx);
  const stylePreviews = installStylePreview(ctx);
  // OV-8: the editor's reorder drag makes room among the frame's own elements: ./features/reorder-room.ts
  const room = installReorderRoom(ctx);
  // Edit marks (#272): ./features/edits.ts. Designer notes (#299) and saved review threads (#941): ./features/notes.ts
  const edits = installEdits(ctx);
  const notes = installNotes(ctx);
  // Design mode (#190) handles, drags and reorder: ./design-mode.ts
  const dm = createDesignMode({
    win,
    doc,
    layer,
    post,
    makeLabel,
    mode: () => current,
    selected: () => selected,
    setHovered,
    schedule,
    dropInspectorPreviews: () => {
      stylePreviews.dropAll();
      room.reset();
    },
    typing: () => !!te.editing,
  });
  // Insert from the Library (#339): ./features/insert.ts
  const insert = installInsert(ctx);
  // Measure and the layout grid (#280): ./features/measure.ts
  const measure = installMeasure(ctx, { dragging: () => !!dm.drag, editingText: () => !!te.editing });
  if (!presenting) (doc.documentElement ?? doc.body).appendChild(layer);
  // Stress test (#428): preview-only text / direction / size stress, see ./stress.ts.
  const stress = installStress({
    win,
    doc,
    post: (msg) => post(msg),
    select: (el) => {
      try {
        el.scrollIntoView({ block: "center", inline: "nearest" });
      } catch {
        // no layout (a test DOM)
      }
      select(el);
    },
    cancelText: () => te.cancelText(),
  });
  // Eyedropper (#382): pick mode gets every pointer event (and Esc) first; see ./eyedropper.ts.
  const dropper = createEyedropper({
    doc,
    layer,
    post: (msg) => post(msg),
    findStamped,
    describe: (el) => {
      const src = el.getAttribute(SRC_ATTRIBUTE) ?? "";
      const component = el.getAttribute(COMPONENT_ATTRIBUTE) ?? "";
      const usage = el.getAttribute(USAGE_ATTRIBUTE) ?? undefined;
      return { src, component, ...(usage ? { usage } : {}), tag: el.tagName.toLowerCase(), label: labelOf(el) };
    },
    styleOf: (el) => win.getComputedStyle(el),
    focus: () => focusSelf(),
  });

  // Design check on the live screen (#1376): outlines and tags for the UI's findings; see ./check.ts.
  // A tag's hover previews its fix with the Inspector's preview sheet (./features/style-preview.ts); what
  // the Inspector was previewing on that element comes back when the pointer leaves, and an audit held
  // back meanwhile (./features/audit.ts) runs then.
  const designCheck = createCheckOverlay({
    doc,
    win,
    layer,
    post: (msg) => post(msg),
    preview: (t) => {
      stylePreviews.previewFix(t);
      if (!t) audit.resume();
    },
  });

  // Presence (#739): post the pointer to Cloud and draw other people's cursors; see ./presence.ts.
  const presence = createPresence({ doc, win, layer, post: (msg, origin) => post(msg, origin), findStamped });

  function makeBox(style: "dashed" | "solid"): HTMLDivElement {
    const box = doc.createElement("div");
    box.setAttribute(OVERLAY_ATTRIBUTE, style === "dashed" ? "hover" : "select");
    // The kit draws them (#63): hover `.k-hover`, 1 px dashed; selected `.k-sel`, 1.5 px solid with its four handles.
    box.className = style === "dashed" ? "k-hover" : "k-sel";
    if (style === "solid") for (let i = 0; i < 4; i++) box.appendChild(doc.createElement("i"));
    box.style.cssText = "position:absolute;left:0;top:0;display:none;box-sizing:border-box;pointer-events:none;";
    return box;
  }

  function makeLabel(): HTMLDivElement {
    const label = doc.createElement("div");
    label.setAttribute(OVERLAY_ATTRIBUTE, "label");
    // The hover tag in the Inspa UI's bar style: white, rounded, a soft shadow; the component's name in purple, its file muted.
    label.style.cssText = `position:absolute;display:none;pointer-events:none;background:#fff;color:#5c5c5c;font:500 11px/16px ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;padding:2px 8px;border-radius:6px;box-shadow:0 0 0 1px rgba(0,0,0,.07),0 6px 20px rgba(0,0,0,.10);white-space:nowrap;max-width:90vw;overflow:hidden;text-overflow:ellipsis;`;
    return label;
  }

  const active = () => modeFromParent() || altHeld;

  /** The selection chip's name (#63): the component's, the used component's, or the tag. */
  function chipName(el: Element): string {
    return el.getAttribute(USAGE_OF_ATTRIBUTE) || el.getAttribute(COMPONENT_ATTRIBUTE) || el.tagName.toLowerCase();
  }

  /**
   * Put the selection chip just above `rect`'s top-left handle, inside the viewport: its top SELCHIP_ABOVE px above the
   * box (the master doc's DS-Canvas and C04: 20 px tall, 4 px clear of the box, on the handle), just inside the box's
   * top edge when there is no room above. Placed with a transform so it rides with the box when one selection follows
   * another (`data-glide`). Its size is read only when its text changes. The editor's element bar keeps clear of the
   * SELCHIP_ABOVE px above the selection (packages/ui/src/elementBarModel.ts OVERLAY_CLEARANCE.above).
   */
  function placeChip(el: Element | null, rect: DOMRect | null) {
    if (!el || !rect) {
      selectChip.style.display = "none";
      return;
    }
    const name = chipName(el);
    selectChip.style.display = "";
    if (selectChip.dataset.text !== name) {
      selectChip.dataset.text = name;
      setChipLabel(name);
      selectChip.dataset.width = String(selectChip.getBoundingClientRect().width || 0);
    }
    const vw = win.innerWidth || doc.documentElement?.clientWidth || Infinity;
    const vh = win.innerHeight || doc.documentElement?.clientHeight || Infinity;
    const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max));
    const left = clamp(rect.left, vw - (Number(selectChip.dataset.width) || 0));
    const above = rect.top - SELCHIP_ABOVE;
    const top = clamp(above >= 0 ? above : Math.max(0, rect.top) + 2, vh - SELCHIP_HEIGHT);
    selectChip.style.transform = `translate(${left}px, ${top}px)`;
  }

  let chipFadeTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * The chip's name (#76, docs/polish.md's Selection chip row): while one selection follows another (`data-glide`) the
   * label crossfades in CHIP_FADE_MS, linear (MOTION_CSS); otherwise, and from nothing selected, it changes at once.
   * The chip's width is the new name's at once: the old label is drawn absolute over it while it fades out. A change
   * mid-fade drops the older label at once, so the fade never blocks the next selection.
   */
  function setChipLabel(name: string) {
    if (chipFadeTimer) clearTimeout(chipFadeTimer);
    chipFadeTimer = undefined;
    const prev = selectChip.querySelector<HTMLElement>(`[${OVERLAY_ATTRIBUTE}="${CHIP_LABEL}"]:not([data-out])`);
    const next = doc.createElement("span");
    next.setAttribute(OVERLAY_ATTRIBUTE, CHIP_LABEL);
    next.textContent = name;
    if (!prev || !selectChip.hasAttribute("data-glide")) {
      selectChip.replaceChildren(next);
      return;
    }
    for (const old of Array.from(selectChip.querySelectorAll("[data-out]"))) old.remove();
    next.setAttribute("data-fade", "");
    prev.setAttribute("data-out", "");
    prev.setAttribute("aria-hidden", "true");
    selectChip.insertBefore(next, prev);
    chipFadeTimer = setTimeout(() => {
      chipFadeTimer = undefined;
      prev.remove();
    }, CHIP_FADE_MS);
  }

  /** The tag's text, the same as before (`<Name> file:line`), with the name in purple and the rest muted. */
  function setLabel(label: HTMLDivElement, text: string) {
    if (label.dataset.text === text) return;
    label.dataset.text = text;
    const m = /^(<[^>]+>|[^,]+, used in)(.*)$/.exec(text);
    label.textContent = "";
    if (!m) {
      label.textContent = text;
      return;
    }
    const name = doc.createElement("span");
    name.style.cssText = `color:${COMPONENT_ACCENT};font-weight:600;`;
    name.textContent = m[1]!;
    label.append(name, doc.createTextNode(m[2]!));
  }

  /**
   * Put `box` (and `label`, unless `labelled` is false) on `el`. `rect` is el's box when the caller read it already
   * (perf: render() reads every outline's box first and writes after, so one frame lays out the page once, not once per
   * outline).
   */
  function place(box: HTMLDivElement, label: HTMLDivElement, el: Element | null, rect?: DOMRect | null, labelled = true) {
    if (!el || !el.isConnected) {
      box.style.display = "none";
      label.style.display = "none";
      return;
    }
    const r = rect ?? el.getBoundingClientRect();
    box.style.display = "block";
    // Placed with a transform, not left/top, so the outline can glide without re-layout (#744).
    box.style.transform = `translate(${r.left}px, ${r.top}px)`;
    box.style.width = `${r.width}px`;
    box.style.height = `${r.height}px`;
    if (!labelled) {
      // A hidden label is never measured (measuring it forced a layout every frame).
      label.style.display = "none";
      return;
    }
    setLabel(label, labelOf(el));
    label.style.display = "block";
    // Measure after showing it; fall back to the label's line height when layout gives 0.
    const size = label.getBoundingClientRect();
    const pos = labelPosition(
      r,
      { width: size.width || 0, height: size.height || 18 },
      {
        width: win.innerWidth || doc.documentElement?.clientWidth || Infinity,
        height: win.innerHeight || doc.documentElement?.clientHeight || Infinity,
      },
    );
    label.style.left = `${pos.left}px`;
    label.style.top = `${pos.top}px`;
  }

  function render() {
    frame = 0;
    // An app that sets document.adoptedStyleSheets outright would drop the kit: put it back.
    for (const sh of sheets) sh.ensure();
    insert.render();
    dropper.render();
    highlight.refresh();
    const treeHover = tree.hover;
    const fromTree = treeHover && treeHover.isConnected && treeHover !== selected ? treeHover : null;
    // "Blue is you, the spark is the agent" (#63): an element a feature holds (the agent comet, ./features/glint.ts)
    // wears no blue, neither the selection's box and chip nor the hover's, until the feature lets go.
    const blue = (el: Element | null | undefined): Element | null => (el && !installed.some((f) => f.holds?.(el)) ? el : null);
    const hoverEl = blue(fromTree ?? (active() && hovered !== selected ? hovered : null));
    // In the editor's frames (mode off) the canvas draws the selection: a second outline here would lag behind it.
    const drawn = win.parent === win || current !== "off";
    const selectEl = drawn ? blue(selected) : null;
    const extraEls = extras.map((x) => (drawn ? blue(x.el) : null));
    // Reads first, then writes (perf): every outline's box is read before any outline moves.
    const rectOf = (el: Element | null | undefined) => (el && el.isConnected ? el.getBoundingClientRect() : null);
    const hoverRect = rectOf(hoverEl);
    const selectRect = rectOf(selectEl);
    const extraRects = extraEls.map(rectOf);
    place(selectBox, selectLabel, selectEl, selectRect, false);
    // OV-9 (master doc › E06): no handles while typing in place; the outline stays.
    const typing = !!te.editing;
    for (const b of [selectBox, ...extraBoxes.map((x) => x.box)]) {
      if (b.hasAttribute("data-typing") === typing) continue;
      b.toggleAttribute("data-typing", typing);
      for (const knob of Array.from(b.children) as HTMLElement[]) knob.style.display = typing ? "none" : "";
    }
    placeChip(selectEl && selectEl.isConnected ? selectEl : null, selectRect);
    extraBoxes.forEach((b, i) => place(b.box, b.label, extraEls[i] ?? null, extraRects[i], false));
    place(hoverBox, hoverLabel, hoverEl, hoverRect);
    if (hoverSince !== null) {
      // Speed budget (#742): pointer event → hover outline placed in this frame.
      try {
        performance.measure("inspa:hover", { start: hoverSince, end: performance.now() });
      } catch {
        // no User Timing API
      }
      hoverSince = null;
    }
    // The selection carries no hover tag: its name is on the kit's chip (placeChip) and the Inspa UI's element bar.
    watchSelection();
    // Boxes for extras that had none yet (placed above for the ones that did).
    while (extraBoxes.length < extras.length) {
      const box = makeBox("solid");
      const label = makeLabel();
      layer.append(box, label);
      const i = extraBoxes.length;
      extraBoxes.push({ box, label });
      place(box, label, extraEls[i] ?? null, extraRects[i], false);
    }
    highlight.render();
    tokens.render();
    designCheck.render();
    edits.render();
    notes.render();
    presence.render();
    routes.postViewIfChanged();
    dm.render();
    measure.render();
    a11y.render();
    for (const feature of installed) feature.render?.();
  }

  /** One multi-selection of `els` (at most `MAX_SELECTION`): Find instances (#338) and the Tokens' Select all (#356). */
  function selectAll(all: readonly Element[], scroll = true) {
    const els = all.slice(0, MAX_SELECTION);
    if (!els.length) return;
    try {
      if (scroll) els[0]!.scrollIntoView({ block: "center", inline: "nearest" });
    } catch {
      // No layout (e.g. a test DOM).
    }
    select(els[0]!);
    for (const el of els.slice(1)) toggle(el);
  }

  function parentOf(el: Element): Element | null {
    return stampedAncestor(el);
  }

  function perfMark(name: string) {
    try {
      performance.mark(name);
    } catch {
      // no User Timing API
    }
  }

  function schedule() {
    if (frame) return;
    frame = typeof win.requestAnimationFrame === "function" ? win.requestAnimationFrame(render) : (render(), 0);
  }

  function setHovered(el: Element | null) {
    if (el === hovered) return;
    hovered = el;
    // No hover messages in comment mode: reviewers don't need them, and they carry props.
    if (active() && current !== "comment") post({ type: "inspa:hover", version: PROTOCOL_VERSION, element: el ? describeElement(el) : null });
    schedule();
  }

  function remember(k: SelectionKey | null) {
    key = k;
    try {
      if (k) storage?.setItem(SELECTION_STORAGE_KEY, JSON.stringify(k));
      else storage?.removeItem(SELECTION_STORAGE_KEY);
    } catch {
      // Storage full or blocked: hot reload still works, full reload just won't restore.
    }
  }

  /** Stop waiting for the selection to come back: the reload restore and the hot-reload grace (#1058). */
  function stopRestoring() {
    restoring = false;
    if (restoreTimer !== undefined) clearTimeout(restoreTimer);
    restoreTimer = undefined;
    if (lostTimer !== undefined) clearTimeout(lostTimer);
    lostTimer = undefined;
  }

  /**
   * The selected element is missing after a hot reload: report it lost unless it shows up again
   * within `lostGraceMs` (#1058). DOM changes meanwhile re-check (and `restored` cancels this);
   * the deadline checks one last time.
   */
  function lostSoon() {
    if (lostGraceMs <= 0) {
      lost();
      return;
    }
    if (lostTimer !== undefined) return;
    lostTimer = setTimeout(() => {
      lostTimer = undefined;
      checkPrimary(true);
    }, lostGraceMs);
  }

  function select(el: Element | null) {
    trail = [];
    if (el) perfMark("inspa:select"); // speed budget (#742): click → Inspector filled
    if (extras.length) {
      extras = [];
      schedule();
    }
    choose(el);
  }

  /**
   * Multi-select (#257): shift-click. Adds `el` (it becomes the primary) or, if it
   * is already selected, removes it; removing the last element clears the selection.
   */
  function toggle(el: Element) {
    if (current === "comment") return;
    if (!selected) return select(el);
    if (el === selected) {
      const next = extras.pop();
      if (!next) return select(null);
      return setPrimary(next.el);
    }
    const i = extras.findIndex((x) => x.el === el);
    if (i >= 0) {
      extras.splice(i, 1);
      postSelect(selected);
      tree.schedule();
      schedule();
      return;
    }
    if (extras.length + 1 >= MAX_SELECTION) {
      postSelect(selected); // full: the UI keeps showing what is selected
      return;
    }
    extras.push({ el: selected, key: selectionKey(selected, pathname()) });
    setPrimary(el);
  }

  /** Make `el` the primary without touching the other selected elements (#257). */
  function setPrimary(el: Element) {
    stopRestoring();
    if (te.editing && el !== te.editing.el) te.commitText();
    te.forget();
    trail = [];
    selected = el;
    remember(selectionKey(el, pathname()));
    postSelect(el);
    tree.schedule();
    schedule();
  }

  function selectParent(): boolean {
    if (!selected) return false;
    const parent = parentOf(selected);
    if (!parent) return false;
    extras = [];
    const child = selected;
    choose(parent);
    trail.push(child);
    return true;
  }

  function selectChild(): boolean {
    extras = [];
    while (trail.length) {
      const child = trail.pop()!;
      if (child.isConnected && selected && selected.contains(child)) {
        choose(child);
        return true;
      }
    }
    return false;
  }

  let glideTimer: ReturnType<typeof setTimeout> | undefined;
  function glide() {
    selectBox.setAttribute("data-glide", "");
    selectChip.setAttribute("data-glide", "");
    if (glideTimer) clearTimeout(glideTimer);
    glideTimer = setTimeout(() => {
      selectBox.removeAttribute("data-glide");
      selectChip.removeAttribute("data-glide");
    }, 220);
  }
  function choose(el: Element | null) {
    stopRestoring();
    if (te.editing && el !== te.editing.el) te.commitText();
    if (el !== selected) {
      te.forget();
    }
    if (el === selected) {
      if (el)
        postSelect(el); // re-send so the UI can re-focus
      else remember(null); // e.g. cleared while a reload restore was pending
      return;
    }
    // Ink v8: when one selection follows another, the outline glides to it (the prototype's 180ms), then snaps again.
    if (el && selected) glide();
    selected = el;
    remember(el ? selectionKey(el, pathname()) : null);
    if (el) postSelect(el);
    else {
      ft.applyForce();
      post({ type: "inspa:deselect", version: PROTOCOL_VERSION });
    }
    schedule();
  }

  /** Computed style first, then the select, so `inspa:select` stays the last message for the UI (#189). */
  function postSelect(el: Element, how?: "kept" | "moved") {
    // The page first: an app that changed its URL without a reload (a client redirect at start) is
    // otherwise only noticed at the next 250 ms check, and a change made on this selection before
    // then would be recorded on the page the app was on before.
    routes.checkRoute();
    selectPosts++;
    ft.applyForce();
    watchSelection();
    // Multi-select (#257): every element's computed style (the inspector shows shared values), the primary's last.
    for (const x of extras) postComputed(x.el);
    postComputed(el);
    const msg: SelectMessage = { ...selectMessage(el), nodeId: tree.idOf(el) };
    const matchingNote = finds.matchingNote;
    if (matchingNote) msg.matching = { ...matchingNote };
    if (extras.length) {
      msg.multi = [...extras.map((x) => ({ ...describeElement(x.el), nodeId: tree.idOf(x.el) })), { ...describeElement(el), nodeId: msg.nodeId! }];
    }
    post(how ? { ...msg, restored: how } : msg);
  }

  /** The style each element's last `inspa:computed-style` carried, to re-post only on a change (#442). */
  const postedStyle = new WeakMap<Element, string>();
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;

  function postComputed(el: Element) {
    if (el === selected) a11y.post(el);
    try {
      const style = readComputedStyle(el, win);
      const forced = ft.forced;
      postedStyle.set(el, JSON.stringify(style));
      post({
        type: "inspa:computed-style",
        version: PROTOCOL_VERSION,
        src: el.getAttribute(SRC_ATTRIBUTE) ?? "",
        ...(el.getAttribute(USAGE_ATTRIBUTE) ? { usage: el.getAttribute(USAGE_ATTRIBUTE)! } : {}),
        style,
        ...(forced && ft.forcedEls.includes(el)
          ? { state: forced, rules: matchingRules(el, ft.forceSheet?.rules ?? [], forced), base: baseRule(el, ft.appSheets(), ft.appRoot()) }
          : {}),
        ...(el === selected ? { states: offeredStates(el, ft.ariaRules()) } : {}),
      });
    } catch {
      // getComputedStyle unavailable (exotic environments): the inspector just shows no values.
    }
  }

  /**
   * The pointer moved onto / off an element, or a transition ended (#442): the selection is
   * selected by clicking it, so its first `inspa:computed-style` is read in its `:hover` state.
   * Once things settle, re-read the selection and post again if its style changed, so the
   * Inspector (and Copy style) see the resting style when the pointer leaves.
   */
  function scheduleHoverRefresh() {
    if (!selected) return;
    if (hoverTimer !== undefined) clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      hoverTimer = undefined;
      if (!selected) return;
      const els = [...extras.map((x) => x.el), selected];
      try {
        const changed = els.some((el) => postedStyle.get(el) !== JSON.stringify(readComputedStyle(el, win)));
        if (!changed) return;
      } catch {
        return;
      }
      for (const x of extras) postComputed(x.el);
      postComputed(selected);
    }, settleMs);
  }

  // ── Forced states (#265) and themes (#289): ./force-theme.ts ──
  const ft = createForceTheme({
    win,
    doc,
    layer,
    settleMs,
    post,
    parentOrigin: () => parentOrigin,
    selected: () => selected,
    extras: () => extras.map((x) => x.el),
    postComputed,
    schedule,
  });
  // Selection colours (#515): ./features/selection-colours.ts
  const colours = installSelectionColours(ctx, ft);

  function restored(el: Element, how: "kept" | "moved") {
    stopRestoring();
    selected = el;
    remember(selectionKey(el, pathname()));
    postSelect(el, how);
    schedule();
  }

  function lost() {
    const k = key;
    stopRestoring();
    selected = null;
    extras = [];
    ft.applyForce();
    remember(null);
    if (k) {
      post({
        type: "inspa:selection-lost",
        version: PROTOCOL_VERSION,
        previous: { src: k.src, component: k.component, label: labelText(k.src, k.component), ...(k.usage ? { usage: k.usage } : {}) },
      });
    }
    schedule();
  }

  /**
   * Multi-select (#257): after DOM changes, keep each extra element that is still
   * there with the same stamp, re-find the others like the primary, drop the rest.
   * True when anything changed (the UI then needs a fresh `inspa:select`).
   */
  function checkExtras(): boolean {
    if (!extras.length) return false;
    let changed = false;
    const next: typeof extras = [];
    for (const x of extras) {
      if (x.el.isConnected && x.el.hasAttribute(SRC_ATTRIBUTE) && sameStamp(x.el, x.key.src, x.key.usage)) {
        next.push(x);
        continue;
      }
      changed = true;
      const found = refindSelection(doc, x.key);
      if (found && found.el !== selected && !next.some((y) => y.el === found.el)) {
        next.push({ el: found.el, key: selectionKey(found.el, pathname()) });
      }
    }
    extras = next;
    return changed;
  }

  /** After DOM changes (HMR) or a reload: keep, move, or drop the selection. */
  function check() {
    settleTimer = undefined;
    if (!key) return;
    const extrasChanged = checkExtras();
    const posts = selectPosts;
    checkPrimary();
    // The primary stayed put but another selected element moved or went: tell the UI.
    if (extrasChanged && selected && selected.isConnected && selectPosts === posts) postSelect(selected, "kept");
  }

  /** `final`: the hot-reload grace is over, so a missing element is reported lost now (#1058). */
  function checkPrimary(final = false) {
    if (!key) return;
    if (selected && selected.isConnected && selected.hasAttribute(SRC_ATTRIBUTE)) {
      // React kept the node, but it reuses nodes by position: after a sibling
      // was removed this node may now render the neighbour. Trust it only if
      // it still looks the same, or if it is on the same line and nothing of
      // its kind was removed (then the agent edited its text in place).
      const stamp = sameStamp(selected, key.src, key.usage);
      const looksSame = sameFingerprint(selected, key.fp);
      if (stamp && looksSame) {
        schedule(); // size/position may have changed
        return;
      }
      if (looksSame) {
        restored(selected, "moved");
        return;
      }
      if (stamp && (key.peers === undefined || currentPeers(doc, key) >= key.peers)) {
        restored(selected, "kept");
        return;
      }
    }
    const found = refindSelection(doc, key);
    if (found) restored(found.el, found.how);
    else if (restoring)
      return; // after a reload, keep waiting for the app to render until the timeout
    else if (final) lost();
    else lostSoon(); // HMR may still be settling (#1058)
  }

  function scheduleCheck() {
    if (!key) return;
    if (settleTimer !== undefined) clearTimeout(settleTimer);
    settleTimer = setTimeout(check, settleMs);
  }

  const MO = (win as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver;
  const observer =
    typeof MO === "function"
      ? new MO((records: MutationRecord[]) => {
          if (records.some((r) => !(r.target as Element).closest?.(`[${OVERLAY_ATTRIBUTE}]`) && r.target !== layer)) {
            scheduleCheck();
            tree.schedule();
            audit.schedule();
            ft.scheduleForce();
            if (records.some(touchesStyles)) {
              ft.stylesChanged();
              scheduleHoverRefresh(); // a hot-reloaded stylesheet can restyle the selection (#768)
            }
            if (highlight.active || routes.watchingView || a11y.focusOrderOn) schedule();
            edits.schedule();
            notes.schedule();
            presence.domChanged(); // a teammate's selection waiting for its element to render (#528)
          }
        })
      : null;

  // Page audit (#351): ./features/audit.ts. Installed here, after the observer above, so its own
  // style/class observer keeps being notified after it.
  const audit = installAudit(ctx, designCheck);

  // Hot reload patches the selected node in place when only its inline style or className changes
  // (an applied Inspector edit), so neither the observer above nor a reselect re-posts its computed
  // style and the Inspector would keep pre-Apply values (#768). Watch the selection's own style/class
  // and re-read it once things settle; `scheduleHoverRefresh` posts only when the style changed.
  function watchSelection() {
    if (!selectionObserver) return;
    const els = selected ? [...extras.map((x) => x.el), selected] : [];
    if (els.length === watchedSelection.length && els.every((el, i) => el === watchedSelection[i])) return;
    selectionObserver.disconnect();
    watchedSelection = els;
    for (const el of els) selectionObserver.observe(el, { attributes: true, attributeFilter: ["style", "class"] });
  }

  function setMode(mode: boolean | OverlayMode) {
    const next = toMode(mode);
    if (next !== current) te.cancelText(); // #523: a mode switch drops an in-place text edit without applying it
    current = next;
    if (current !== "design") dm.cancelDrag();
    if (current === "off") setHovered(null);
    if (current === "comment" && selected) select(null); // pins and edit selection don't mix
    schedule();
  }

  function pin(el: Element, me: MouseEvent) {
    if (!parentOrigin) return; // nobody said hello: don't send page content anywhere
    const msg: PinMessage = {
      type: "inspa:pin",
      version: PROTOCOL_VERSION,
      url: String(win.location?.href ?? ""),
      anchor: pinAnchor(el, me.clientX, me.clientY),
      rect: toRect(el),
    };
    post(msg, parentOrigin);
  }

  /**
   * Present mode (#331): turn every tool off and take the overlay out of the page, so the app
   * is just the app (clickable, nothing editable); `on: false` puts the overlay back.
   */
  function setPresent(on: boolean) {
    if (on === presenting && (on ? !layer.isConnected : layer.isConnected)) return;
    presenting = on;
    if (on) {
      dm.cancelDrag();
      te.cancelText();
      insert.end(false);
      dropper.setOn(false);
      designCheck.set(null);
      select(null);
      setMode("off");
      dm.discardPreview();
      measure.gridOff();
      a11y.setFocusOrder(false);
      altHeld = false;
      setHovered(null);
      layer.remove();
    } else {
      (doc.documentElement ?? doc.body).appendChild(layer);
      schedule();
    }
  }

  const onMove = (e: Event) => {
    if (e.type === "mouseover") scheduleHoverRefresh();
    if (presenting) return;
    if (dropper.handle(e)) return;
    const me = e as MouseEvent;
    if (insert.active) {
      if (e.type !== "pointermove") insert.track(me);
      return;
    }
    if (dm.drag) {
      // Chrome sends pointermove (not mousemove) while a cancelled pointerdown is held.
      if (e.type === "mousemove" || e.type === "pointermove") dm.moveDrag(me);
      return;
    }
    if (e.type === "pointermove") return;
    if (typeof me.altKey === "boolean" && me.altKey !== altHeld) {
      altHeld = me.altKey;
      measure.altChanged();
    }
    if (Number.isFinite(me.clientX) && Number.isFinite(me.clientY)) pointer = { x: me.clientX, y: me.clientY };
    if (altHeld && selected) schedule(); // measuring follows the pointer, even within one element
    if (!active()) {
      if (hovered) setHovered(null);
      return;
    }
    const next = findStamped(pointedTarget(e)); // #1585: what is under the pointer, also on a quote mark
    if (next !== hovered && hoverSince === null) hoverSince = e.timeStamp;
    setHovered(next);
  };

  const onLeave = (e: Event) => {
    if (!(e as MouseEvent).relatedTarget) scheduleHoverRefresh(); // left the page: nothing is hovered
    if (presenting) return;
    if (dropper.handle(e)) return;
    if (!(e as MouseEvent).relatedTarget) setHovered(null);
  };

  const onBlocked = (e: Event) => {
    if (presenting) return; // Present mode (#331): the app gets every click
    if (dropper.handle(e)) return;
    if (designCheck.handle(e)) return; // a design check tag (#1376)
    const me = e as MouseEvent;
    if (isInteractSelect(me)) {
      // Interact (OV-14, mode off in a frame): "⌘-click selects". The app gets none of the press, so a link doesn't
      // open and a button doesn't fire; the editor hears about it once, on the click, and selects at that point.
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === "click") {
        const el = findStamped(pointedTarget(e));
        const comp = el?.getAttribute(COMPONENT_ATTRIBUTE) ?? null;
        post({
          type: "inspa:click",
          version: PROTOCOL_VERSION,
          x: me.clientX,
          y: me.clientY,
          meta: me.metaKey,
          ctrl: me.ctrlKey,
          shift: me.shiftKey,
          src: el?.getAttribute(SRC_ATTRIBUTE) ?? null,
          label: el ? (comp ? `<${comp}>` : el.tagName.toLowerCase()) : null,
        });
      }
      return;
    }
    if (insert.active) {
      // Insert mode (#339): the app sees none of it; a click drops the component there.
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === "mousedown" || e.type === "pointerdown") focusSelf();
      if (e.type === "click") insert.drop(me);
      return;
    }
    if (te.editing) {
      const t = e.target as Node | null;
      if (t && typeof t.nodeType === "number" && te.editing.el.contains(t)) {
        // Inside the text being edited: let the browser move the caret, but keep the app out of it.
        e.stopImmediatePropagation();
        if (e.type === "click" || e.type === "dblclick" || e.type === "auxclick") e.preventDefault();
        return;
      }
      if (e.type === "mousedown" || e.type === "pointerdown") te.commitText(); // clicking elsewhere commits
    }
    if (e.type === "click" && dm.suppressClick) {
      dm.suppressClick = false;
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (dm.drag && dm.drag.kind !== "press") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === "mouseup" || e.type === "pointerup") dm.endDrag();
      return;
    }
    if (dm.drag?.kind === "press" && (e.type === "mouseup" || e.type === "pointerup")) dm.drag = null;
    if ((e.type === "mousedown" || e.type === "pointerdown") && dm.designDown(me)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      focusSelf();
      return;
    }
    if (!active() && !me.altKey) return;
    const el = findStamped(pointedTarget(e)); // the same element hover showed (#1585)
    if (!el && !modeFromParent()) return; // Alt-click on unstamped content: leave the app alone
    e.preventDefault();
    e.stopImmediatePropagation();
    // preventDefault on mousedown/pointerdown also stops the browser from moving
    // focus into this window. When the app runs in the UI's iframe, focus would
    // stay in the parent and Esc would never reach us (#73), so take it ourselves.
    if (e.type === "mousedown" || e.type === "pointerdown") focusSelf();
    if (e.type === "click" && el) {
      if (current === "comment") pin(el, me);
      else if (me.shiftKey && (current === "edit" || current === "design"))
        toggle(el); // multi-select (#257)
      else select(el);
    }
    if (e.type === "dblclick" && el && el === selected && (current === "edit" || current === "design")) te.requestText(el);
  };

  function focusSelf() {
    try {
      if (!doc.hasFocus()) win.focus();
    } catch {
      // Some embedders forbid programmatic focus; Esc then relies on inspa:clear from the UI.
    }
  }

  /** OV-14: a primary-button ⌘/Ctrl-click (no Alt) while in Interact (mode off) inside a frame selects in the editor. */
  const isInteractSelect = (me: MouseEvent): boolean => current === "off" && win.parent !== win && me.button === 0 && (me.metaKey || me.ctrlKey) && !me.altKey;

  // Keyboard nudge (#305): with an element selected in a select/design mode, bare and Shift+
  // arrows (and Enter, which applies the nudges) go to the UI instead of scrolling the app.
  const nudgeKey = (ke: KeyboardEvent): boolean => {
    if (!selected || !modeFromParent() || ke.altKey || ke.metaKey || ke.ctrlKey) return false;
    const t = ke.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return false;
    return ke.key === "Enter" ? !ke.shiftKey : /^Arrow(Up|Down|Left|Right)$/.test(ke.key);
  };

  /** The wheel (#1360): where the pointer is and the stamped element under it, sent with `q` going down. */
  const wheelPointer = (): { at?: { x: number; y: number; nodeId?: string; label?: string; instance?: boolean } } => {
    if (!pointer) return {};
    const hit = typeof doc.elementFromPoint === "function" ? doc.elementFromPoint(pointer.x, pointer.y) : null;
    const el = findStamped(hit && pointedElement(hit, pointer.x, pointer.y));
    if (!el) return { at: { x: pointer.x, y: pointer.y } };
    const info = describeElement(el);
    return {
      at: {
        x: pointer.x,
        y: pointer.y,
        nodeId: tree.idOf(el),
        label: info.component ? `<${info.component}>` : `<${info.tag}>`,
        ...(info.usage ? { instance: true } : {}),
      },
    };
  };

  const onKey = (e: Event) => {
    const ke = e as KeyboardEvent;
    if (presenting) {
      // Present mode (#331): only the presenter's keys (Esc, ←/→, N) go to the UI.
      if (ke.type === "keydown" && !ke.isComposing && win.parent !== win && presentForwardsKey(ke)) {
        ke.preventDefault();
        ke.stopImmediatePropagation();
        post({ type: "inspa:key", version: PROTOCOL_VERSION, key: ke.key, meta: false, ctrl: false, shift: ke.shiftKey, alt: false });
      }
      return;
    }
    if (te.editing) {
      // Typing goes to the text, never to the app's own shortcuts.
      e.stopImmediatePropagation();
      if (ke.type !== "keydown" || ke.isComposing) return;
      if (ke.key === "Enter") {
        ke.preventDefault();
        te.commitText();
      } else if (ke.key === "Escape") {
        // OV-9 (master doc › E06): Esc keeps the typed text, as ↵ and a click outside do; ⌘Z reverts it.
        ke.preventDefault();
        te.commitText();
      } else if (ke.key === " " && !ke.metaKey && !ke.ctrlKey && !ke.altKey && te.editing.el.closest("button")) {
        // #374: Space activates a <button> instead of typing; type it ourselves.
        ke.preventDefault();
        te.insertSpace(te.editing.el);
      }
      return;
    }
    if (dropper.handle(e)) return;
    if (insert.active && ke.type === "keydown" && ke.key === "Escape") {
      ke.preventDefault();
      ke.stopImmediatePropagation();
      insert.end(true);
      return;
    }
    if (ke.type === "keyup" && win.parent !== win && (isPeekKey(ke) || isWheelKey(ke)) && forwardsKey(ke, modeFromParent(), selected !== null)) {
      // Peek before (#1369) and the wheel (#1360): `b` and `q` are held, so the UI needs their release too.
      post({ type: "inspa:key", version: PROTOCOL_VERSION, key: ke.key, meta: false, ctrl: false, shift: false, alt: false, up: true });
      return;
    }
    if (ke.type === "keydown" && !ke.isComposing && win.parent !== win && (forwardsKey(ke, modeFromParent(), selected !== null) || nudgeKey(ke))) {
      // A workspace shortcut (#270) inside the Inspa UI's frame: the UI handles it, not the app.
      ke.preventDefault();
      ke.stopImmediatePropagation();
      post({
        type: "inspa:key",
        version: PROTOCOL_VERSION,
        key: ke.key,
        meta: ke.metaKey,
        ctrl: ke.ctrlKey,
        shift: ke.shiftKey,
        alt: ke.altKey,
        ...(isWheelKey(ke) && !ke.repeat ? wheelPointer() : {}),
      });
      return;
    }
    if (ke.type === "keydown" && ke.key === "Escape" && dm.drag) {
      dm.cancelDrag();
      return;
    }
    if (ke.type === "keydown" && ke.key === "Escape" && selected) {
      select(null);
      return;
    }
    if (
      ke.type === "keydown" &&
      ke.altKey &&
      (ke.metaKey || ke.ctrlKey) &&
      (ke.key === "ArrowUp" || ke.key === "ArrowDown") &&
      selected &&
      (current === "edit" || current === "design")
    ) {
      // #340: ⌘/Ctrl+Alt+↑/↓ moves the selection among its siblings (the JSX moves).
      ke.preventDefault();
      ke.stopImmediatePropagation();
      if (!ke.repeat) dm.moveSelection(ke.key === "ArrowUp" ? -1 : 1);
      return;
    }
    if (ke.type === "keydown" && ke.altKey && (ke.key === "ArrowUp" || ke.key === "ArrowDown") && selected) {
      ke.preventDefault();
      ke.stopImmediatePropagation();
      if (ke.key === "ArrowUp") selectParent();
      else selectChild();
      return;
    }
    const held = ke.key === "Alt" ? ke.type === "keydown" : ke.altKey;
    if (held !== altHeld) {
      altHeld = held;
      measure.altChanged();
      if (!active()) setHovered(null);
      schedule();
    }
  };

  const onBlur = () => {
    altHeld = false;
    schedule();
    if (!active()) setHovered(null);
  };

  /** The messages client.ts itself answers; each feature brings its own (./features.ts). */
  const core: OverlayFeature = {
    onMessage: {
      "inspa:hello": (_data, e) => {
        // Only a real origin can receive pins; opaque ("null") parents get none.
        if (typeof e.origin === "string" && /^https?:\/\/[^/]+$/.test(e.origin)) parentOrigin = e.origin;
        ft.hello();
        // In the editor, its banner explains a broken build; Vite's own overlay would cover the frame (#1763).
        hideViteErrorOverlay();
      },
      "inspa:announce": () => sayReady(),
      "inspa:present": (data) => setPresent(data.on === true),
      "inspa:mode": (data) => setMode(modeOf(data)),
      "inspa:clear": () => select(null),
      "inspa:navigate": (data) => {
        if (data.to === "parent") selectParent();
        else if (data.to === "child") selectChild();
      },
    },
  };

  /** The features installed above, for the message dispatch table (built below, with the self-contained ones). */
  const builtIn = [
    core,
    finds,
    routes,
    highlight,
    tree,
    a11y,
    insert,
    measure,
    audit,
    tokens,
    stylePreviews,
    room,
    colours,
    edits,
    notes,
    te,
    dm,
    stress,
    dropper,
    designCheck,
    presence,
    ft,
  ];

  const onMessage = (e: MessageEvent) => {
    if (e.source !== win.parent || !isInspaMessage(e.data)) return;
    const type = e.data.type;
    // #331: nothing can edit while presenting (hello, and present itself, always get through).
    if (presenting && type !== "inspa:hello" && type !== "inspa:present" && !PRESENT_MESSAGES.has(type)) return;
    dispatch(e.data, e);
  };

  const opts = { capture: true } as const;
  win.addEventListener("mouseover", onMove, opts);
  win.addEventListener("mousemove", onMove, opts);
  win.addEventListener("pointermove", onMove, opts);
  win.addEventListener("mouseout", onLeave, opts);
  win.addEventListener("transitionend", scheduleHoverRefresh, opts);
  for (const type of BLOCKED_EVENTS) win.addEventListener(type, onBlocked, opts);
  win.addEventListener("keydown", onKey, opts);
  win.addEventListener("keyup", onKey, opts);
  win.addEventListener("blur", onBlur);
  // The self-contained features (./features/index.ts) install here, in name order: this is where the
  // file-drop listeners (dragenter, dragover, drop) have always been attached. Two features naming
  // one message type throw in createDispatch (./features.ts).
  const installers: Record<string, FeatureInstaller> = featureInstallers;
  for (const name of Object.keys(installers).sort()) installed.push(installers[name]!(ctx));
  const dispatch = createDispatch([...builtIn, ...installed]);
  win.addEventListener("scroll", schedule, opts);
  win.addEventListener("resize", schedule);
  win.addEventListener("popstate", schedule);
  win.addEventListener("hashchange", schedule);
  win.addEventListener("message", onMessage);
  win.addEventListener("popstate", routes.checkRoute);
  win.addEventListener("hashchange", routes.checkRoute);
  win.addEventListener("load", ft.scheduleTheme); // <link> stylesheets finish loading without a DOM change
  // pushState / replaceState fire no event: look for URL changes a few times a second.
  const routeTimer = setInterval(routes.checkRoute, 250);
  // Hot reload (#1363): after each hot update, an inline style React patched into a state a fresh render
  // would not give is put right (./style-sync.ts); the boxes and the selection's styles follow.
  const stopStyleSync = installStyleSync(win, () => {
    schedule();
    scheduleHoverRefresh();
  });
  observer?.observe(doc.documentElement ?? doc, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [SRC_ATTRIBUTE, USAGE_ATTRIBUTE],
  });

  const handle: OverlayHandle = {
    setMode,
    get mode() {
      return modeFromParent();
    },
    get overlayMode() {
      return current;
    },
    get parentOrigin() {
      return parentOrigin;
    },
    get selected() {
      return selected;
    },
    get selection() {
      return selected ? [...extras.map((x) => x.el), selected] : [];
    },
    get hovered() {
      return hovered;
    },
    get highlighted() {
      highlight.refresh();
      return highlight.element;
    },
    get edited() {
      return edits.elements;
    },
    select,
    toggle,
    selectParent,
    selectChild,
    destroy() {
      win.removeEventListener("mouseover", onMove, opts);
      win.removeEventListener("mousemove", onMove, opts);
      win.removeEventListener("pointermove", onMove, opts);
      win.removeEventListener("mouseout", onLeave, opts);
      win.removeEventListener("transitionend", scheduleHoverRefresh, opts);
      if (hoverTimer !== undefined) clearTimeout(hoverTimer);
      for (const type of BLOCKED_EVENTS) win.removeEventListener(type, onBlocked, opts);
      win.removeEventListener("keydown", onKey, opts);
      win.removeEventListener("keyup", onKey, opts);
      win.removeEventListener("blur", onBlur);
      win.removeEventListener("scroll", schedule, opts);
      win.removeEventListener("resize", schedule);
      win.removeEventListener("popstate", schedule);
      win.removeEventListener("hashchange", schedule);
      win.removeEventListener("message", onMessage);
      requests?.destroy();
      win.removeEventListener("popstate", routes.checkRoute);
      win.removeEventListener("hashchange", routes.checkRoute);
      win.removeEventListener("load", ft.scheduleTheme);
      clearInterval(routeTimer);
      stopStyleSync();
      if (frame && typeof win.cancelAnimationFrame === "function") win.cancelAnimationFrame(frame);
      observer?.disconnect();
      audit.disconnect();
      selectionObserver?.disconnect();
      routes.dispose();
      if (settleTimer !== undefined) clearTimeout(settleTimer);
      tree.dispose();
      audit.dispose();
      edits.dispose();
      notes.dispose();
      for (const feature of installed) feature.dispose?.();
      ft.destroy();
      stopRestoring();
      te.cancelText();
      dm.discardPreview();
      dropper.destroy();
      designCheck.destroy();
      presence.destroy();
      stress.destroy();
      layer.remove();
      for (const sh of sheets) sh.remove();
      delete (win as unknown as { __INSPA_OVERLAY__?: OverlayHandle }).__INSPA_OVERLAY__;
    },
  };
  (win as unknown as { __INSPA_OVERLAY__?: OverlayHandle }).__INSPA_OVERLAY__ = handle;
  const dataStates = parseDataStates((win as unknown as { __INSPA__?: { dataStates?: unknown } }).__INSPA__?.dataStates);
  function sayReady() {
    post({ type: "inspa:ready", version: PROTOCOL_VERSION, url: String(win.location?.href ?? ""), ...(dataStates ? { dataStates } : {}), ...source.ready() });
  }
  sayReady();
  // Forced request states (#307): set up before the app's own modules run, so a reload's first requests are held.
  const requests: RequestStates | null = installRequestStates({ win, post, ...(options.reload ? { reload: options.reload } : {}) });
  if (!presenting) restoreFromStorage();
  return handle;

  /** After a full reload: re-find the selection from before, waiting a little for the app to render. */
  function restoreFromStorage() {
    let saved: SelectionKey | null = null;
    try {
      const raw = storage?.getItem(SELECTION_STORAGE_KEY);
      const parsed = raw ? (JSON.parse(raw) as SelectionKey) : null;
      if (parsed && typeof parsed.src === "string" && typeof parsed.tag === "string") saved = parsed;
    } catch {
      saved = null;
    }
    if (!saved) return;
    key = saved;
    if (saved.path !== undefined && saved.path !== pathname()) {
      lost(); // navigated to another page: the old element isn't here
      return;
    }
    restoring = true;
    restoreTimer = setTimeout(() => {
      restoreTimer = undefined;
      if (!restoring) return;
      restoring = false;
      if (!selected) {
        const found = refindSelection(doc, saved!);
        if (found) restored(found.el, found.how);
        else lost();
      }
    }, options.restoreTimeoutMs ?? 6000);
    const found = refindSelection(doc, saved);
    if (found) restored(found.el, found.how);
  }
}
