/**
 * The v2 frame header (FR-2, FR-9; master doc › E04 Frames, V3-02 header lane): the screen's name in 600, its route in
 * muted mono that truncates before the name does (AU-1), never the route twice (a
 * draft's file in place of a route, then its hatched Draft chip, as E01 draws it), then the chips, drawn 22 px tall at screen size 6 px
 * above the frame (frame-parts.css). What shows at each size is header.ts's; the header re-renders only when that
 * changes, never per camera move.
 *
 * Drag the header to move the frame (FR-1): the canvas's own press selects the frame first (Canvas.tsx `onDown`),
 * then the header captures the pointer at the press and writes the frame's place to the DOM until release, when it
 * asks the host to `move` it. Double-click the name to rename the canvas label (`rename`); the route never changes.
 *
 * Chips: the other frame tickets add theirs with `registerFrameChip` (state FR-3, size FR-5, theme FR-6, menu FR-11)
 * and never edit this file. Under 440 px of frame on screen the chips that `collapses` (size, theme) hide, so the
 * chips never run into the next frame's header at low zoom (AU-4 #1193); under 260 px only the `state` chip; under 15%
 * zoom none does. A chip's
 * `Host` part is mounted in every header at every size, so what it holds (the frame menu a right-click opens) still
 * works where its chip hides.
 */
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ComponentType, type KeyboardEvent, type PointerEvent } from "react";
import { settleMs, springLinear, springs } from "@inspa/kit/motion";
import type { Frame } from "../doc.js";
import { driftOf, OverlayContext } from "../overlay/selection.js";
import { useDoc, useView, useViewApi } from "../stores.js";
import { useFrameEditing } from "../runs/editingFrames.js";
import "../runs/editing.css";
import { useFrameCommands, useFrameFacts } from "./facts.js";
import { useFrameSnap } from "./Guides.js";
import { cleanRoute, headerMode, headerSub, modeKey, modeOf, type ChipsShown } from "./header.js";
import "@inspa/kit/frames.css";
import "./frame-parts.css";

/** A press that moves less than this (screen px) is a click, not a move. */
const MOVE_SLOP = 4;
/** Two presses this close in time (ms) and place (MOVE_SLOP) are one double-click. */
const DOUBLE_MS = 500;

export interface FrameChip {
  id: string;
  /** Lower comes first. The state chip is 10, size 20, theme 30, the frame menu 90. */
  order: number;
  /** "state" stays when the frame is narrow (under 260 px on screen). */
  kind: "state" | "other";
  /**
   * A control the inspector also carries (size, theme): it gives way while the header is compact (AU-4 #1193), so a
   * selected frame's chips don't run into the next frame's header at low zoom. Labels (Explore, Sample, a take's
   * chip) and the frame menu's ⋯ stay.
   */
  collapses?: boolean;
  Chip: ComponentType<{ frame: Frame }>;
  /** Mounted in every header whether or not the chip shows: draws nothing in the header itself. */
  Host?: ComponentType<{ frame: Frame }>;
}

/**
 * A header chip's tone (V3-02 › Header chips, T-CV-07): quiet (no border, muted) while the frame is at rest or hovered
 * (CSS hides them at rest and fades them in on hover), an island (floating, with a shadow) while it is selected or
 * focused. Every chip sets `data-tone` from this.
 */
export type ChipTone = "quiet" | "island";
const ChipToneContext = createContext<ChipTone>("quiet");
export const useChipTone = (): ChipTone => useContext(ChipToneContext);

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

function useAllChips(): readonly FrameChip[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => chips,
  );
}

/** The chips a header of this mode shows. Compact (AU-4): every chip but the ones that collapse (size, theme). */
function chipsShown<C extends Pick<FrameChip, "kind" | "collapses">>(all: readonly C[], shown: ChipsShown): readonly C[] {
  if (shown === "all") return all;
  if (shown === "compact") return all.filter((c) => !c.collapses);
  return shown === "state" ? all.filter((c) => c.kind === "state") : [];
}

export function FrameHeader({ frame: f }: { frame: Frame }) {
  const facts = useFrameFacts(f.id);
  const commands = useFrameCommands();
  const view = useViewApi();
  const beginSnap = useFrameSnap();
  const mode = modeOf(useView((s) => modeKey(headerMode(f.w * s.camera.zoom, s.camera.zoom, s.depth === "draft"))));
  const all = useAllChips();
  const shown = chipsShown(all, mode.chips);
  // A draft frame: a drawn one, or one that renders an inspa/drafts/ file (a take, a made-real explore draft). Its header
  // shows the file; there is no Draft chip any more (E16: a drawn frame is just a frame).
  const draft = !!f.draft || facts?.kind === "draft";
  // SR-3: the page the frame landed on, when it isn't the screen's route (Interact followed a link, or a redirect).
  const drift = useLanded(f.id, draft ? undefined : f.route);
  // A pinned state's header names the screen it was pinned from (FR-10).
  const parent = useDoc((s) => (f.recipe !== undefined && f.stateOf ? s.frames.find((x) => x.id === f.stateOf)?.name : undefined));
  const sub = headerSub({ route: f.route, draft, parent, name: f.name }, facts?.file, mode);
  const [editing, setEditing] = useState(false);
  const agentEditing = useFrameEditing(f.id);
  const viewing = useView((s) => s.historyViewing);
  const viewedHere = !!viewing && (viewing.frames?.includes(f.id) ?? false);
  const viewedLabel =
    viewedHere && viewing?.turnsAgo !== undefined && viewing.turnsAgo > 0 ? (viewing.turnsAgo === 1 ? "1 turn ago" : `${viewing.turnsAgo} turns ago`) : null;
  const tone: ChipTone = useView((s) => s.selected === f.id || s.selection.includes(f.id) || s.focusedFrame === f.id) ? "island" : "quiet";

  // The drag in progress (its `end`), so a second press or an unmount never leaves its listeners behind.
  const drag = useRef<((commit: boolean) => void) | null>(null);
  // Whether the last press began on the name and did not move: only then is a double-click a rename.
  const onName = useRef(false);
  // The last press, so the second press of a double-click keeps the first's answer: the first selects the frame, and
  // its state chip can grow into the island over where the name was before the second lands (#1418).
  const lastPress = useRef<{ t: number; x: number; y: number; onName: boolean } | null>(null);
  useEffect(() => () => drag.current?.(false), []);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const target = e.target as Element;
    const prev = lastPress.current;
    const repeat = !!prev && e.timeStamp - prev.t < DOUBLE_MS && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < MOVE_SLOP;
    onName.current = !!target.closest(".v-fh > b") || (repeat && !!prev?.onName);
    lastPress.current = { t: e.timeStamp, x: e.clientX, y: e.clientY, onName: onName.current };
    const move = commands.move;
    if (!move || e.button !== 0 || editing || target.closest("button, input, [role=button]")) return;
    const head = e.currentTarget;
    const el = head.closest<HTMLElement>("[data-frame]");
    // A Space or middle-button pan already holds this press (Canvas.tsx `onDown` runs first): leave it the pointer.
    if (!el || head.closest("[data-panning]")) return;
    drag.current?.(false);
    const id = e.pointerId;
    // Captured at the press, so a first move that leaves the 22 px header (over the canvas, or a live frame's
    // iframe) still reaches it, and so does the release. The click and double-click then go to the header, which
    // is why the rename listens there.
    try {
      head.setPointerCapture(id);
    } catch {
      // A synthetic pointer: the window listeners below still see its moves outside any iframe.
    }
    const sx = e.clientX;
    const sy = e.clientY;
    const zoom = view.getState().camera.zoom;
    const snap = beginSnap(f, el);
    let moved = false;
    let x = f.x;
    let y = f.y;
    const onMove = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== id) return;
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < MOVE_SLOP) return;
      moved = true;
      onName.current = false;
      el.dataset.moving = "";
      x = Math.round(f.x + dx / zoom);
      y = Math.round(f.y + dy / zoom);
      ({ x, y } = snap.move(x, y, ev));
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      // The connectors re-route live (E05 FR-12): they read where the frame is now, not where the document has it.
      view.getState().setDragging({ id: f.id, x, y });
    };
    const onUp = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId === id) end(true);
    };
    const onCancel = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId === id) end(false);
    };
    // V3-02 MO-CV-9: Esc while dragging puts the frame back home, on snap.
    const onKey = (ev: globalThis.KeyboardEvent) => {
      if (ev.key !== "Escape" || !moved) return;
      ev.preventDefault();
      ev.stopPropagation();
      const dx = x - f.x;
      const dy = y - f.y;
      end(false);
      if (!view.getState().reducedMotion && (dx || dy))
        el.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }], { duration: settleMs(springs.snap), easing: springLinear(springs.snap) });
    };
    // Every way out ends here, once: a release saves the move; a cancel or a lost capture puts the frame back.
    const end = (commit: boolean) => {
      if (drag.current !== end) return;
      drag.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey, true);
      head.removeEventListener("lostpointercapture", onCancel);
      try {
        if (head.hasPointerCapture(id)) head.releasePointerCapture(id);
      } catch {
        // Not captured (a synthetic pointer, or jsdom).
      }
      delete el.dataset.moving;
      snap.end();
      if (commit && moved && (x !== f.x || y !== f.y)) {
        move(f.id, x, y);
        // The routes keep the dropped place until the document says it too (ConnectorLayer clears it), or a second.
        const left = view.getState().dragging;
        setTimeout(() => {
          if (view.getState().dragging === left) view.getState().setDragging(null);
        }, 1000);
      } else if (moved) {
        view.getState().setDragging(null);
        // React would not put back a style whose props did not change.
        el.style.left = `${f.x}px`;
        el.style.top = `${f.y}px`;
      }
    };
    drag.current = end;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey, true);
    head.addEventListener("lostpointercapture", onCancel);
  };

  const onDoubleClick = () => {
    if (onName.current && !editing && commands.rename) setEditing(true);
  };

  return (
    <div
      className="v-fh"
      data-testid="editor-frame-header"
      data-mode={modeKey(mode)}
      data-renaming={editing ? "" : undefined}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
    >
      {editing ? (
        <RenameField
          name={f.name}
          onDone={(name) => {
            setEditing(false);
            if (name !== null && name.trim() && name.trim() !== f.name) commands.rename?.(f.id, name.trim());
          }}
        />
      ) : (
        <b title={commands.rename ? "Double-click to rename" : undefined}>{f.name}</b>
      )}
      {agentEditing && <span className="ed-rainbow-dot" aria-hidden="true" data-testid="editing-frame-dot" />}
      {drift && (
        <>
          <span className="m" data-testid="editor-frame-landed" title={`Showing ${drift}, not ${f.route}`}>
            → {drift}
          </span>
          {commands.keepRoute && (
            <button
              type="button"
              className="v-chip"
              data-testid="editor-frame-keep"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => commands.keepRoute?.(f.id, drift)}
            >
              Keep {drift}
            </button>
          )}
        </>
      )}
      {viewedLabel && (
        <span className="v-chip" data-testid="editor-frame-viewing">
          {viewedLabel}
        </span>
      )}
      {sub && (
        <span className="m ed-fh-route" data-testid={draft ? "editor-frame-file" : "editor-frame-route"}>
          {sub}
        </span>
      )}
      {/* SR-6: a new screen's route, the one Make it real gives its page; the designer can change it here. */}
      {draft && !facts?.take && facts?.route !== undefined && mode.route && <ProposedRoute id={f.id} route={facts.route} propose={commands.proposeRoute} />}
      {/* A pinned frame (FR-10); a screen showing one of its pins through the state chip is still its screen. */}
      {f.recipe !== undefined && f.stateOf && (
        <span className="v-chip v-chip--pin" data-testid="editor-frame-pinned">
          Pinned
        </span>
      )}
      <ChipToneContext.Provider value={tone}>
        {shown.map(({ id, Chip }) => (
          <Chip key={id} frame={f} />
        ))}
      </ChipToneContext.Provider>
      {all.map(({ id, Host }) => Host && <Host key={`${id}-host`} frame={f} />)}
    </div>
  );
}

/**
 * The canvas label being renamed: Enter or leaving the field keeps it, Escape puts the old one back. As wide as the
 * name it holds and never under 120 px on screen, whatever the frame's width at this zoom (#1418): the header is drawn
 * at screen size, so its px are screen px. While it is open the route and the chips give way (frame-parts.css).
 */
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
      // The name's own width plus room for the caret; frame-parts.css holds it between 120 px and the lane or 320 px.
      style={{ width: `calc(${Math.max(4, value.length) + 1}ch + 8px)` }}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.currentTarget.value)}
      onKeyDown={onKeyDown}
      onBlur={() => finish(value)}
    />
  );
}

const NO_LANDED = { subscribe: () => () => undefined, getState: () => ({ landed: {} as Readonly<Record<string, string>> }) };

/**
 * SR-6: a new screen's proposed route in its header (`/pricing`), muted mono like a route. A click (or Enter) edits
 * it in place; Enter or leaving keeps what was typed, Escape puts it back. Read-only when the host can't take it.
 */
function ProposedRoute({ id, route, propose }: { id: string; route: string; propose?: (id: string, route: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const done = (keep: boolean) => {
    if (text === null) return;
    const next = cleanRoute(text);
    setText(null);
    if (keep && next && next !== route) propose?.(id, next);
  };
  if (text !== null)
    return (
      <input
        className="m ed-fh-route ed-fh-route-edit"
        data-testid="editor-frame-proposed-route-input"
        aria-label="Route for this screen"
        value={text}
        // biome-ignore lint/a11y/noAutofocus: the person just asked to edit it.
        autoFocus
        // As wide as the route it edits plus room for the caret, so opening it barely moves the chips after it.
        style={{ width: `calc(${Math.max(4, text.length) + 1}ch + 8px)` }}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => done(true)}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          e.stopPropagation();
          if (e.key === "Enter") done(true);
          else if (e.key === "Escape") done(false);
        }}
      />
    );
  return (
    <button
      type="button"
      className="m ed-fh-route ed-fh-route-proposed"
      data-testid="editor-frame-proposed-route"
      title={propose ? "The route this screen gets when you make it real. Click to change it" : "The route this screen gets when you make it real"}
      disabled={!propose}
      onClick={() => setText(route)}
    >
      {route}
    </button>
  );
}

/** SR-3: the frame's landed path when it drifted from `route`, else null. */
function useLanded(id: string, route: string | undefined): string | null {
  const store = useContext(OverlayContext) ?? NO_LANDED;
  const landed = useSyncExternalStore(
    (cb) => store.subscribe(cb),
    () => store.getState().landed[id],
  );
  return driftOf(route, landed);
}
