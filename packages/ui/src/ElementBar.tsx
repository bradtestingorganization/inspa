/**
 * The element bar (in-place editing, as in Claude Design): a small floating bar next to the selected
 * element in the live app frame, with the quick options its kind of element needs (elementBarModel.ts).
 *
 * It is the Design tab, moved next to the element: every style option hands the Design tab's own change to
 * `onPick` (App's chip handler: the change goes into the pending list and applies at once, a direct edit
 * that lands in Changes and undoes with ⌘Z). Edit text is the overlay's inline text editing, Replace image
 * the image picker, the component's props the Instance props writes, Select parent the overlay's walk up
 * (Alt+↑), and the ⋯ menu the shortcuts' own Duplicate, Delete, Lock and Create component. Its controls are
 * icons (their name is the aria-label and tooltip) next to the current value, so the bar stays narrow.
 *
 * It sits in the frame box over the iframe (like the peek and mock layers) and follows the selection: the
 * overlay's `inspa:view` carries the selection's box as it is now (scroll, hot reload, drag), asked for
 * while the bar shows. It is placed just above the element, below it when there is no room, never over it
 * nor over the overlay's own controls by the selection (its label, the design-mode knobs), and kept inside
 * the frame. Esc hides it until the selection changes; App hides it while an edit runs, in
 * Interact / Comment / Pen, on a multi-selection and while the omnibar is open; it also hides while the
 * composer has focus and while the element moves.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { CallSiteProps, PropValue } from "./api.js";
import type { CatalogDetail, ComponentView } from "./components.js";
import {
  ALIGNS,
  alignOf,
  barOptions,
  colourChange,
  colourChoices,
  currentColour,
  directionOf,
  elementKind,
  elementLabel,
  OVERLAY_CLEARANCE,
  placeBar,
  scaleBox,
  shortToken,
  STEPPERS,
  stepChange,
  stepperValue,
  tokenLabel,
  weightLabel,
  weightShort,
  WEIGHTS,
  type BarOption,
  type Box,
  type Stepper,
} from "./elementBarModel.js";
import { formatKeys, shortcutKeys } from "./commands.js";
import { Icon } from "./Icon.js";
import { expectOf, propControls, selectValue, toggleOn, toggleValue, type PropControl } from "./instancePropsModel.js";
import { Menu, type MenuEntry } from "./kit/index.js";
import { isInspaMessage, PROTOCOL_VERSION, type Selection, type StyleChange, type UiToOverlayMessage } from "./protocol.js";
import { useSelectionProps } from "./selectionDepth.js";
import type { Token } from "./tokens.js";

/** The ⋯ menu's actions: the shortcuts' own commands. */
export type BarCommand = "duplicate" | "delete" | "lock";

export interface ElementBarProps {
  selection: Selection;
  /** The selection's computed style (`inspa:computed-style`), or null before it arrives. */
  computed: Readonly<Record<string, string>> | null;
  /** The frame's zoom, in percent: the element's box is in the app's CSS pixels. */
  zoom: number;
  /** The project's tokens (the Design tab's). */
  loadTokens: () => Promise<{ tokens: Token[] }>;
  /** The Design tab's chip handler: set the change and apply it at once (a direct edit). */
  onPick: (change: StyleChange) => void;
  /** Select parent: walk the selection up to its parent (the overlay's Alt+↑). */
  onSelectParent?: () => void;
  /** Hide the bar (an edit runs, a mode without it, a multi-selection, the omnibar…). */
  hidden?: boolean;
  /** An edit is running: options wait. */
  busy?: boolean;
  /** The app frame's window and origin, to ask its overlay where the selection is now. */
  sessionWindow?: () => Window | null;
  sessionOrigin?: string | null;
  /** The composer's input: the bar steps aside while it has focus. */
  composer?: RefObject<HTMLElement | null>;
  /** Edit text in place (the overlay's inline text editing). */
  onEditText?: () => void;
  /** Replace image (the image picker). */
  onReplaceImage?: () => void;
  /** Instance props: the component's declared props and the call site's, and the write. */
  props?: {
    loadDetail: (id: string) => Promise<CatalogDetail>;
    readProps: (src: string) => Promise<CallSiteProps>;
    onSet: (name: string, value: PropValue, expect: string | null) => Promise<boolean>;
    /** Bump to re-read the call site (after an edit, undo or hot reload). */
    version?: string | number;
  };
  /** Go to the component: its isolated view. */
  onGoToComponent?: (v: ComponentView) => void;
  /** Edit component: edits go to the component's definition (on), or to this instance (off). */
  editComponent?: { on: boolean; toggle: () => void };
  /** The ⋯ menu's Duplicate / Delete / Lock; Lock reads Unlock when `locked`. */
  onCommand?: (cmd: BarCommand) => void;
  locked?: boolean;
  /** The ⋯ menu's Make component (Create component…). */
  onMakeComponent?: () => void;
}

/** How long the element must stand still before the bar shows again after it moved (ms). */
const SETTLE_MS = 220;
/** How often the overlay is asked where the selection is while the bar shows (ms). */
const POLL_MS = 150;
/** Before the overlay has answered once: this many retries, this far apart (ms). */
const RETRIES = 4;
const RETRY_MS = 1000;

const keyOf = (s: Selection) => `${s.src}|${s.usage ?? ""}`;
const sameBox = (a: Box | null, b: Box | null) => !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** The selection's box as the overlay reports it now, and whether it is moving. */
function useLiveBox(selection: Selection, on: boolean, sessionWindow?: () => Window | null, sessionOrigin?: string | null) {
  const [box, setBox] = useState<{ key: string; box: Box } | null>(null);
  const [moving, setMoving] = useState(false);
  const key = keyOf(selection);
  useEffect(() => {
    if (!on || !sessionWindow || !sessionOrigin) return;
    let last: Box | null = null;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Asked often once the overlay answers; until then (an older overlay, a frame still loading) a few slow retries.
    let answered = false;
    let retries = 0;
    const ask = () => {
      const win = sessionWindow();
      if (win) {
        try {
          win.postMessage({ type: "inspa:get-view", version: PROTOCOL_VERSION } satisfies UiToOverlayMessage, sessionOrigin);
        } catch {
          /* frame gone */
        }
      }
      if (answered) timer = setTimeout(ask, POLL_MS);
      else if (retries++ < RETRIES) timer = setTimeout(ask, RETRY_MS);
    };
    const onMessage = (e: MessageEvent) => {
      if (!isInspaMessage(e.data) || e.data.type !== "inspa:view" || !e.source || e.source !== sessionWindow() || e.origin !== sessionOrigin) return;
      const s = e.data.selected;
      if (!s || ![s.x, s.y, s.width, s.height].every((n) => typeof n === "number" && Number.isFinite(n))) return;
      const next = { x: s.x, y: s.y, width: s.width, height: s.height };
      if (!answered) {
        answered = true;
        clearTimeout(timer);
        timer = setTimeout(ask, POLL_MS);
      }
      if (last && !sameBox(last, next)) {
        setMoving(true);
        clearTimeout(settle);
        settle = setTimeout(() => setMoving(false), SETTLE_MS);
      }
      last = next;
      setBox((cur) => (cur && cur.key === key && sameBox(cur.box, next) ? cur : { key, box: next }));
    };
    window.addEventListener("message", onMessage);
    // The first ask waits a tick, so it follows whatever the selection's own messages to the frame are.
    timer = setTimeout(ask, 0);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(timer);
      clearTimeout(settle);
      setMoving(false);
    };
  }, [on, key, sessionWindow, sessionOrigin]);
  return { box: box && box.key === key ? box.box : selection.rect, moving };
}

/** True while `ref`'s element has focus. */
function useHasFocus(ref: RefObject<HTMLElement | null> | undefined): boolean {
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!ref) return;
    const check = () => setFocused(!!ref.current && document.activeElement === ref.current);
    check();
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", check);
    return () => {
      document.removeEventListener("focusin", check);
      document.removeEventListener("focusout", check);
    };
  }, [ref]);
  return focused;
}

function useTokens(loadTokens: ElementBarProps["loadTokens"]): Token[] {
  const [tokens, setTokens] = useState<{ from: ElementBarProps["loadTokens"]; tokens: Token[] } | null>(null);
  useEffect(() => {
    let live = true;
    loadTokens().then(
      (r) => live && setTokens({ from: loadTokens, tokens: r.tokens }),
      () => live && setTokens({ from: loadTokens, tokens: [] }),
    );
    return () => {
      live = false;
    };
  }, [loadTokens]);
  return tokens?.from === loadTokens ? tokens.tokens : [];
}

/** The call site's props as quick picks: up to two option lists and two switches (Instance props' own controls). */
function usePropPicks(selection: Selection, props: ElementBarProps["props"], on: boolean): PropControl[] {
  const [controls, setControls] = useState<{ key: string; list: PropControl[] } | null>(null);
  const site = selection.usage;
  const key = `${site ?? ""}|${selection.component}|${props?.version ?? 0}`;
  const loadDetail = props?.loadDetail;
  const readProps = props?.readProps;
  useEffect(() => {
    if (!on || !site || !loadDetail || !readProps) return;
    let live = true;
    Promise.all([loadDetail(selection.component).then((d) => d.props, () => []), readProps(site)]).then(
      ([declared, read]) => live && setControls({ key, list: propControls(declared, read.props) }),
      () => live && setControls({ key, list: [] }),
    );
    return () => {
      live = false;
    };
  }, [on, key, site, selection.component, loadDetail, readProps]);
  const list = controls?.key === key ? controls.list : [];
  return useMemo(() => [...list.filter((c) => c.kind === "select" && c.values?.length).slice(0, 2), ...list.filter((c) => c.kind === "toggle").slice(0, 2)], [list]);
}

function Sep() {
  return <span className="ip-ebar-sep" aria-hidden="true" />;
}

function Btn({ label, title, onClick, pressed, disabled, children, className, testId }: { label: string; title?: string; onClick: () => void; pressed?: boolean; disabled?: boolean; children: ReactNode; className?: string; testId?: string }) {
  return (
    <button
      type="button"
      className={className ? `ip-ebar-btn ${className}` : "ip-ebar-btn"}
      aria-label={label}
      title={title ?? label}
      {...(pressed !== undefined ? { "aria-pressed": pressed } : {})}
      disabled={disabled}
      onClick={onClick}
      {...(testId ? { "data-testid": testId } : {})}
    >
      {children}
    </button>
  );
}

export function ElementBar(p: ElementBarProps) {
  const { selection, computed, zoom, onPick, busy = false } = p;
  const key = keyOf(selection);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const composerFocused = useHasFocus(p.composer);
  const off = !!p.hidden || dismissed === key || composerFocused;
  const { box, moving } = useLiveBox(selection, !off, p.sessionWindow, p.sessionOrigin);
  const tokens = useTokens(p.loadTokens);
  const kind = elementKind(selection, computed);
  // The prop quick picks are Pro only: Simple's selection shows no props (master doc, What each depth shows).
  const showProps = useSelectionProps();
  const options = barOptions(kind, computed, {
    editText: !!p.onEditText,
    replaceImage: !!p.onReplaceImage,
    props: showProps && !!p.props && !!selection.usage,
    goToComponent: !!p.onGoToComponent,
    editComponent: !!p.editComponent,
  });
  const picks = usePropPicks(selection, p.props, !off && options.includes("props"));

  // Esc hides the bar for this selection (a new selection brings it back).
  useEffect(() => {
    if (off) return;
    const onKey = (e: KeyboardEvent) => {
      // Esc in one of the bar's own menus closes that menu only.
      const inMenu = e.target instanceof Element && !!e.target.closest(".ip-kit-popup");
      if (e.key === "Escape" && !e.defaultPrevented && !inMenu) setDismissed(key);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [off, key]);

  // Placement: measure the frame box and the bar, then put the bar next to the element.
  const layerRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState({ area: { width: 0, height: 0 }, bar: { width: 0, height: 32 } });
  // Measured when the layer or the bar is (re)mounted, then by a ResizeObserver only (perf: measuring after every
  // render forced a synchronous layout of the whole editor on each selection, hover and keystroke).
  const observed = useRef<{ layer: HTMLDivElement; bar: HTMLDivElement; ro: ResizeObserver | null } | null>(null);
  useLayoutEffect(() => {
    const layer = layerRef.current;
    const bar = barRef.current;
    const was = observed.current;
    if (was && was.layer === layer && was.bar === bar) return;
    was?.ro?.disconnect();
    observed.current = null;
    if (!layer || !bar) return;
    const measure = () => {
      const next = { area: { width: layer.clientWidth, height: layer.clientHeight }, bar: { width: bar.offsetWidth, height: bar.offsetHeight || 32 } };
      setSizes((cur) => (cur.area.width === next.area.width && cur.area.height === next.area.height && cur.bar.width === next.bar.width && cur.bar.height === next.bar.height ? cur : next));
    };
    measure();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(layer);
    ro?.observe(bar);
    observed.current = { layer, bar, ro };
  });
  useEffect(() => () => observed.current?.ro?.disconnect(), []);

  if (off) return null;
  const scale = zoom / 100;
  const place = placeBar(scaleBox(box, zoom), sizes.bar, sizes.area, { above: OVERLAY_CLEARANCE.above * scale, below: OVERLAY_CLEARANCE.below * scale });
  const label = elementLabel(selection);

  const step = (s: Stepper, dir: 1 | -1) => {
    const c = stepChange(s, computed, tokens, dir);
    if (c) onPick(c);
  };
  const stepper = (s: Stepper) => {
    const def = STEPPERS[s];
    const less = stepChange(s, computed, tokens, -1);
    const more = stepChange(s, computed, tokens, 1);
    const now = stepperValue(s, computed, tokens);
    return (
      <span className="ip-ebar-group" role="group" aria-label={def.label} key={s} data-testid={`ebar-${s}`}>
        <Btn label={def.less} onClick={() => step(s, -1)} disabled={busy || !less} testId={`ebar-${s}-less`}>
          <Icon name="minus" />
        </Btn>
        <span className="ip-ebar-value" title={`${def.label}: ${now}`}>
          <Icon name={def.icon} />
          {shortToken(now)}
        </span>
        <Btn label={def.more} onClick={() => step(s, 1)} disabled={busy || !more} testId={`ebar-${s}-more`}>
          <Icon name="plus" />
        </Btn>
      </span>
    );
  };
  const swatches = (prop: "color" | "background-color", name: string, icon: "text-colour" | "fill") => {
    const now = currentColour(prop, computed, tokens);
    const items: MenuEntry[] = colourChoices(tokens).map((t) => ({
      label: (
        <span className="ip-ebar-swatch-row">
          <span className="ip-ebar-swatch" style={{ background: t.value }} aria-hidden="true" />
          {tokenLabel(t.name)}
          {now?.name === t.name ? <Icon name="tick" /> : null}
        </span>
      ),
      onSelect: () => onPick(colourChange(prop, t.name)),
      disabled: busy,
    }));
    return (
      <Menu
        key={prop}
        aria-label={name}
        items={items.length ? items : [{ label: "No colour tokens in this project", onSelect: () => undefined, disabled: true }]}
        trigger={
          <button
            type="button"
            className="ip-ebar-btn ip-ebar-colour"
            aria-label={`${name}${now ? `: ${tokenLabel(now.name)}` : ""}`}
            title={now ? `${name}: ${tokenLabel(now.name)}` : name}
            disabled={busy}
            data-testid={`ebar-${prop}`}
          >
            <Icon name={icon} />
            <span className="ip-ebar-swatch" style={{ background: computed?.[prop] ?? "transparent" }} aria-hidden="true" />
          </button>
        }
      />
    );
  };
  const option = (o: BarOption): ReactNode => {
    switch (o) {
      case "edit-text":
        return (
          <Btn key={o} label="Edit text" onClick={() => p.onEditText?.()} disabled={busy} testId="ebar-edit-text">
            <Icon name="text" />
          </Btn>
        );
      case "font-size":
      case "padding":
      case "gap":
      case "radius":
        return stepper(o);
      case "weight": {
        const name = weightLabel(computed?.["font-weight"]);
        return (
          <Menu
            key={o}
            aria-label="Weight"
            items={WEIGHTS.map((w) => ({ label: w.label, onSelect: () => onPick({ prop: "font-weight", value: w.value }), disabled: busy }))}
            trigger={
              <button type="button" className="ip-ebar-btn ip-ebar-menu" aria-label={`Weight: ${name}`} title={`Weight: ${name}`} disabled={busy} data-testid="ebar-weight">
                <Icon name="weight" />
                <span className="ip-ebar-num">{weightShort(computed?.["font-weight"])}</span>
                <Icon name="chevron-down" />
              </button>
            }
          />
        );
      }
      case "color":
        return swatches("color", "Text colour", "text-colour");
      case "fill":
        return swatches("background-color", "Fill", "fill");
      case "align": {
        const now = alignOf(computed);
        return (
          <span className="ip-ebar-group" role="group" aria-label="Alignment" key={o}>
            {ALIGNS.map((a) => (
              <Btn key={a.value} label={a.label} pressed={now === a.value} onClick={() => onPick({ prop: "text-align", value: a.value })} disabled={busy} testId={`ebar-align-${a.value}`}>
                <Icon name={a.icon} />
              </Btn>
            ))}
          </span>
        );
      }
      case "direction": {
        const now = directionOf(computed);
        return (
          <span className="ip-ebar-group" role="group" aria-label="Direction" key={o}>
            <Btn label="Row" pressed={now === "row"} onClick={() => onPick({ prop: "flex-direction", value: "row" })} disabled={busy} testId="ebar-direction-row">
              <Icon name="forward" />
            </Btn>
            <Btn label="Column" pressed={now === "column"} onClick={() => onPick({ prop: "flex-direction", value: "column" })} disabled={busy} testId="ebar-direction-column">
              <Icon name="arrow-down" />
            </Btn>
          </span>
        );
      }
      case "replace-image":
        return (
          <Btn key={o} label="Replace image" onClick={() => p.onReplaceImage?.()} disabled={busy} testId="ebar-replace-image">
            <Icon name="image" />
          </Btn>
        );
      case "fit":
        return (
          <span className="ip-ebar-group" role="group" aria-label="Fit" key={o}>
            {(["cover", "contain"] as const).map((f) => (
              <Btn
                key={f}
                label={f === "cover" ? "Fit: cover" : "Fit: contain"}
                pressed={(computed?.["object-fit"] ?? "").trim() === f}
                onClick={() => onPick({ prop: "object-fit", value: f })}
                disabled={busy}
                testId={`ebar-fit-${f}`}
              >
                <Icon name={f === "cover" ? "fit-cover" : "fit-contain"} />
              </Btn>
            ))}
          </span>
        );
      case "props":
        return picks.length ? (
          <span className="ip-ebar-group" role="group" aria-label="Props" key={o}>
            {picks.map((c) =>
              c.kind === "toggle" ? (
                <button
                  key={c.name}
                  type="button"
                  className="ip-ebar-btn ip-ebar-text"
                  aria-pressed={toggleOn(c)}
                  disabled={busy}
                  onClick={() => void p.props?.onSet(c.name, toggleValue(c, !toggleOn(c)), expectOf(c))}
                  data-testid={`ebar-prop-${c.name}`}
                >
                  {c.name}
                </button>
              ) : (
                <Menu
                  key={c.name}
                  aria-label={c.name}
                  items={(c.values ?? []).map((v) => ({ label: v, onSelect: () => void p.props?.onSet(c.name, selectValue(v), expectOf(c)), disabled: busy }))}
                  trigger={
                    <button type="button" className="ip-ebar-btn ip-ebar-menu" disabled={busy} data-testid={`ebar-prop-${c.name}`}>
                      <span className="ip-ebar-value-label">{c.name}</span> {c.current?.value ?? c.default ?? "–"}
                      <Icon name="chevron-down" />
                    </button>
                  }
                />
              ),
            )}
          </span>
        ) : null;
      case "go-to-component":
        return (
          <Btn key={o} label={`Go to ${label}`} onClick={() => p.onGoToComponent?.({ name: selection.component, file: selection.source?.file ?? "" })} testId="ebar-go-to-component">
            <Icon name="component" />
          </Btn>
        );
      case "edit-component":
        return (
          <button
            key={o}
            type="button"
            className="ip-ebar-btn"
            aria-label="Edit component"
            aria-pressed={!!p.editComponent?.on}
            title="Edit component: changes apply to every usage"
            onClick={() => p.editComponent?.toggle()}
            data-testid="ebar-edit-component"
          >
            <Icon name="edit-component" />
          </button>
        );
    }
  };
  const more: MenuEntry[] = [];
  if (p.onCommand) {
    more.push(
      { label: "Duplicate", shortcut: formatKeys("mod+d"), onSelect: () => p.onCommand?.("duplicate"), disabled: busy },
      { label: p.locked ? "Unlock" : "Lock", shortcut: "L", onSelect: () => p.onCommand?.("lock") },
    );
  }
  if (p.onMakeComponent) more.push({ label: "Make component…", onSelect: () => p.onMakeComponent?.(), disabled: busy });
  if (p.onCommand) more.push({ separator: true }, { label: "Delete", shortcut: "Del", danger: true, onSelect: () => p.onCommand?.("delete"), disabled: busy });

  const style = place ? { left: place.x, top: place.y } : undefined;
  const parts = options.map(option).filter((n) => n !== null);
  return (
    <div className="ip-ebar-layer" ref={layerRef} data-testid="element-bar-layer">
      <div
        key={key}
        ref={barRef}
        className="ip-ebar"
        role="toolbar"
        aria-label={`Quick edits for ${label}`}
        data-testid="element-bar"
        data-kind={kind}
        data-side={place?.side ?? "above"}
        {...(!place || moving ? { "data-away": "" } : {})}
        style={style}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            setDismissed(key);
          }
        }}
      >
        {p.onSelectParent && (
          <Btn label="Select parent" title={`Select parent (${formatKeys(shortcutKeys("select-parent"))})`} onClick={() => p.onSelectParent?.()} testId="ebar-select-parent">
            <Icon name="select-parent" />
          </Btn>
        )}
        <span className="ip-ebar-chip" title={selection.label}>
          {label}
        </span>
        {parts.length > 0 && <Sep />}
        {parts}
        {more.length > 0 && <Sep />}
        {more.length > 0 && (
          <Menu
            aria-label="More actions"
            align="end"
            items={more}
            trigger={
              <button type="button" className="ip-ebar-btn" aria-label="More actions" title="More actions" data-testid="ebar-more">
                <Icon name="more" />
              </button>
            }
          />
        )}
      </div>
    </div>
  );
}
