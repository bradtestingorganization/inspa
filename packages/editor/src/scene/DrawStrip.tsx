/** The draw tools over the tool bar: a shape to draw, a component from the library, a note, the colour, and Done. */
import { useEffect, useRef, useState } from "react";
import type { SceneOp } from "@inspa/protocol";
import { panelLink } from "../panels/panelLink.js";
import { useView, useViewApi } from "../stores.js";
import { tip } from "../surfaces/tips.js";
import { CANVAS_ORIGIN, canvasScene } from "./canvasScene.js";
import { TOOLS } from "./draw.js";
import { DrawIcon } from "./drawIcons.js";
import { drawings, INKS, useDrawings } from "./message.js";
import { STROKE_ONLY } from "./SceneView.js";
import { applyOp, readScene } from "./yscene.js";

export function DrawStrip() {
  const view = useViewApi();
  const draw = useView((s) => s.draw);
  const locked = useView((s) => s.drawLocked);
  const ink = useDrawings((s) => s.ink);
  const [colours, setColours] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const dot = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!colours) return;
    wrap.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const away = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setColours(false);
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [colours]);

  /** The colour for what is drawn next, and for what is picked. */
  const pickInk = (hex: string) => {
    drawings.setState({ ink: hex });
    setColours(false);
    dot.current?.focus();
    const { doc } = canvasScene();
    const { layers } = readScene(doc);
    const ops = view.getState().drawSelection.flatMap(({ id }): SceneOp[] => {
      const l = layers[id];
      if (!l) return [];
      if (l.kind === "text") return [{ op: "update", id, patch: { color: { value: hex } } }];
      if (STROKE_ONLY.has(l.kind) || l.kind === "rect" || l.kind === "ellipse")
        return [{ op: "update", id, patch: { style: { ...l.style, stroke: { value: hex } } } }];
      return [];
    });
    if (ops.length) doc.transact(() => ops.forEach((op) => applyOp(doc, op, CANVAS_ORIGIN)), CANVAS_ORIGIN);
  };

  const button = ({ tool, label, key }: (typeof TOOLS)[number]) => (
    <button
      key={tool}
      type="button"
      className="v-ib"
      aria-pressed={draw === tool}
      aria-label={label}
      {...tip(label, key)}
      data-testid={`composer-draw-${tool}`}
      onClick={() => view.getState().setDraw(tool)}
      // A double-click locks the tool (Q or ⇧ at the end of a gesture do too); the dot says it is locked.
      onDoubleClick={() => view.getState().setDraw(tool, true)}
      data-locked={draw === tool && locked ? "" : undefined}
    >
      <DrawIcon tool={tool} />
    </button>
  );
  const [note, ...shapes] = [...TOOLS].reverse();
  return (
    <div className="ed-tools-row ed-tools-draw" role="toolbar" aria-label="Draw tools" data-testid="composer-draw-strip">
      {shapes.reverse().map(button)}
      <i aria-hidden="true" />
      <button
        type="button"
        className="v-ib"
        aria-label="Component"
        {...tip("Component, from the library")}
        data-testid="composer-draw-component"
        onClick={() => panelLink(view)?.getState().setOpen("library")}
      >
        <DrawIcon tool="component" />
      </button>
      {button(note!)}
      <i aria-hidden="true" />
      <span className="ed-ink" ref={wrap}>
        <button
          ref={dot}
          type="button"
          className="v-ib"
          aria-label={`Colour: ${INKS.find((k) => k.hex === ink)?.name}`}
          aria-haspopup="true"
          aria-expanded={colours}
          {...tip("Colour")}
          data-testid="composer-draw-colour"
          onClick={() => setColours(!colours)}
        >
          <b style={{ background: ink }} />
        </button>
        {colours && (
          <span
            className="ed-tools-row ed-inks"
            role="radiogroup"
            aria-label="Colour"
            onKeyDown={(e) => {
              const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
              if (e.key === "Escape") {
                e.stopPropagation();
                setColours(false);
                dot.current?.focus();
              } else if (by) {
                e.preventDefault();
                e.stopPropagation();
                const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button")];
                all[(all.indexOf(e.target as HTMLElement) + by + all.length) % all.length]!.focus();
              }
            }}
          >
            {INKS.map(({ name, hex }) => (
              // biome-ignore lint/a11y/useSemanticElements: a swatch button in a radio group, picked with one press
              <button
                key={hex}
                type="button"
                role="radio"
                className="v-ib"
                aria-checked={ink === hex}
                aria-label={name}
                tabIndex={ink === hex ? 0 : -1}
                data-testid={`composer-draw-ink-${name.toLowerCase()}`}
                onClick={() => pickInk(hex)}
              >
                <b style={{ background: hex }} />
              </button>
            ))}
          </span>
        )}
      </span>
      <button
        type="button"
        className="ed-tool ed-draw-done"
        data-testid="composer-draw-done"
        onClick={() => {
          view.getState().leaveDraw();
          view.getState().setDrawSelection([]);
        }}
      >
        Done
      </button>
    </div>
  );
}
