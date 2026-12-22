/**
 * MO-1, the inspector's Motion section (#1507, master doc › Product plan › PM-Specs-MO; writes through MO-2's
 * `/api/motion`, #1533). For one selected element:
 *
 * - Transition: property, duration, easing (POL-Motion's curves and springs as presets, the curve drawn beside them)
 *   and delay. No motion: "Add transition" writes POL-Motion's 140 ms ease-out on everything.
 * - States: pin Hover, Press or Focus to force it on the element in the frame (`inspa:force-state`, nothing written),
 *   then edit that state's fill, text colour, scale and opacity. A pinned state never writes until a value changes.
 * - Play: runs the hover state's transition once on the frame (pin, then let go after the transition's time).
 * - A JS animation library (Framer Motion, GSAP): read-only, with the daemon's plain why.
 * - Reduced motion: a state that moves (scale, transform) says to offer a fade to people who reduce motion.
 *
 * Every write is one History step (one ⌘Z). A refusal the agent can take goes to it as a run (the host does that);
 * other refusals spring the field back with a note.
 */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { Frame } from "../doc.js";
import { useOverlay, type ElementRef } from "../overlay/selection.js";
import { useCommands } from "../stores.js";
import type { MotionInfo, MotionPatch, MotionState } from "./commands.js";
import type { DesignTarget } from "./designModel.js";
import { Fold } from "./Fold.js";
import {
  curvePath,
  EASING_PRESETS,
  easingLabel,
  MOTION_STATES,
  motionSummary,
  parseMs,
  reducedNote,
  STATE_PROPS,
  stateClasses,
  statePatch,
  stateValue,
  transitionPatch,
  transitionProperties,
} from "./motionModel.js";

const NOTE = "Couldn't save that. It's back as it was.";

/** A text row that commits on Enter or blur and puts the value back on Esc. */
function TextRow({
  label,
  name,
  value,
  placeholder,
  unit,
  disabled,
  testId,
  onPreview,
  onCommit,
}: {
  label: string;
  name: string;
  value: string;
  placeholder?: string;
  unit?: string;
  disabled?: boolean;
  testId: string;
  onPreview?: (v: string) => void;
  onCommit: (v: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const done = useRef(false);
  const commit = () => {
    if (draft === null) return;
    const v = draft;
    setDraft(null);
    if (v.trim() !== value.trim()) onCommit(v);
  };
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      done.current = true;
      commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setDraft(null);
      onPreview?.(value);
    }
  };
  return (
    <label className="v-f" data-testid={testId}>
      <span className="k">{label}</span>
      <input
        className="val"
        aria-label={name}
        value={draft ?? value}
        placeholder={placeholder}
        disabled={disabled}
        spellCheck={false}
        onChange={(e) => {
          setDraft(e.target.value);
          onPreview?.(e.target.value);
        }}
        onKeyDown={onKey}
        onBlur={commit}
      />
      {unit && <span className="u">{unit}</span>}
    </label>
  );
}

export function MotionSection({
  el,
  frame,
  target,
  open,
  onToggle,
  onEdited,
}: {
  el: ElementRef;
  frame: Frame | null;
  target: DesignTarget;
  open: boolean;
  onToggle: () => void;
  onEdited: () => void;
}) {
  const commands = useCommands();
  const [info, setInfo] = useState<MotionInfo | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pinned, setPinned] = useState<MotionState | null>(null);
  const [busy, setBusy] = useState(false);
  const pinnedRef = useRef<MotionState | null>(null);
  pinnedRef.current = pinned;
  const forceRef = useRef(target.forceState);
  forceRef.current = target.forceState;

  const rev = useOverlay((s) => s.rev);
  useEffect(() => {
    setInfo(null);
    setFailed(null);
  }, [commands, el.src]);
  useEffect(() => {
    if (!commands.readMotion) return;
    let live = true;
    commands.readMotion(el.src).then(
      (i) => live && (setFailed(null), setInfo(i)),
      (e: unknown) => live && setFailed(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [commands, el.src, rev]);

  // A pin is for preview only: it lets go when the selection moves on or the inspector closes.
  useEffect(
    () => () => {
      if (pinnedRef.current) forceRef.current(null);
    },
    [el.src],
  );

  if (!commands.readMotion) return null;

  const write = async (patch: MotionPatch) => {
    if (!commands.writeMotion) return;
    onEdited();
    setBusy(true);
    try {
      const next = await commands.writeMotion({
        src: el.src,
        patch,
        name: el.name,
        isComponent: el.isComponent,
        ...(frame?.route ? { route: frame.route } : {}),
      });
      if (next) setInfo(next);
      target.refresh();
      target.settle();
    } catch (e) {
      target.preview([]);
      setNote(`${NOTE} ${e instanceof Error ? e.message : ""}`.trim());
      setTimeout(() => setNote(null), 4000);
    } finally {
      setBusy(false);
    }
  };

  const pin = (s: MotionState | null) => {
    const next = s === pinned ? null : s;
    setPinned(next);
    target.preview([]);
    target.forceState(next ? MOTION_STATES.find((m) => m.id === next)!.forced : null);
  };

  const play = () => {
    if (!info) return;
    const t = info.transition[0];
    const ms = (t?.durationMs ?? 0) + (t?.delayMs ?? 0);
    target.forceState("hover");
    setTimeout(() => target.forceState(pinned ? MOTION_STATES.find((m) => m.id === pinned)!.forced : null), Math.max(ms * 2, 300) + 200);
  };

  const t = info?.transition[0] ?? null;
  const editable = !!info?.writable && !!commands.writeMotion && !busy;
  const props = transitionProperties(info?.system ?? "css");
  const presetHit = t ? EASING_PRESETS.find((p) => easingLabel(p.value) === easingLabel(t.easing)) : undefined;
  const reduced = info ? reducedNote(info) : null;

  return (
    <Fold section="motion" title="Motion" summary={motionSummary(info)} open={open} onToggle={onToggle}>
      <div data-testid="editor-motion">
        {!info && !failed && (
          <p className="v-note" role="status" data-testid="editor-motion-loading">
            Reading motion…
          </p>
        )}
        {failed && (
          <p className="v-note" role="status" data-testid="editor-motion-failed">
            Couldn't read this element's motion. {failed}
          </p>
        )}
        {info && !info.writable && info.why && (
          <p className="v-note" data-testid="editor-motion-why">
            {info.why}
          </p>
        )}
        {info && !t && info.writable && (
          <div className="v-acts">
            <button
              type="button"
              className="ip-kit-btn ip-kit-btn--sm"
              data-testid="editor-motion-add"
              disabled={!editable}
              onClick={() => void write(transitionPatch([], {}))}
            >
              Add transition
            </button>
          </div>
        )}
        {info && t && (
          <div className="ed-motion-t" data-testid="editor-motion-transition">
            <div className="ed-g1">
              <label className="v-f" data-testid="editor-motion-property">
                <span className="k">Prop</span>
                <select
                  className="val"
                  aria-label="Transition property"
                  value={t.property}
                  disabled={!editable}
                  onChange={(e) =>
                    void write(
                      transitionPatch(info.transition, {
                        property: e.target.value,
                      }),
                    )
                  }
                >
                  {!props.includes(t.property) && <option value={t.property}>{t.property}</option>}
                  {props.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="v-g2">
              <TextRow
                label="Dur"
                name="Duration"
                unit="ms"
                value={String(t.durationMs)}
                disabled={!editable}
                testId="editor-motion-duration"
                onCommit={(v) => {
                  const ms = parseMs(v);
                  if (ms === null) return setNote("Type a time, like 200 or 0.2s.");
                  void write(transitionPatch(info.transition, { durationMs: ms }));
                }}
              />
              <TextRow
                label="Delay"
                name="Delay"
                unit="ms"
                value={String(t.delayMs)}
                disabled={!editable}
                testId="editor-motion-delay"
                onCommit={(v) => {
                  const ms = parseMs(v);
                  if (ms === null) return setNote("Type a time, like 0 or 50.");
                  void write(transitionPatch(info.transition, { delayMs: ms }));
                }}
              />
            </div>
            <div className="ed-motion-ease">
              <label className="v-f" data-testid="editor-motion-easing">
                <span className="k">Ease</span>
                <select
                  className="val"
                  aria-label="Easing"
                  value={presetHit?.value ?? t.easing}
                  disabled={!editable}
                  onChange={(e) =>
                    void write(
                      transitionPatch(info.transition, {
                        easing: e.target.value,
                      }),
                    )
                  }
                >
                  {!presetHit && <option value={t.easing}>{easingLabel(t.easing)}</option>}
                  {EASING_PRESETS.map((p) => (
                    <option key={p.id} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <svg className="ed-motion-curve" viewBox="-4 -12 128 88" width="64" height="44" aria-hidden="true" data-testid="editor-motion-curve">
                <path className="g" d="M0 64 L120 64 M0 0 L120 0" />
                <path className="c" d={curvePath(presetHit?.value ?? t.easing)} />
              </svg>
            </div>
            {info.transition.length > 1 && (
              <p className="v-note" data-testid="editor-motion-more">
                And {info.transition.length - 1} more:{" "}
                {info.transition
                  .slice(1)
                  .map((x) => x.property)
                  .join(", ")}
              </p>
            )}
          </div>
        )}
        {info && info.system !== "inline" && (
          <div className="ed-motion-states" data-testid="editor-motion-states">
            <div className="v-iseg" role="group" aria-label="Pin a state on the frame">
              {MOTION_STATES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={pinned === s.id}
                  data-testid={`editor-motion-pin-${s.id}`}
                  title={`Show ${s.label.toLowerCase()} on the frame`}
                  onClick={() => pin(s.id)}
                >
                  {s.label}
                </button>
              ))}
            </div>
            {t && (info.states.hover?.length ?? 0) > 0 && (
              <button type="button" className="ip-kit-btn ip-kit-btn--sm ed-motion-play" data-testid="editor-motion-play" onClick={play}>
                Play
              </button>
            )}
          </div>
        )}
        {info && pinned && (
          <div data-testid="editor-motion-state" data-state={pinned}>
            <p className="v-note" role="status" data-testid="editor-motion-pinned">
              Showing {MOTION_STATES.find((m) => m.id === pinned)!.label.toLowerCase()} on the frame
            </p>
            {stateClasses(info, pinned).length > 0 && (
              <p className="v-note ed-motion-cls" data-testid="editor-motion-classes">
                {stateClasses(info, pinned).join(" ")}
              </p>
            )}
            <div className="v-g2">
              {STATE_PROPS.map((p) => (
                <TextRow
                  key={`${pinned}-${p.prop}`}
                  label={p.label}
                  name={`${MOTION_STATES.find((m) => m.id === pinned)!.label} ${p.name.toLowerCase()}`}
                  value={stateValue(info, pinned, p.prop)}
                  placeholder={p.placeholder}
                  disabled={!editable}
                  testId={`editor-motion-${pinned}-${p.prop}`}
                  onPreview={(v) => target.preview(v.trim() ? [{ prop: p.prop, value: v.trim() }] : [])}
                  onCommit={(v) => void write(statePatch(pinned, p.prop, v))}
                />
              ))}
            </div>
          </div>
        )}
        {reduced && (
          <p className="v-note" data-testid="editor-motion-reduced">
            {reduced}
          </p>
        )}
        {note && (
          <p className="ed-f-note" role="status" data-testid="editor-motion-note">
            {note}
          </p>
        )}
      </div>
    </Fold>
  );
}
