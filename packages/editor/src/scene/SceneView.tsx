/**
 * The draft host's renderer (DR-7): a scene drawn as DOM, mounted once. Each layer reads only its own record and child
 * list from the store, so an op re-renders the layers it changed and nothing remounts. Components draw from the
 * wireframe kit (the project's own bundle is not loaded yet: shortcut, a placeholder box with its name; upgrade with the
 * component bundle in DR-6). Tokens draw as `var(--<token>)`: the host page carries the project's token sheet.
 */
import { type CSSProperties, memo, useSyncExternalStore } from "react";
import { WIREFRAME_COMPONENTS, WireframeRoot } from "@inspa/kit/wireframe";
import "@inspa/kit/wireframe.css";
import type { Layer, Style, ValueRef } from "@inspa/protocol";
import { isGroup } from "./arrange.js";
import { ExpandButton } from "../frames/ExpandButton.js";
import { isDrawnScreen } from "./alone.js";
import { isHollow } from "./draw.js";
import { arrowHead, drawingName } from "./message.js";
import { strokePath } from "./stroke.js";
import { relativeTime } from "../history/turns.js";
import type { HostStore } from "./hostStore.js";

/** The app's render of a project component (its Library harness URL), when the host can serve one: the editor sets it. */
type ProjectSrc = (c: { name: string; file: string }, props: Record<string, string | boolean>) => string | null;
let projectSrc: ProjectSrc | null = null;
export function setProjectComponentSrc(f: ProjectSrc | null): void {
  projectSrc = f;
}

/** A token is the project's CSS custom property by its listed name (`--color-accent`; `color-accent` is taken as the same). */
export const tokenVar = (name: string): string => `var(${name.startsWith("--") ? name : `--${name}`})`;
const ref = (v: ValueRef | undefined): string | undefined => (!v ? undefined : "token" in v ? tokenVar(v.token) : v.value);
const px = (v: ValueRef | undefined): string | undefined => {
  const r = ref(v);
  return r && /^-?\d+(\.\d+)?$/.test(r) ? `${r}px` : r;
};

/** The kinds that are only a stroke: no box, no fill, no outline on their layer; the colour and width go on the line itself. */
export const STROKE_ONLY: ReadonlySet<string> = new Set(["pencil", "path", "line", "arrow"]);

/** A stroke's colour and width for the svg (the layer's own tokens; the selection blue by default: it reads on the canvas and on a screen, in both themes). */
function strokeOf(s: Style | undefined): {
  stroke: string;
  strokeWidth: number;
  opacity?: number;
} {
  return {
    stroke: ref(s?.stroke) ?? "var(--sel)",
    strokeWidth: s?.strokeWidth ?? 1.5,
    ...(s?.opacity !== undefined ? { opacity: s.opacity } : {}),
  };
}

function paint(s: Style | undefined): CSSProperties {
  if (!s) return {};
  return {
    background: ref(s.fill),
    borderRadius: px(s.radius),
    boxShadow: ref(s.shadow),
    opacity: s.opacity,
    ...(s.stroke
      ? {
          outline: `${s.strokeWidth ?? 1}px solid ${ref(s.stroke)}`,
          outlineOffset: `-${s.strokeWidth ?? 1}px`,
        }
      : {}),
  };
}

function place(l: Layer, inFlow: boolean): CSSProperties {
  const { x, y, w, h, rotation } = l.box;
  return {
    position: inFlow ? "relative" : "absolute",
    ...(inFlow ? {} : { left: x, top: y }),
    width: l.sizing?.w === "fill" ? "100%" : l.sizing?.w === "hug" ? "max-content" : w,
    height: l.sizing?.h === "fill" ? "100%" : l.sizing?.h === "hug" ? "auto" : h,
    ...(rotation ? { transform: `rotate(${rotation}deg)` } : {}),
    boxSizing: "border-box",
    ...(l.hidden ? { display: "none" } : {}),
  };
}

function layout(l: Layer): CSSProperties {
  if (l.kind !== "frame" || !l.layout || l.layout.mode === "free") return {};
  if (l.layout.mode === "stack")
    return {
      display: "flex",
      flexDirection: l.layout.direction,
      flexWrap: l.layout.wrap ? "wrap" : "nowrap",
      alignItems: l.layout.align === "stretch" ? "stretch" : l.layout.align,
      gap: px(l.layout.gap),
      padding: px(l.layout.padding),
    };
  return {
    display: "grid",
    gridTemplateColumns: l.layout.columns,
    gridTemplateRows: l.layout.rows,
    gap: px(l.layout.gap),
  };
}

/** How a text layer's words are set, on the canvas and in the field they are typed in. */
export function textLook(layer: Extract<Layer, { kind: "text" }>): CSSProperties {
  const type = ref(layer.typeStyle);
  // A bare size is only that; anything longer is a whole font.
  const sized = type && (/^[\d.]+px$/.test(type) || /size/.test(type));
  return {
    color: ref(layer.color),
    fontSize: 14,
    lineHeight: 1.35,
    ...(type && (sized ? { fontSize: type } : { font: type })),
    ...(layer.bold ? { fontWeight: 700 } : {}),
    ...(layer.italic ? { fontStyle: "italic" } : {}),
    ...(layer.underline ? { textDecoration: "underline" } : {}),
    ...(layer.align ? { textAlign: layer.align } : {}),
    whiteSpace: layer.sizing?.w === "hug" ? "pre" : "pre-wrap",
    overflowWrap: "break-word",
  };
}

/** How a note's words are set: never under 11 px on screen, however far away. */
export function noteLook(layer: Extract<Layer, { kind: "note" }>): CSSProperties {
  const k = layer.scale ?? 1;
  return {
    padding: 12 * k,
    fontFamily: "var(--sans)",
    fontSize: `max(${13.5 * k}px, calc(11 * var(--ed-px, 1px)))`,
    lineHeight: 1.33,
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    // allow-raw-hex: the sticky note's own shadow, as its palette below
    boxShadow: "0 1px 3px rgb(0 0 0 / 0.14)",
  };
}

/** A text layer's words: whole-layer bold/italic/underline/align, a list (one item per line) and a link. */
function TextBody({ layer }: { layer: Extract<Layer, { kind: "text" }> }) {
  const style: CSSProperties = { ...textLook(layer), display: "block" };
  const List = layer.listStyle === "number" ? "ol" : layer.listStyle === "bullet" ? "ul" : null;
  const words = List ? (
    <List style={{ margin: 0, paddingLeft: "1.25em" }}>
      {layer.text.split("\n").map((t, i) => (
        <li key={i}>{t}</li>
      ))}
    </List>
  ) : (
    layer.text
  );
  // The editor's CSS makes the link unclickable (`.ed-draw a`); in the host page it navigates.
  return (
    <span style={style}>
      {layer.href ? (
        <a href={layer.href} rel="noreferrer" style={{ color: "inherit", textDecoration: "inherit" }}>
          {words}
        </a>
      ) : (
        words
      )}
    </span>
  );
}

/** A line, and round it what the pointer takes for it: a thin line is easy to hit. */
const Stroke = ({ d }: { d: string }) => (
  <>
    <path d={d} strokeLinecap="round" strokeLinejoin="round" />
    <path className="ed-hit" d={d} stroke="transparent" />
  </>
);

function Body({ layer }: { layer: Layer }) {
  switch (layer.kind) {
    case "text":
      return <TextBody layer={layer} />;
    case "note":
      // A note is a yellow slip in both themes: its words are dark ink, not the theme's.
      return (
        <span style={{ color: "var(--sticky-ink)" }}>
          {layer.text}
          {(layer.author || layer.at) && (
            <span className="ed-note-by">{[layer.author, layer.at && relativeTime(Date.parse(layer.at))].filter(Boolean).join(", ")}</span>
          )}
        </span>
      );
    case "image":
      return (
        <img
          src={layer.src}
          alt={layer.alt ?? ""}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            display: "block",
          }}
        />
      );
    case "path":
      return (
        <svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${layer.box.w} ${layer.box.h}`}
          fill="none"
          {...strokeOf(layer.style)}
          aria-hidden="true"
          overflow="visible"
        >
          <path d={layer.d} />
        </svg>
      );
    case "pencil":
      return (
        <svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${layer.box.w} ${layer.box.h}`}
          fill="none"
          {...strokeOf(layer.style)}
          aria-hidden="true"
          overflow="visible"
        >
          <Stroke d={strokePath(layer.points)} />
        </svg>
      );
    case "line":
    case "arrow": {
      const [a, b] = layer.points;
      return (
        <svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${layer.box.w} ${layer.box.h}`}
          fill="none"
          {...strokeOf(layer.style)}
          aria-hidden="true"
          overflow="visible"
        >
          <Stroke d={`M${a[0]} ${a[1]}L${b[0]} ${b[1]}`} />
          {layer.kind === "arrow" && (
            <polyline
              strokeLinecap="round"
              strokeLinejoin="round"
              points={arrowHead([a, b], layer.style?.strokeWidth)
                .map((p) => p.join(","))
                .join(" ")}
            />
          )}
        </svg>
      );
    }
    case "component": {
      const c = WIREFRAME_COMPONENTS.find((x) => x.name === layer.component);
      // A project component (#1794): the app's own render of it (the Library's harness page), where the host has one.
      const src =
        !c && layer.from ? (projectSrc?.({ name: layer.component, file: layer.from }, (layer.props ?? {}) as Record<string, string | boolean>) ?? null) : null;
      if (src)
        return (
          <iframe
            src={src}
            title={layer.component}
            tabIndex={-1}
            data-scene-component={layer.component}
            style={{ width: "100%", height: "100%", border: 0, display: "block", pointerEvents: "none", background: "white" }}
          />
        );
      if (!c) return <span className="inspa-draft-missing">{layer.component}</span>;
      const C = c.component;
      return (
        <WireframeRoot style={{ width: "100%", height: "100%", pointerEvents: "none" }}>
          <C size={{ width: "100%", height: "100%" }} {...(layer.props as object | undefined)} />
        </WireframeRoot>
      );
    }
    case "rect":
    case "ellipse":
      // Only the outline of an empty shape takes the pointer: what it goes round can still be picked.
      return isHollow(layer) ? (
        <svg width="100%" height="100%" fill="none" stroke="transparent" aria-hidden="true" overflow="visible">
          {layer.kind === "rect" ? <rect className="ed-hit" width="100%" height="100%" /> : <ellipse className="ed-hit" cx="50%" cy="50%" rx="50%" ry="50%" />}
        </svg>
      ) : null;
    default:
      return null;
  }
}

// allow-raw-hex: the sticky-note palette is data the master doc fixes (E16 › DR-13), not editor chrome
export const NOTE_FILL = { yellow: "#fde9a8", blue: "#cfe3fb", green: "#d6f0dc", pink: "#f7d4e2", grey: "#e3e1da" } as const;

const Node = memo(function Node({
  store,
  id,
  inFlow,
  onExpand,
}: {
  store: HostStore;
  id: string;
  inFlow: boolean;
  onExpand?: ((id: string) => void) | undefined;
}) {
  const layer = useSyncExternalStore(store.subscribe, () => store.scene().layers[id]);
  const kids = useSyncExternalStore(store.subscribe, () => store.scene().children[id]);
  const selected = useSyncExternalStore(store.subscribe, () => store.selection().includes(id));
  if (!layer) return null;
  // A frame drawn on the canvas (top level) is a screen on paper, with its name over it. Frames inside it
  // stay neutral wireframes. This is the editor's look only; nothing of it is written to code.
  const sketch = isDrawnScreen(layer);
  const flow = layer.kind === "frame" && !!layer.layout && layer.layout.mode !== "free";
  const style: CSSProperties = {
    ...place(layer, inFlow),
    ...(STROKE_ONLY.has(layer.kind)
      ? {}
      : paint(
          layer.kind === "note"
            ? {
                fill: { value: NOTE_FILL[layer.color ?? "yellow"] },
                ...layer.style,
              }
            : layer.style,
        )),
    ...layout(layer),
    ...(layer.kind === "ellipse" ? { borderRadius: "50%" } : {}),
    ...(layer.kind === "frame" && layer.clip ? { overflow: "hidden" } : {}),
    ...(layer.kind === "note" ? { ...noteLook(layer), overflow: "hidden" } : {}),
    ...(sketch
      ? {
          background: "var(--sketch-frame-bg)",
          color: "var(--sketch-frame-ink)",
          outline: `calc(1 * var(--ed-px, 1px)) ${layer.used ? "dashed" : "solid"} var(--sketch-frame-line)`,
          outlineOffset: 0,
        }
      : {}),
    ...(selected ? { boxShadow: "0 0 0 1.5px var(--sel)" } : {}),
  };
  return (
    <div
      data-layer={id}
      data-kind={layer.kind}
      data-sketch={sketch || undefined}
      data-open={isHollow(layer) || isGroup(layer) || undefined}
      data-selected={selected || undefined}
      style={style}
    >
      {sketch && (
        <>
          <span className="ed-sketch-tag" data-testid="scene-sketch-tag">
            {drawingName(store.scene(), layer)}
            <i>Drawing</i>
          </span>
          {onExpand && <ExpandButton name={drawingName(store.scene(), layer)} onClick={() => onExpand(id)} />}
        </>
      )}
      <Body layer={layer} />
      {kids?.map((c) => (
        <Node key={c} store={store} id={c} inFlow={flow} />
      ))}
    </div>
  );
});

/** The whole draft: every layer drawn on the canvas, at its own box. `onExpand` opens a drawn screen alone. */
export function SceneView({ store, onExpand }: { store: HostStore; onExpand?: (id: string) => void }) {
  const roots = useSyncExternalStore(store.subscribe, () => store.scene().children[""]);
  const tokens = useSyncExternalStore(store.subscribe, store.tokens) as CSSProperties;
  const motionCss = useSyncExternalStore(store.subscribe, store.motionCss);
  return (
    <div data-scene style={{ position: "relative", width: "100%", height: "100%", ...tokens }}>
      {motionCss && <style data-draft-motion>{motionCss}</style>}
      {roots?.map((id) => (
        <Node key={id} store={store} id={id} inFlow={false} onExpand={onExpand} />
      ))}
    </div>
  );
}
