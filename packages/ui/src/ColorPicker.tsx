/**
 * The Ink colour picker (the Picker tab of ColorField.tsx): a saturation/brightness square, hue and alpha sliders,
 * Hex / R G B / alpha fields, the browser's screen eyedropper where it has one, and the recent custom colours.
 *
 * Dragging previews: `onChange` gets the value at most once a frame. Releasing (or a key, a typed value, a recent
 * swatch, the eyedropper) commits: `onCommit` gets the final value and it joins the recent list.
 * The square and both sliders are `role="slider"`: arrow keys move them (Shift for 10), Home/End jump to the ends.
 * Their gradients are inline styles on purpose: the stylesheet gradient guard (tokens.accents.test.ts) keeps chrome
 * CSS flat, and these are the user's colours, not chrome.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Icon } from "./Icon.js";
import {
  hexText,
  hsvToRgb,
  parseHexInput,
  parseHsva,
  pushRecent,
  readRecent,
  sliderKey,
  toCss,
  writeRecent,
  type Hsva,
} from "./colorPickerModel.js";

export interface ColorPickerProps {
  /** The field's label ("Background"); names the controls for screen readers. */
  label: string;
  /** The colour now, any CSS colour; one the picker can't read starts it at black. */
  value: string;
  disabled?: boolean;
  /** Live preview while dragging, at most once a frame. */
  onChange: (value: string) => void;
  /** The final value: pointer released, a key, a typed value, a recent swatch, the eyedropper. */
  onCommit: (value: string) => void;
}

interface EyeDropperApi {
  open: () => Promise<{ sRGBHex: string }>;
}
type EyeDropperCtor = new () => EyeDropperApi;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function eyeDropper(): EyeDropperCtor | null {
  if (typeof window === "undefined") return null;
  return ((window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper ?? null);
}

const BLACK: Hsva = { h: 0, s: 0, v: 0, a: 1 };
const pct = (n: number) => `${Math.round(n * 1000) / 10}%`;

/** One rAF-throttled sender: the latest value wins, sent on the next frame. */
function useFrameThrottle(send: (v: string) => void) {
  const frame = useRef<number | null>(null);
  const latest = useRef("");
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );
  return {
    push(v: string) {
      latest.current = v;
      if (frame.current !== null) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        sendRef.current(latest.current);
      });
    },
    cancel() {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    },
  };
}

export function ColorPicker({ label, value, disabled, onChange, onCommit }: ColorPickerProps) {
  const [c, setC] = useState<Hsva>(() => parseHsva(value) ?? BLACK);
  const [recent, setRecent] = useState<string[]>(() => readRecent(storage()));
  const dragging = useRef(false);
  const preview = useFrameThrottle(onChange);
  // A value from outside (another field, Undo) moves the picker, unless it is the one the picker just sent:
  // re-reading that would lose the hue of a grey and the saturation of black.
  const sent = useRef(toCss(c));
  useEffect(() => {
    if (dragging.current || value.trim().toLowerCase() === sent.current.toLowerCase()) return;
    const next = parseHsva(value);
    if (next) {
      sent.current = toCss(next);
      setC(next);
    }
  }, [value]);

  const live = (next: Hsva) => {
    setC(next);
    sent.current = toCss(next);
    preview.push(sent.current);
  };
  const commit = (next: Hsva) => {
    preview.cancel();
    setC(next);
    const css = toCss(next);
    sent.current = css;
    onCommit(css);
    setRecent((r) => {
      const list = pushRecent(r, css);
      writeRecent(storage(), list);
      return list;
    });
  };

  /** Pointer drag on a track: `at` maps the pointer to the next colour. */
  const drag = (at: (x: number, y: number, rect: DOMRect) => Hsva) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => {
      if (disabled || e.button > 0) return;
      e.preventDefault();
      const el = e.currentTarget;
      el.focus();
      el.setPointerCapture?.(e.pointerId);
      dragging.current = true;
      live(at(e.clientX, e.clientY, el.getBoundingClientRect()));
    },
    onPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!dragging.current) return;
      live(at(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()));
    },
    onPointerUp: (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!dragging.current) return;
      dragging.current = false;
      e.currentTarget.releasePointerCapture?.(e.pointerId);
      commit(at(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect()));
    },
    onPointerCancel: () => {
      if (!dragging.current) return;
      dragging.current = false;
      commit(c);
    },
  });
  const frac = (n: number, lo: number, size: number) => (size > 0 && Number.isFinite(n) ? Math.min(1, Math.max(0, (n - lo) / size)) : 0);

  const rgb = hsvToRgb(c);
  const solid = `rgb(${rgb.r} ${rgb.g} ${rgb.b})`;
  const hue = `hsl(${Math.round(c.h)} 100% 50%)`;

  const svKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const s = Math.round(c.s * 100);
    const v = Math.round(c.v * 100);
    const horizontal = e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End";
    const next = horizontal ? sliderKey(e.key, e.shiftKey, s, 0, 100) : sliderKey(e.key, e.shiftKey, v, 0, 100);
    if (next === null) return;
    e.preventDefault();
    commit(horizontal ? { ...c, s: next / 100 } : { ...c, v: next / 100 });
  };

  const [hex, setHex] = useState<string | null>(null);
  const hexNow = hex ?? hexText(c);
  const hexBad = hex !== null && !parseHexInput(hex);
  const typedHex = () => {
    if (hex === null) return;
    const next = parseHexInput(hex);
    setHex(null);
    if (next && toCss(next) !== toCss(c)) commit(next);
  };

  const pick = async () => {
    const Ctor = eyeDropper();
    if (!Ctor) return;
    try {
      const r = await new Ctor().open();
      const next = parseHsva(r.sRGBHex);
      if (next) commit(next);
    } catch {
      // Escape in the eyedropper: nothing picked.
    }
  };

  const channel = (name: "R" | "G" | "B" | "A") => {
    const n = name === "A" ? Math.round(c.a * 100) : rgb[name.toLowerCase() as "r" | "g" | "b"];
    const max = name === "A" ? 100 : 255;
    const set = (v: number) => {
      const x = Math.min(max, Math.max(0, Math.round(v)));
      if (name === "A") return commit({ ...c, a: x / 100 });
      const next = parseHsva(toRgbCss({ ...rgb, [name.toLowerCase()]: x }));
      if (next) commit({ ...next, a: c.a, ...(next.s === 0 ? { h: c.h } : {}) });
    };
    return <NumberField key={name} label={name} name={name === "A" ? `${label} alpha percent` : `${label} ${name === "R" ? "red" : name === "G" ? "green" : "blue"}`} value={n} max={max} disabled={disabled} onSet={set} />;
  };

  const Eye = eyeDropper();
  return (
    <div className="ip-cpick" data-testid="colour-picker">
      <div
        className="ip-cpick-sv"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={`${label} saturation and brightness`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(c.s * 100)}
        aria-valuetext={`Saturation ${Math.round(c.s * 100)}%, brightness ${Math.round(c.v * 100)}%`}
        aria-disabled={disabled || undefined}
        style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent), ${hue}` }}
        onKeyDown={svKey}
        {...drag((x, y, r) => ({ ...c, s: frac(x, r.left, r.width), v: 1 - frac(y, r.top, r.height) }))}
      >
        <span className="ip-cpick-handle" style={{ left: pct(c.s), top: pct(1 - c.v), background: solid }} />
      </div>
      <div className="ip-cpick-bars">
        {Eye && (
          <button type="button" className="ip-icon-btn ip-cpick-eye" aria-label="Pick a colour from the screen" title="Pick a colour from the screen" onClick={() => void pick()} disabled={disabled}>
            <Icon name="eyedropper" />
          </button>
        )}
        <div className="ip-cpick-sliders">
          <Slider
            label={`${label} hue`}
            value={Math.round(c.h)}
            max={360}
            unit="°"
            disabled={disabled}
            track="linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)"
            thumb={hue}
            onKey={(h) => commit({ ...c, h })}
            drag={drag((x, _y, r) => ({ ...c, h: frac(x, r.left, r.width) * 360 }))}
          />
          <Slider
            label={`${label} alpha`}
            value={Math.round(c.a * 100)}
            max={100}
            unit="%"
            disabled={disabled}
            track={`linear-gradient(to right, transparent, ${solid}), repeating-conic-gradient(var(--ip-fill) 0 25%, var(--ip-bg) 0 50%) 0 0 / 8px 8px`}
            thumb={toCss(c)}
            onKey={(a) => commit({ ...c, a: a / 100 })}
            drag={drag((x, _y, r) => ({ ...c, a: Math.round(frac(x, r.left, r.width) * 100) / 100 }))}
          />
        </div>
      </div>
      <div className="ip-grid2 ip-cpick-fields">
        <label className="ip-field ip-field--sm ip-field--mono ip-cpick-hex" aria-invalid={hexBad || undefined}>
          <span className="ip-field-label">Hex</span>
          <input
            aria-label={`${label} hex`}
            value={hexNow}
            spellCheck={false}
            disabled={disabled}
            onChange={(e) => setHex(e.target.value)}
            onBlur={typedHex}
            onKeyDown={(e) => {
              if (e.key === "Enter") typedHex();
              if (e.key === "Escape" && hex !== null) {
                e.stopPropagation();
                setHex(null);
              }
            }}
          />
        </label>
        {channel("A")}
      </div>
      <div className="ip-cpick-rgb">{(["R", "G", "B"] as const).map(channel)}</div>
      {recent.length > 0 && (
        <div className="ip-cpick-recent" role="group" aria-label="Recent colours">
          {recent.map((r) => (
            <button
              key={r}
              type="button"
              className="ip-cpick-recent-chip"
              style={{ background: r }}
              aria-label={`Recent colour ${r}`}
              title={r}
              disabled={disabled}
              onClick={() => {
                const next = parseHsva(r);
                if (next) commit(next);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function toRgbCss(c: { r: number; g: number; b: number }): string {
  return `rgb(${c.r}, ${c.g}, ${c.b})`;
}

function Slider({
  label,
  value,
  max,
  unit,
  disabled,
  track,
  thumb,
  onKey,
  drag,
}: {
  label: string;
  value: number;
  max: number;
  unit: string;
  disabled?: boolean | undefined;
  track: string;
  thumb: string;
  onKey: (v: number) => void;
  drag: Record<string, unknown>;
}) {
  return (
    <div
      className="ip-cpick-slider"
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={`${value}${unit}`}
      aria-disabled={disabled || undefined}
      style={{ background: track }}
      onKeyDown={(e) => {
        const next = sliderKey(e.key, e.shiftKey, value, 0, max);
        if (next === null) return;
        e.preventDefault();
        onKey(next);
      }}
      {...drag}
    >
      <span className="ip-cpick-thumb" style={{ left: `${(value / max) * 100}%` }}>
        <span style={{ background: thumb }} />
      </span>
    </div>
  );
}

/** A 0–max integer in an Ink field with its label inside; Enter/blur commits, arrows nudge (Shift for 10). */
function NumberField({ label, name, value, max, disabled, onSet }: { label: string; name: string; value: number; max: number; disabled?: boolean | undefined; onSet: (v: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const done = () => {
    if (text === null) return;
    const n = Number(text);
    setText(null);
    if (text.trim() !== "" && Number.isFinite(n) && Math.round(n) !== value) onSet(n);
  };
  return (
    <label className="ip-field ip-field--sm ip-field--mono">
      <span className="ip-field-label">{label}</span>
      <input
        aria-label={name}
        inputMode="numeric"
        value={text ?? String(value)}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={done}
        onKeyDown={(e) => {
          if (e.key === "Enter") return done();
          const next = e.key === "ArrowUp" || e.key === "ArrowDown" ? sliderKey(e.key, e.shiftKey, value, 0, max) : null;
          if (next === null) return;
          e.preventDefault();
          setText(null);
          onSet(next);
        }}
      />
    </label>
  );
}
