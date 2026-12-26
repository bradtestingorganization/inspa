/** The draw tools over the tool bar: a shape to draw, a component from the library, a note, the colour, and Done. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { NOTE_COLORS, type Layer, type SceneOp } from "@inspa/protocol";
import { libraryStore } from "../system/libraryView.js";
import { useView, useViewApi } from "../stores.js";
import { tip } from "../surfaces/tips.js";
import { CANVAS_ORIGIN, canvasScene } from "./canvasScene.js";
import { CLICK_SIZE, TEXT_SIZE, TOOLS } from "./draw.js";
import { DrawIcon } from "./drawIcons.js";
import { farScale, inkFor, strokeOf, tint } from "./gesture.js";
import { drawings, INKS, NOTE_SIZES, TEXT_SIZES, useDrawings, WIDTHS, type NoteColor } from "./message.js";
import { NOTE_FILL, STROKE_ONLY } from "./SceneView.js";
import { applyOp, readScene } from "./yscene.js";

export function DrawStrip() {
  const view = useViewApi();
  const draw = useView((s) => s.draw);
  const locked = useView((s) => s.drawLocked);
  const { ink, width, filled, textSize, noteColor, noteSize } = useDrawings((s) => s);
  const picked = useView((s) => s.drawSelection);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const dot = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    wrap.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const away = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    // Before the canvas hears it: Esc closes this, the tool stays in hand.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      dot.current?.focus();
    };
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", esc, true);
    };
  }, [open]);

  /** What it sets is for the tool in hand, and for what is picked. */
  const kinds = new Set(draw ? [draw] : picked.map((r) => r.kind));
  const any = (...k: string[]) => k.some((x) => kinds.has(x as never));
  const notes = any("note") && kinds.size === 1;

  /** Changes the picked drawings, one step of Undo. */
  const change = (patch: (l: Layer) => Record<string, unknown> | null) => {
    const { doc } = canvasScene();
    const { layers } = readScene(doc);
    const ops = view.getState().drawSelection.flatMap(({ id }): SceneOp[] => {
      const p = layers[id] ? patch(layers[id]) : null;
      return p ? [{ op: "update", id, patch: p }] : [];
    });
    if (ops.length) doc.transact(() => ops.forEach((op) => applyOp(doc, op, CANVAS_ORIGIN)), CANVAS_ORIGIN);
  };
  const shape = (l: Layer) => l.kind === "rect" || l.kind === "ellipse";
  const pickInk = (hex: string) => {
    drawings.setState({ ink: hex });
    change((l) => {
      if (l.kind === "text") return { color: { value: hex } };
      if (!shape(l) && !STROKE_ONLY.has(l.kind)) return null;
      return { style: { ...l.style, stroke: { value: hex }, ...(shape(l) && l.style?.fill && "value" in l.style.fill ? { fill: { value: tint(hex) } } : {}) } };
    });
  };
  // As a new one drawn now would be: from far away the same pick is more pixels.
  const zoom = () => view.getState().camera.zoom;
  const pickWidth = (to: number) => {
    drawings.setState({ width: to });
    change((l) =>
      shape(l) || STROKE_ONLY.has(l.kind)
        ? { style: { ...l.style, strokeWidth: strokeOf(l.name === "Highlighter" ? "highlighter" : l.kind, to, zoom()) } }
        : null,
    );
  };
  const pickFill = (on: boolean) => {
    drawings.setState({ filled: on });
    change((l) => {
      if (!shape(l)) return null;
      const { fill: _, ...style } = l.style ?? {};
      const line = l.style?.stroke && "value" in l.style.stroke ? l.style.stroke.value : ink;
      return { style: on ? { ...style, fill: { value: tint(line) } } : style };
    });
  };
  const pickSize = (to: number) => {
    drawings.setState({ textSize: to });
    change((l) => {
      if (l.kind !== "text") return null;
      const was = (l.typeStyle && "value" in l.typeStyle && Number.parseFloat(l.typeStyle.value)) || TEXT_SIZE;
      const px = Math.round(to * (l.parent ? 1 : farScale(zoom())) * 10) / 10;
      return { typeStyle: { value: `${px}px` }, box: { ...l.box, w: Math.round((l.box.w * px) / was), h: Math.round((l.box.h * px) / was) } };
    });
  };
  const pickNoteSize = (to: number) => {
    drawings.setState({ noteSize: to });
    const scale = to * farScale(zoom());
    const { w, h } = CLICK_SIZE.note;
    change((l) => (l.kind === "note" ? { scale, box: { ...l.box, w: Math.round(w * scale), h: Math.round(h * scale) } } : null));
  };
  const pickNote = (color: NoteColor) => {
    drawings.setState({ noteColor: color });
    change((l) => (l.kind === "note" ? { color } : null));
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
      // A double-click locks the tool (Q does too); the dot says it is locked.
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
        onClick={() => libraryStore(view).getState().go({ at: "insert" })}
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
          aria-label={`Color: ${notes ? noteColor : INKS.find((k) => k.hex === ink)?.name}`}
          aria-haspopup="true"
          aria-expanded={open}
          {...tip(notes ? "Color and size" : "Color and line")}
          data-testid="composer-draw-colour"
          onClick={() => setOpen(!open)}
        >
          <b style={{ background: notes ? NOTE_FILL[noteColor] : inkFor(draw, ink) }} />
        </button>
        {open && (
          <span className="ed-tools-row ed-inks">
            {notes ? (
              <>
                <Choices
                  label="Color"
                  now={noteColor}
                  pick={pickNote}
                  all={NOTE_COLORS.map((c) => ({ id: c, name: c[0]!.toUpperCase() + c.slice(1), show: <b style={{ background: NOTE_FILL[c] }} /> }))}
                />
                <Choices
                  label="Note size"
                  now={noteSize}
                  pick={pickNoteSize}
                  all={NOTE_SIZES.map(({ name, by }) => ({ id: by as number, name, show: <span>{name[0]}</span> }))}
                />
              </>
            ) : (
              <>
                <Choices
                  label="Color"
                  now={ink}
                  pick={pickInk}
                  all={INKS.map(({ name, hex }) => ({ id: hex as string, name, show: <b style={{ background: hex }} /> }))}
                />
                {!any("text") && (
                  <Choices
                    label="Thickness"
                    now={width}
                    pick={pickWidth}
                    all={WIDTHS.map(({ name, px }) => ({ id: px as number, name, show: <em style={{ height: Math.max(1.5, px * 0.8) }} /> }))}
                  />
                )}
                {any("rect", "ellipse") && (
                  <Choices
                    label="Inside"
                    now={filled}
                    pick={pickFill}
                    all={[
                      { id: false, name: "Empty", show: <b className="ed-ink-shape" style={{ color: ink }} /> },
                      { id: true, name: "Filled", show: <b className="ed-ink-shape" style={{ color: ink, background: tint(ink) }} /> },
                    ]}
                  />
                )}
                {any("text") && (
                  <Choices
                    label="Text size"
                    now={textSize}
                    pick={pickSize}
                    all={TEXT_SIZES.map(({ name, px }, i) => ({ id: px as number, name, show: <span style={{ fontSize: 11 + i * 4 }}>A</span> }))}
                  />
                )}
              </>
            )}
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

/** One row of the colour button's panel: one of `all` is on. Arrows walk it, and picking keeps the panel open. */
function Choices<T extends string | number | boolean>({
  label,
  all,
  now,
  pick,
}: {
  label: string;
  all: readonly { id: T; name: string; show: ReactNode }[];
  now: T;
  pick: (id: T) => void;
}) {
  return (
    <span
      role="radiogroup"
      aria-label={label}
      onKeyDown={(e) => {
        const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!by) return;
        e.preventDefault();
        e.stopPropagation();
        const each = [...e.currentTarget.querySelectorAll<HTMLElement>("button")];
        each[(each.indexOf(e.target as HTMLElement) + by + each.length) % each.length]!.focus();
      }}
    >
      {all.map(({ id, name, show }, i) => (
        // biome-ignore lint/a11y/useSemanticElements: a swatch button in a radio group, picked with one press
        <button
          key={String(id)}
          type="button"
          role="radio"
          className="v-ib"
          aria-checked={now === id}
          aria-label={name}
          {...tip(name)}
          tabIndex={now === id || (!i && !all.some((x) => x.id === now)) ? 0 : -1}
          data-testid={`composer-draw-${label === "Color" ? "ink" : label.toLowerCase().replace(" ", "-")}-${name.toLowerCase()}`}
          onClick={() => pick(id)}
        >
          {show}
        </button>
      ))}
    </span>
  );
}
