/**
 * The v2 frame header (FR-2, FR-9; master doc › E04 Frames): the screen's name in 600, its route in muted mono (a
 * draft's file and its hatched Draft chip in place of a route), then the chips, drawn 22 px tall at screen size 6 px
 * above the frame (frame-parts.css). What shows at each size is header.ts's; the header re-renders only when that
 * changes, never per camera move.
 *
 * Drag the header to move the frame (FR-1): the canvas's own press selects the frame first (Canvas.tsx `onDown`),
 * then the header takes the pointer and writes the frame's place to the DOM until release, when it asks the host to
 * `move` it. Double-click the name to rename the canvas label (`rename`); the route never changes.
 *
 * Chips: the other frame tickets add theirs with `registerFrameChip` (state FR-3, size FR-5, theme FR-6, menu FR-11)
 * and never edit this file. Under 260 px of frame only the `state` chip shows; under 15% zoom none does.
 */
import { useRef, useState, useSyncExternalStore, type ComponentType, type KeyboardEvent, type PointerEvent } from "react";
import type { Frame } from "../doc.js";
import { useView, useViewApi } from "../stores.js";
import { useFrameCommands, useFrameFacts } from "./facts.js";
import { headerMode, headerSub, modeKey, modeOf, type ChipsShown } from "./header.js";
import "@inspa/kit/frames.css";
import "./frame-parts.css";

/** A press that moves less than this (screen px) is a click, not a move. */
const MOVE_SLOP = 4;

export interface FrameChip {
  id: string;
  /** Lower comes first. The state chip is 10, size 20, theme 30, the frame menu 90. */
  order: number;
  /** "state" stays when the frame is narrow (under 260 px on screen). */
  kind: "state" | "other";
  Chip: ComponentType<{ frame: Frame }>;
}

let chips: readonly FrameChip[] = [];
const listeners = new Set<() => void>();

/** Adds a chip to every frame's header, in `order`. Returns the function that takes it out again. */
export function registerFrameChip(chip: FrameChip): () => void {
  chips = [...chips.filter((c) => c.id !== chip.id), chip].sort((a, b) => a.order - b.order);
  listeners.forEach((l) => l());
  return () => {
    chips = chips.filter((c) => c !== chip);
    listeners.forEach((l) => l());
  };
}

function useChips(shown: ChipsShown): readonly FrameChip[] {
  const all = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => chips,
  );
  return shown === "all" ? all : shown === "state" ? all.filter((c) => c.kind === "state") : [];
}

export function FrameHeader({ frame: f }: { frame: Frame }) {
  const facts = useFrameFacts(f.id);
  const commands = useFrameCommands();
  const view = useViewApi();
  const mode = modeOf(useView((s) => modeKey(headerMode(f.w * s.camera.zoom, s.camera.zoom, s.depth === "simple"))));
  const shown = useChips(mode.chips);
  const sub = headerSub(f, facts?.file, mode);
  const [editing, setEditing] = useState(false);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const move = commands.move;
    if (!move || e.button !== 0 || editing || (e.target as Element).closest("button, input, [role=button]")) return;
    const head = e.currentTarget;
    const el = head.closest<HTMLElement>("[data-frame]");
    if (!el) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const zoom = view.getState().camera.zoom;
    let moved = false;
    let x = f.x;
    let y = f.y;
    const onMove = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < MOVE_SLOP) return;
      if (!moved) {
        // Captured only once it is a move: a captured press would send its click (and double-click) to the header.
        try {
          head.setPointerCapture(e.pointerId);
        } catch {
          // A synthetic pointer: moves still reach the header while over it.
        }
      }
      moved = true;
      el.dataset.moving = "";
      x = Math.round(f.x + dx / zoom);
      y = Math.round(f.y + dy / zoom);
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
    };
    const onUp = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      head.removeEventListener("pointermove", onMove);
      head.removeEventListener("pointerup", onUp);
      head.removeEventListener("pointercancel", onUp);
      delete el.dataset.moving;
      if (moved && (x !== f.x || y !== f.y)) move(f.id, x, y);
    };
    head.addEventListener("pointermove", onMove);
    head.addEventListener("pointerup", onUp);
    head.addEventListener("pointercancel", onUp);
  };

  return (
    <div className="v-fh" data-testid="editor-frame-header" data-mode={modeKey(mode)} onPointerDown={onPointerDown}>
      {editing ? (
        <RenameField
          name={f.name}
          onDone={(name) => {
            setEditing(false);
            if (name !== null && name.trim() && name.trim() !== f.name) commands.rename?.(f.id, name.trim());
          }}
        />
      ) : (
        <b
          title={commands.rename ? "Double-click to rename" : undefined}
          onDoubleClick={() => {
            if (commands.rename) setEditing(true);
          }}
        >
          {f.name}
        </b>
      )}
      {f.draft && (
        <span className="v-chip v-chip--draft" data-testid="editor-frame-draft">
          Draft
        </span>
      )}
      {sub && (
        <span className="m" data-testid={f.draft ? "editor-frame-file" : undefined}>
          {sub}
        </span>
      )}
      {shown.map(({ id, Chip }) => (
        <Chip key={id} frame={f} />
      ))}
    </div>
  );
}

/** The canvas label being renamed: Enter or leaving the field keeps it, Escape puts the old one back. */
function RenameField({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(name);
  const done = useRef(false);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      finish(value);
    } else if (e.key === "Escape") {
      e.preventDefault();
      finish(null);
    }
  };
  return (
    <input
      className="v-fh-rename"
      aria-label="Screen name"
      data-testid="editor-frame-rename"
      value={value}
      size={Math.max(4, value.length)}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.currentTarget.value)}
      onKeyDown={onKeyDown}
      onBlur={() => finish(value)}
    />
  );
}
