/**
 * The size chip (FR-5; master doc › E04 Frames, anatomy callout 3 and the "Every part, specified" row): the device
 * and the width, "Desktop · 1280", as V3-02's header chips and AU-4 (#1193) draw it (E04's "W × H" and "md · 1280"
 * are older; V3-02 wins). Its menu lists the app's breakpoints (`app.viewports`, #453), then Phone, Tablet,
 * Desktop and Custom; Simple has the three devices only. Picking resizes this frame's viewport through
 * `FrameCommands.resize` (the host saves it, FR-1's write); ⌥-pick adds a sibling frame at that size through
 * `FrameCommands.addSized`. The inspector's scope chip (slice 3) reads the frame's size from the facts store.
 *
 * `ChipMenu` is the hand-built menu of popovers.tsx on the kit's .v-menu, shared with the theme chip: drawn in a portal
 * into the editor's root at screen size under the chip, Escape closes it and gives focus back to the chip, a press
 * anywhere else closes it. It joins every header through `registerFrameChip` at order 20; the theme chip is 30.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Frame } from "../doc.js";
import { useDoc, useView } from "../stores.js";
import { toast } from "../surfaces/toasts.js";
import { undoRouter } from "../undo/undoRouter.js";
import { COMING_SOON } from "./commands.js";
import { useAppViewports, useFrameCommands, useFrameFacts } from "./facts.js";
import { registerFrameChip, useChipTone, type FrameChip } from "./FrameHeader.js";
import {
  canvasSizes,
  currentRow,
  makeRoom,
  noteTyped,
  parseCustomWidth,
  sizeChipLine,
  sizeChipText,
  sizeRows,
  sizeText,
  spreadSizeWidths,
  CUSTOM_MAX,
  CUSTOM_MIN,
} from "./sizes.js";
import { gridFrameCount, gridNeedsConfirm, gridStates } from "./spread.js";
import "@inspa/kit/menu.css";
import "./frame-chips.css";

export function Chevron() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="10"
      height="10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.5 6.5L8 10l3.5-3.5" />
    </svg>
  );
}

/** A chip that opens a menu `gap` px under itself. `children` draws the rows; it gets `close(refocus)`. */
export function useChipMenu(gap = 4) {
  const chip = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const toggle = () => {
    if (at) return setAt(null);
    const r = chip.current?.getBoundingClientRect();
    if (r) setAt({ x: r.left, y: r.bottom + gap });
  };
  const close = useCallback((refocus: boolean) => {
    setAt(null);
    if (refocus) chip.current?.focus();
  }, []);
  return { chip, at, toggle, close };
}

export function ChipMenu({
  label,
  at,
  opener,
  onClose,
  testId,
  children,
}: {
  label: string;
  at: { x: number; y: number };
  opener: HTMLElement | null;
  onClose: (refocus: boolean) => void;
  testId: string;
  children: ReactNode;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const x = at.x + r.width > window.innerWidth - 8 ? Math.max(8, window.innerWidth - 8 - r.width) : at.x;
    const y = at.y + r.height > window.innerHeight - 8 ? Math.max(8, window.innerHeight - 8 - r.height) : at.y;
    setPos({ x, y });
    (el.querySelector<HTMLElement>('[aria-checked="true"]') ?? el.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus();
  }, [at]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    };
    const onDown = (e: PointerEvent) => {
      if (menu.current?.contains(e.target as Node) || opener?.contains(e.target as Node)) return;
      onClose(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [onClose, opener]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const rows = [...(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])') ?? [])];
    if (!rows.length || (e.target as HTMLElement).tagName === "INPUT") return;
    const i = rows.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    if (e.key === "ArrowDown") next = rows[(i + 1) % rows.length];
    else if (e.key === "ArrowUp") next = rows[(i - 1 + rows.length) % rows.length];
    else if (e.key === "Home") next = rows[0];
    else if (e.key === "End") next = rows[rows.length - 1];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  const host = opener?.closest<HTMLElement>("[data-editor]") ?? document.body;
  return createPortal(
    <div
      ref={menu}
      className="v-menu ed-chipmenu"
      role="menu"
      aria-label={label}
      data-testid={testId}
      style={{ left: pos.x, top: pos.y }}
      onKeyDown={onKeyDown}
      // A portal still bubbles React events up its React tree (the header, the frame, the canvas): keep them here.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {children}
    </div>,
    host,
  );
}

/** One radio row of a chip menu. `pick(alt)` gets whether ⌥ was held. */
export function ChipRow({
  on,
  label,
  hint,
  pick,
  id,
  icon,
}: {
  on: boolean;
  label: string;
  hint?: string | null;
  pick: (alt: boolean) => void;
  id: string;
  icon?: ReactNode;
}) {
  return (
    <div
      role="menuitemradio"
      aria-checked={on}
      tabIndex={-1}
      className={`v-li${on ? " v-li--on" : ""}`}
      data-item={id}
      onClick={(e) => pick(e.altKey)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          pick(e.altKey);
        }
      }}
    >
      {icon}
      <span>{label}</span>
      {hint && <span className="r">{hint}</span>}
    </div>
  );
}

/** An action row of a chip menu (not a choice): Spread sizes, Spread themes. */
export function ChipAction({ id, label, hint, run }: { id: string; label: string; hint?: string | null; run: () => void }) {
  return (
    <div
      role="menuitem"
      tabIndex={-1}
      className="v-li"
      data-item={id}
      onClick={run}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          run();
        }
      }}
    >
      <span>{label}</span>
      {hint && <span className="r">{hint}</span>}
    </div>
  );
}

export function SizeChip({ frame }: { frame: Frame }) {
  const tone = useChipTone();
  const facts = useFrameFacts(frame.id);
  const simple = useView((s) => s.depth === "draft");
  const { chip, at, toggle, close } = useChipMenu();
  const width = facts?.viewport ?? frame.w;
  const label = sizeChipLine(width, simple);
  const words = sizeChipText(width, simple);
  return (
    <>
      <button
        ref={chip}
        type="button"
        className="v-chip ed-chipbtn"
        aria-label={`Size: ${label}`}
        aria-haspopup="menu"
        aria-expanded={at ? true : undefined}
        data-open={at ? "" : undefined}
        data-testid="editor-frame-size"
        data-tone={tone}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={toggle}
      >
        {/* The device and the width as one: "Desktop · 1280" (Simple: "Desktop"). */}
        {words.name}
        {words.width && (
          <>
            {" "}
            <span className="ed-sz">· {words.width}</span>
          </>
        )}
        <Chevron />
      </button>
      {at && (
        <ChipMenu label={`${frame.name} size`} at={at} opener={chip.current} onClose={close} testId="editor-frame-size-menu">
          <SizeRows frame={frame} width={width} simple={simple} close={close} />
        </ChipMenu>
      )}
    </>
  );
}

/** The size menu's rows; the size chip's menu and the frame menu's Size (when the header has no room for the chip, #1412). */
export function SizeRows({ frame, width, simple, close }: { frame: Frame; width: number; simple: boolean; close: (refocus: boolean) => void }) {
  const viewports = useAppViewports();
  const commands = useFrameCommands();
  const frames = useDoc((s) => s.frames);
  const rows = sizeRows(viewports, simple, frame.h, canvasSizes(frame, frames));
  const on = currentRow(rows, width);
  // Custom: width and height as typed; both are held to the same range (CUSTOM_MIN to CUSTOM_MAX).
  const [custom, setCustom] = useState<{ w: string; h: string } | null>(null);
  const apply = (w: number, alt: boolean, h = frame.h) => {
    close(true);
    if (alt && commands.addSized) return commands.addSized(frame.id, w, h);
    if (!commands.resize || (w === frame.w && h === frame.h)) return;
    const undo = undoRouter.asOne(() => {
      for (const m of commands.move ? makeRoom(frame, w, h, frames) : []) commands.move!(m.id, m.x, m.y);
      commands.resize?.(frame.id, w, h);
    });
    toast(`Resized to ${sizeText(w, h)}`, { undo });
  };
  const disabled = !commands.resize;
  const groups: { key: string; title: string | null; rows: typeof rows }[] = [
    { key: "breakpoints", title: "Breakpoints", rows: rows.filter((r) => r.group === "breakpoints") },
    { key: "presets", title: simple ? null : "Devices", rows: rows.filter((r) => r.group === "presets") },
  ];
  const customW = custom === null ? null : parseCustomWidth(custom.w);
  const customH = custom === null ? null : parseCustomWidth(custom.h);
  const applyCustom = (alt: boolean) => {
    if (customW === null || customH === null) return;
    if (!alt) noteTyped(frame.id, customW, customH);
    apply(customW, alt, customH);
  };
  // FR-7: Spread sizes fans this screen out at every breakpoint (Simple: the three devices), as its own row. A spread or
  // pinned frame (`stateOf`) is part of a row already, so only a screen's own frame offers it.
  const spreadWidths = spreadSizeWidths(rows);
  const spreadable = !!commands.spreadSizes && !frame.stateOf && spreadWidths.length > 1;
  // FR-7: states × sizes in one Spread, for a screen with states besides the one it shows.
  const facts = useFrameFacts(frame.id);
  const gridCount = gridFrameCount(gridStates(facts).length, spreadWidths.length);
  const gridable = spreadable && !!commands.spreadGrid && gridStates(facts).length > 0;
  const [confirmGrid, setConfirmGrid] = useState(false);
  return (
    <div title={disabled ? COMING_SOON : undefined} aria-disabled={disabled ? true : undefined} className="ed-chipmenu-body">
      {groups
        .filter((g) => g.rows.length)
        .map((g) => (
          <div key={g.key} role="group" aria-label={g.title ?? "Devices"} className="ed-chipmenu-group">
            {g.title && <span className="v-gh">{g.title}</span>}
            {g.rows.map((r) => (
              <ChipRow key={r.id} id={r.id} on={r.id === on} label={r.label} hint={r.hint} pick={(alt) => apply(r.width, alt, r.height)} />
            ))}
          </div>
        ))}
      {spreadable && (
        <>
          <div className="v-sep" role="separator" />
          <ChipAction
            id="spread-sizes"
            label={simple ? "Show all sizes" : "Spread sizes"}
            hint={simple ? null : `${spreadWidths.length}`}
            run={() => {
              close(true);
              commands.spreadSizes?.(frame.id, spreadWidths);
            }}
          />
          {gridable && (
            <ChipAction
              id="spread-grid"
              label={confirmGrid ? `Make ${gridCount} frames?` : simple ? "Show all looks at all sizes" : "Spread states × sizes"}
              hint={confirmGrid ? "Spread" : `${gridCount}`}
              run={() => {
                // More than 12 frames asks first (FR-7): the row says how many, and a second pick spreads them.
                if (gridNeedsConfirm(gridCount) && !confirmGrid) return setConfirmGrid(true);
                close(true);
                commands.spreadGrid?.(frame.id, spreadWidths);
              }}
            />
          )}
        </>
      )}
      {!simple && (
        <>
          <div className="v-sep" role="separator" />
          {custom === null ? (
            <ChipRow
              id="custom"
              on={!on}
              label="Custom"
              hint={on ? null : sizeText(width, frame.h)}
              pick={() => setCustom({ w: String(width), h: String(frame.h) })}
            />
          ) : (
            <div
              className="v-li ed-chipmenu-custom"
              role="group"
              aria-label="Custom size"
              // Leaving the two fields with a valid, changed size applies it, as Enter does.
              onBlur={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                if (customW !== null && customH !== null && (customW !== width || customH !== frame.h)) applyCustom(false);
              }}
            >
              <input
                autoFocus
                inputMode="numeric"
                aria-label="Custom width in px"
                aria-invalid={customW === null ? true : undefined}
                data-testid="editor-frame-size-custom"
                value={custom.w}
                min={CUSTOM_MIN}
                max={CUSTOM_MAX}
                onChange={(e) => setCustom({ ...custom, w: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    applyCustom(e.altKey);
                  }
                }}
              />
              <span className="r" aria-hidden="true">
                ×
              </span>
              <input
                inputMode="numeric"
                aria-label="Custom height in px"
                aria-invalid={customH === null ? true : undefined}
                data-testid="editor-frame-size-custom-h"
                value={custom.h}
                min={CUSTOM_MIN}
                max={CUSTOM_MAX}
                onChange={(e) => setCustom({ ...custom, h: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    applyCustom(e.altKey);
                  }
                }}
              />
              <span className="r">px</span>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export const SIZE_CHIP: FrameChip = { id: "size", order: 20, kind: "other", collapses: true, Chip: SizeChip };

registerFrameChip(SIZE_CHIP);
