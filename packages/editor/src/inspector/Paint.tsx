/** Colours by hand: the swatch that opens the computer's own colour picker, and the gradient editor. */
import "./paint.css";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { tip } from "../surfaces/tips.js";
import { asField, canBe, colourCode, previewOf } from "./designModel.js";
import { Field } from "./Field.js";
import { hexOf, type FieldValue, type Token } from "./fieldModel.js";
import { addStop, gradientCss, widestGap, type Gradient } from "./paintModel.js";
import { Seg } from "./Seg.js";

/** A CSS colour as `#rrggbb`, which is all a colour input takes, and its alpha as two more digits ("" when solid). */
function hexParts(css: string): { hex: string; alpha: string } {
  let hex = hexOf(css);
  if (!hex && typeof document !== "undefined") {
    // `oklch(…)`, or a name: the browser says what it is by painting it.
    const c = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext?.("2d", { willReadFrequently: true });
    if (c) {
      c.fillStyle = css;
      c.fillRect(0, 0, 1, 1);
      hex = `#${[...c.getImageData(0, 0, 1, 1).data].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
    }
  }
  if (!hex) return { hex: "#000000", alpha: "" }; // allow-raw-hex: a colour input needs one
  if (hex.length === 4) hex = `#${[...hex.slice(1)].map((c) => c + c).join("")}`;
  const alpha = hex.slice(7);
  return { hex: hex.slice(0, 7), alpha: alpha === "ff" ? "" : alpha };
}

/** The colour, and a click away from another: shown on the page while the picker is open, written when it closes. */
export function ColourSwatch({
  name,
  value,
  testId,
  onPreview,
  onCommit,
  onRevert,
}: {
  name: string;
  value: string;
  testId?: string;
  onPreview: (css: string) => void;
  onCommit: (css: string) => void;
  onRevert: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { hex, alpha } = hexParts(value);
  const [draft, setDraft] = useState<string | null>(null);
  const latest = useRef({ alpha, onCommit });
  latest.current = { alpha, onCommit };
  // React's onChange is the input event; the picker closing is the browser's own `change`.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const done = () => {
      setDraft(null);
      // One of no colour at all becomes solid.
      latest.current.onCommit(el.value + (latest.current.alpha === "00" ? "" : latest.current.alpha));
    };
    el.addEventListener("change", done);
    return () => el.removeEventListener("change", done);
  }, []);
  return (
    <label className="v-sw ed-design-sw ed-sw-pick" style={{ background: draft ?? value }}>
      <input
        ref={input}
        type="color"
        aria-label={`Pick ${name.toLowerCase()}`}
        data-testid={testId}
        value={draft?.slice(0, 7) ?? hex}
        onChange={(e) => {
          const next = e.target.value + (alpha === "00" ? "" : alpha);
          setDraft(next);
          onPreview(next);
        }}
        onBlur={() => {
          if (draft === null) return;
          setDraft(null);
          onRevert();
        }}
      />
    </label>
  );
}

const KINDS = [
  { id: "linear", label: "Straight" },
  { id: "radial", label: "Round" },
] as const;

const pct = (n: number) => Math.min(100, Math.max(0, Math.round(n)));

/** What a change writes, and what the page shows meanwhile. */
export interface PaintEdit {
  value: string;
  preview: string;
}

/**
 * A gradient: its bar with a handle for each colour (drag, or ← →; Delete takes one away; a click on the bar adds one),
 * its direction, and the picked handle's colour and place. A colour that is one of the project's keeps its name in the code.
 */
export function GradientEditor({
  value,
  colours,
  disabled,
  onPreview,
  onCommit,
  onRevert,
}: {
  value: Gradient;
  colours: readonly Token[];
  disabled?: boolean;
  onPreview: (e: PaintEdit) => void;
  onCommit: (e: PaintEdit, said: string) => void;
  onRevert: () => void;
}) {
  const [draft, setDraft] = useState<Gradient | null>(null);
  const [at, setAt] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; moved: boolean } | null>(null);
  const key = gradientCss(value);
  // The page has it now.
  useEffect(() => setDraft(null), [key]);
  const g = draft ?? value;
  const picked = Math.min(at, g.stops.length - 1);
  const stop = g.stops[picked]!;

  const paint = (color: string) => colourCode(color, colours);
  const editOf = (next: Gradient): PaintEdit => ({
    value: gradientCss(next, paint),
    preview: gradientCss(next, (c) => previewOf(asField(c, colours, "colour"))),
  });
  const show = (next: Gradient) => {
    setDraft(next);
    onPreview(editOf(next));
  };
  /** Writes `next`, its colours in order of place; `keep` is the one that stays picked. */
  const commit = (next: Gradient, said: string, keep = next.stops[picked]) => {
    if (gradientCss(next) === key) {
      setDraft(null);
      return onRevert();
    }
    const stops = [...next.stops].sort((a, b) => a.at - b.at);
    setAt(Math.max(0, stops.indexOf(keep!)));
    setDraft({ ...next, stops });
    onCommit(editOf(next), said);
  };
  const withStop = (change: Partial<Gradient["stops"][number]>): Gradient => ({
    ...g,
    stops: g.stops.map((s, i) => (i === picked ? { ...s, ...change } : s)),
  });
  const add = (place: number) => {
    const next = addStop(g, place);
    commit(next, "color added", next.stops.at(-1));
  };
  const remove = () => {
    if (g.stops.length < 3) return;
    commit({ ...g, stops: g.stops.filter((_, i) => i !== picked) }, "color removed", g.stops[picked - 1] ?? g.stops[1]);
  };
  const placeOf = (e: ReactPointerEvent) => {
    const r = bar.current!.getBoundingClientRect();
    return pct(((e.clientX - r.left) / (r.width || 1)) * 100);
  };
  const move = (e: ReactPointerEvent) => {
    if (drag.current?.pointer !== e.pointerId) return;
    const to = placeOf(e);
    if (to === stop.at) return;
    drag.current.moved = true;
    show(withStop({ at: to }));
  };
  const drop = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (d?.pointer !== e.pointerId) return;
    drag.current = null;
    if (d.moved) commit(g, "moved");
  };
  const onKey = (e: ReactKeyboardEvent) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    if (step) {
      e.preventDefault();
      show(withStop({ at: pct(stop.at + step * (e.shiftKey ? 10 : 1)) }));
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      remove();
    } else if (e.key === "Escape" && draft) {
      e.preventDefault();
      e.stopPropagation();
      drag.current = null;
      setDraft(null);
      onRevert();
    }
  };
  const px = (v: FieldValue) => (typeof v !== "symbol" && "raw" in v ? parseFloat(v.raw) : NaN);
  // The bar always runs left to right, whatever the gradient's own direction is.
  const strip = gradientCss({ ...g, kind: "linear", angle: 90 }, (c) => previewOf(asField(c, colours, "colour")));
  const colour = asField(stop.color, colours, "colour");
  return (
    <div className="ed-g1" data-testid="editor-gradient">
      <div className="ed-grad">
        <div
          ref={bar}
          className="ed-grad-bar"
          data-testid="editor-gradient-bar"
          onPointerDown={(e) => {
            if (disabled || e.button !== 0 || e.target !== e.currentTarget) return;
            add(placeOf(e));
          }}
        >
          <span className="ed-grad-paint" style={{ backgroundImage: strip }} aria-hidden="true" />
          {g.stops.map((s, i) => (
            <button
              key={i}
              type="button"
              role="slider"
              className="ed-grad-stop"
              aria-label={`Color ${i + 1}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={s.at}
              aria-current={i === picked}
              data-testid="editor-gradient-stop"
              disabled={disabled}
              style={{ left: `${s.at}%`, ["--stop" as string]: previewOf(asField(s.color, colours, "colour")) }}
              onFocus={() => setAt(i)}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                setAt(i);
                drag.current = { pointer: e.pointerId, moved: false };
                e.currentTarget.setPointerCapture?.(e.pointerId);
              }}
              onPointerMove={move}
              onPointerUp={drop}
              onPointerCancel={drop}
              onKeyDown={onKey}
              onKeyUp={(e) => /^Arrow/.test(e.key) && draft && commit(g, "moved")}
              onBlur={() => draft && !drag.current && gradientCss(g) !== key && commit(g, "moved")}
            />
          ))}
        </div>
        <button
          type="button"
          className="ed-grad-b"
          aria-label="Add a color"
          {...tip("Add a color")}
          disabled={disabled}
          data-testid="editor-gradient-add"
          onClick={() => add(widestGap(g))}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true">
            <path d="M8 3v10M3 8h10" />
          </svg>
        </button>
        <button
          type="button"
          className="ed-grad-b"
          aria-label="Remove this color"
          {...tip("Remove this color")}
          disabled={disabled || g.stops.length < 3}
          data-testid="editor-gradient-remove"
          onClick={remove}
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" aria-hidden="true">
            <path d="M3 8h10" />
          </svg>
        </button>
      </div>
      <div className="ed-grad-row">
        <div className="ed-design-field">
          <ColourSwatch
            name={`color ${picked + 1}`}
            value={previewOf(colour)}
            onPreview={(c) => show(withStop({ color: c }))}
            onCommit={(c) => commit(withStop({ color: c }), "color")}
            onRevert={() => (setDraft(null), onRevert())}
          />
          <Field
            key={picked}
            label=""
            name={`Color ${picked + 1}`}
            value={colour}
            tokens={colours}
            note={null}
            testId="editor-field-stop-color"
            onPreview={(v) => show(withStop({ color: previewOf(v) }))}
            onRevert={() => (setDraft(null), onRevert())}
            onCommit={(v) => (canBe("color", previewOf(v)) ? commit(withStop({ color: previewOf(v) }), "color") : Promise.reject({ reason: "value" }))}
          />
        </div>
        <Field
          key={`at-${picked}`}
          label=""
          name={`Color ${picked + 1} place`}
          value={{ raw: `${stop.at}px` }}
          note="%"
          testId="editor-field-stop-at"
          onPreview={(v) => Number.isFinite(px(v)) && show(withStop({ at: pct(px(v)) }))}
          onRevert={() => (setDraft(null), onRevert())}
          onCommit={(v) => Number.isFinite(px(v)) && commit(withStop({ at: pct(px(v)) }), "moved")}
        />
      </div>
      <div className="v-g2">
        <Seg
          label="Gradient shape"
          testId="editor-gradient-kind"
          options={KINDS}
          value={g.kind}
          disabled={disabled ?? false}
          onChange={(kind) => commit({ ...g, kind, shape: "" }, kind === "linear" ? "straight" : "round")}
        />
        {g.kind === "linear" && (
          <Field
            label="Angle"
            value={{ raw: `${g.angle}px` }}
            note="°"
            testId="editor-field-gradient-angle"
            onPreview={(v) => Number.isFinite(px(v)) && show({ ...g, angle: Math.round(px(v)) })}
            onRevert={() => (setDraft(null), onRevert())}
            onCommit={(v) => Number.isFinite(px(v)) && commit({ ...g, angle: ((Math.round(px(v)) % 360) + 360) % 360 }, `${Math.round(px(v))}°`)}
          />
        )}
      </div>
    </div>
  );
}
