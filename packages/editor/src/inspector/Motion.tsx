/**
 * The inspector's Motion section: how the picked element appears, leaves, reacts to the pointer and changes, each a row
 * with a preset, its timing and Replay. With nothing set it is only its +, like Stroke and Shadow.
 *
 * Every change is one step in Your edits and one undo (`POST /api/motion`, through the host's `writeMotion`). Replay
 * writes nothing: it plays the motion again on the page.
 */
import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { Frame } from "../doc.js";
import { OverlayContext, useOverlay, type ElementRef } from "../overlay/selection.js";
import { useCommands } from "../stores.js";
import type { HoverPreset, MotionAnim, MotionInfo, MotionPatch, MotionPreset, MotionTarget } from "./commands.js";
import type { DesignTarget } from "./designModel.js";
import { editTitle } from "./edits.js";
import {
  type Choice,
  clearPatch,
  FEELS,
  feelOf,
  hasMotion,
  hoverChoices,
  labelOf,
  LOOKS,
  lookPatch,
  OWN,
  parseMs,
  SMOOTH,
  smoothOf,
  smoothPatch,
  smoothTiming,
  timingPatch,
} from "./motionModel.js";
import { tip } from "../surfaces/tips.js";

const NOTE = "Couldn't save that. It's back as it was.";
const REDUCED = "Your computer is set to show less motion, so nothing plays here.";
/** How long the page takes to show new code, before a changed motion plays on it. */
const SHOWN_MS = 700;

const Glyph = ({ d }: { d: string }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

const lessMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function Pick<T extends string>({
  label,
  name = label,
  value,
  choices,
  testId,
  onPick,
}: {
  label: string;
  name?: string;
  value: string;
  choices: ReadonlyArray<Choice<T>>;
  testId: string;
  onPick: (next: T) => void;
}) {
  return (
    <label className="v-f ed-motion-pick">
      <span className="k">{label}</span>
      <select
        className="val"
        aria-label={name}
        data-testid={testId}
        value={value}
        onChange={(e) => {
          // A list that keeps the focus keeps Undo's keys too.
          e.currentTarget.blur();
          onPick(e.currentTarget.value as T);
        }}
      >
        {value === OWN && <option value={OWN}>Its own</option>}
        {choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
      </select>
      <Glyph d="M4 6l4 4 4-4" />
    </label>
  );
}

/** A time in ms: Enter or leaving it saves, Esc puts it back. */
function Time({ label, name, value, testId, onCommit }: { label: string; name: string; value: number; testId: string; onCommit: (ms: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const ms = draft === null ? null : parseMs(draft);
    setDraft(null);
    if (ms !== null && ms !== value) onCommit(ms);
  };
  return (
    <label className="v-f">
      <span className="k">{label}</span>
      <input
        className="val"
        aria-label={name}
        data-testid={testId}
        value={draft ?? String(value)}
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            // Leaving it saves, and gives Undo back to the canvas.
            e.currentTarget.blur();
          } else if (e.key === "Escape" && draft !== null) {
            e.preventDefault();
            e.stopPropagation();
            setDraft(null);
          }
        }}
      />
      <span className="u">ms</span>
    </label>
  );
}

interface Timing {
  duration: number;
  delay: number;
  easing: string;
}

function TimingFields({
  of,
  id,
  value,
  onEdit,
}: {
  of: string;
  id: string;
  value: Timing;
  onEdit: (edit: Partial<Timing>, label: string, before: string, after: string) => void;
}) {
  return (
    <>
      <div className="v-g2">
        <Time
          label="Time"
          name={`${of} time`}
          value={value.duration}
          testId={`editor-motion-${id}-time`}
          onCommit={(duration) => onEdit({ duration }, "time", `${value.duration} ms`, `${duration} ms`)}
        />
        <Time
          label="Wait"
          name={`${of} wait`}
          value={value.delay}
          testId={`editor-motion-${id}-delay`}
          onCommit={(delay) => onEdit({ delay }, "wait", `${value.delay} ms`, `${delay} ms`)}
        />
      </div>
      <Pick
        label="Feel"
        name={`${of} feel`}
        value={feelOf(value.easing)}
        choices={FEELS}
        testId={`editor-motion-${id}-feel`}
        onPick={(easing) => onEdit({ easing }, "feel", labelOf(FEELS, feelOf(value.easing)), labelOf(FEELS, easing))}
      />
    </>
  );
}

function Replay({ of, id, onClick }: { of: string; id: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="ip-kit-btn ip-kit-btn--sm"
      aria-label={`Replay: ${of.toLowerCase()}`}
      data-testid={`editor-motion-${id}-replay`}
      onClick={onClick}
    >
      Replay
    </button>
  );
}

export function MotionSection({
  el,
  frame,
  target,
  onlyHere,
  what,
}: {
  el: ElementRef;
  frame: Frame | null;
  target: DesignTarget;
  /** A component's change is for this use of it, not for every one. */
  onlyHere: boolean;
  /** What Your edits calls the element. */
  what: string;
}) {
  const commands = useCommands();
  const overlay = useContext(OverlayContext);
  const [info, setInfo] = useState<MotionInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const rev = useOverlay((s) => s.rev);
  const here = onlyHere && el.isComponent && el.usage;
  const at: MotionTarget = here ? { src: el.usage!, definition: el.src } : { src: el.src, ...(el.isComponent ? { all: true } : {}) };
  const key = `${at.src}|${at.definition ?? ""}|${at.all ?? ""}`;
  const root = useRef<HTMLDivElement>(null);
  // Asked for at the bottom of the panel, its rows would open out of sight.
  useEffect(() => {
    if (open) root.current?.scrollIntoView({ block: "nearest" });
  }, [open]);
  const latest = useRef({ key, target });
  latest.current = { key, target };
  /** Changes begun and changes saved. */
  const writes = useRef(0);
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    setInfo(null);
    setOpen(false);
    setNote(null);
    const running = timers.current;
    return () => {
      for (const t of running) clearTimeout(t);
      running.clear();
      latest.current.target.forceState(null);
    };
  }, [key]);
  useEffect(() => {
    if (!commands.readMotion) return;
    const { readMotion } = commands;
    let live = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    const read = (tries: number) => {
      const since = writes.current;
      readMotion(at).then(
        // Read before a change was saved, it would put the rows back.
        (i) => live && writes.current === since && setInfo(i),
        // It moved in the code under us, or the design is still starting.
        () => {
          if (live && tries > 0) again = setTimeout(() => read(tries - 1), 1500);
        },
      );
    };
    read(5);
    return () => {
      live = false;
      clearTimeout(again);
    };
  }, [commands, key, rev]);

  if (!commands.readMotion || !info) return null;

  const later = (fn: () => void, ms: number) => {
    const t = setTimeout(() => {
      timers.current.delete(t);
      fn();
    }, ms);
    timers.current.add(t);
  };
  const say = (text: string) => {
    setNote(text);
    later(() => setNote(null), 4000);
  };
  const play = (part: "enter" | "exit" | "hover", now: MotionInfo) => {
    if (lessMotion()) return say(REDUCED);
    const { target } = latest.current;
    if (part === "hover") {
      const t = now.transition[0];
      target.forceState("hover");
      return later(() => latest.current.target.forceState(null), (t ? t.durationMs + t.delayMs : 0) + 500);
    }
    const a = now[part];
    target.replay(part, a.duration + a.delay, part === "exit" ? now.exit.hiddenClass : undefined);
  };

  /** Saves `patch`. `shown` is what the row says at once; `replays`, what to play when the page has it. */
  const write = async (patch: MotionPatch, label: string, before: string, after: string, shown: MotionInfo, replays?: "enter" | "exit" | "hover") => {
    if (!commands.writeMotion) return;
    setNote(null);
    setInfo(shown);
    writes.current++;
    const { writeMotion } = commands;
    // One at a time: a second pick waits for the first to be saved.
    const saved = saving.current.then(() =>
      writeMotion({
        ...at,
        patch,
        title: editTitle(what, label, before, after),
        name: el.name,
        isComponent: el.isComponent,
        ...(frame?.route ? { route: frame.route } : {}),
      }),
    );
    saving.current = saved.catch(() => undefined);
    try {
      const next = await saved;
      if (latest.current.key !== key) return;
      writes.current++;
      setInfo(next ?? info);
      if (!next) return say("Sent to chat.");
      // The same element, further down its page: it stays picked.
      if (next.movedTo && overlay)
        overlay.setState((s) => ({ selection: s.selection.map((e) => (e.src === el.src && e.frameId === el.frameId ? { ...e, src: next.movedTo! } : e)) }));
      target.refresh();
      if (replays && !lessMotion()) later(() => play(replays, next), SHOWN_MS);
    } catch (e) {
      if (latest.current.key !== key) return;
      writes.current++;
      setInfo(info);
      say(e instanceof Error && /[.!]$/.test(e.message) ? e.message : NOTE);
    }
  };

  const editable = !!commands.writeMotion;
  const moving = hasMotion(info);
  const shown = open || moving;
  const toggle = editable && (moving ? info.writable && Object.keys(clearPatch(info)).length > 0 : true);
  const remove = () => {
    setOpen(false);
    const gone: MotionInfo = {
      ...info,
      enter: info.enter.writable ? { ...info.enter, preset: "none" } : info.enter,
      exit: info.exit.writable ? { ...info.exit, preset: "none" } : info.exit,
      hover: { ...info.hover, preset: "none" },
      transition: [],
    };
    void write(clearPatch(info), "Motion", "on", "none", gone);
  };

  const anim = (kind: "enter" | "exit", label: string, now: MotionAnim): ReactNode => {
    const word = labelOf(LOOKS, now.preset);
    return (
      <div className="ed-motion-row" data-testid={`editor-motion-${kind}`}>
        {now.writable ? (
          <div className="ed-motion-top">
            <Pick<MotionPreset | "none">
              label={label}
              value={now.preset}
              choices={LOOKS}
              testId={`editor-motion-${kind}-look`}
              onPick={(look) => {
                const patch = lookPatch(kind, now, look);
                void write(
                  patch,
                  label,
                  word,
                  labelOf(LOOKS, look),
                  { ...info, [kind]: { ...now, preset: look, delay: now.delay, ...patch[kind] } } as MotionInfo,
                  look === "none" ? undefined : kind,
                );
              }}
            />
            {now.preset !== "none" && <Replay of={label} id={kind} onClick={() => play(kind, info)} />}
          </div>
        ) : (
          <>
            <div className="ed-motion-top">
              <span className="v-f v-f--ro ed-motion-pick">
                <span className="k">{label}</span>
                <span className="val">{now.preset === "none" ? "Not possible" : word}</span>
              </span>
              {now.preset !== "none" && now.duration > 0 && <Replay of={label} id={kind} onClick={() => play(kind, info)} />}
            </div>
            <p className="v-note" data-testid={`editor-motion-${kind}-why`}>
              {now.reason}
            </p>
          </>
        )}
        {now.writable && now.preset !== "none" && now.duration > 0 && (
          <TimingFields
            of={label}
            id={kind}
            value={now}
            onEdit={(edit, part, before, after) =>
              void write(timingPatch(kind, now, edit), `${label} ${part}`, before, after, { ...info, [kind]: { ...now, ...edit } } as MotionInfo, kind)
            }
          />
        )}
      </div>
    );
  };

  const hovers = hoverChoices(info);
  const first = info.transition[0];
  const smooth = smoothOf(info.transition);
  return (
    <div ref={root} className="v-sec" data-testid="editor-motion">
      <span className="v-sh">
        Motion
        {toggle && (
          <button
            type="button"
            className="n ed-plus"
            aria-label={shown ? "Remove motion" : "Add motion"}
            {...tip(shown ? "Remove motion" : "Add motion")}
            data-testid={`editor-motion-${shown ? "remove" : "add"}`}
            onClick={() => (moving ? remove() : setOpen(!open))}
          >
            <Glyph d={shown ? "M3 8h10" : "M8 3v10M3 8h10"} />
          </button>
        )}
      </span>
      {shown && !info.writable && (
        <p className="v-note" data-testid="editor-motion-why">
          {info.why}
        </p>
      )}
      {shown && info.writable && (
        <>
          {anim("enter", "Appears", info.enter)}
          {anim("exit", "Leaves", info.exit)}
          <div className="ed-motion-row" data-testid="editor-motion-hover">
            <div className="ed-motion-top">
              <Pick<HoverPreset | "none">
                label="On hover"
                value={info.hover.preset}
                choices={hovers}
                testId="editor-motion-hover-look"
                onPick={(look) =>
                  void write(
                    { hover: look === "none" ? null : look },
                    "On hover",
                    labelOf(hovers, info.hover.preset),
                    labelOf(hovers, look),
                    { ...info, hover: { ...info.hover, preset: look } },
                    look === "none" ? undefined : "hover",
                  )
                }
              />
              {(info.hover.preset !== "none" || info.hover.others) && <Replay of="On hover" id="hover" onClick={() => play("hover", info)} />}
            </div>
          </div>
          <div className="ed-motion-row" data-testid="editor-motion-smooth">
            <Pick<"none" | "all" | "colors">
              label="Changes smoothly"
              value={smooth}
              choices={SMOOTH}
              testId="editor-motion-smooth-what"
              onPick={(next) => {
                const patch = smoothPatch(info, next);
                void write(patch, "Changes smoothly", labelOf(SMOOTH, smooth), labelOf(SMOOTH, next), { ...info, transition: patch.transition! });
              }}
            />
            {first && (
              <TimingFields
                of="Changes smoothly"
                id="smooth"
                value={{ duration: first.durationMs, delay: first.delayMs, easing: first.easing }}
                onEdit={(edit, part, before, after) => {
                  const patch = smoothTiming(info.transition, {
                    ...(edit.duration !== undefined ? { durationMs: edit.duration } : {}),
                    ...(edit.delay !== undefined ? { delayMs: edit.delay } : {}),
                    ...(edit.easing ? { easing: edit.easing } : {}),
                  });
                  void write(
                    patch,
                    `Changes smoothly ${part}`,
                    before,
                    after,
                    { ...info, transition: patch.transition! },
                    info.hover.preset !== "none" ? "hover" : undefined,
                  );
                }}
              />
            )}
          </div>
        </>
      )}
      {note && (
        <p className="ed-f-note" role="status" data-testid="editor-motion-note">
          {note}
        </p>
      )}
    </div>
  );
}
