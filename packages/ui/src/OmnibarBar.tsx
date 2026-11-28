/**
 * The resting bar (#1358, ui-revamp §11.1 and §11.4): on the canvas home the omnibar also rests
 * as a bar at the bottom centre, above the tool group, because there is no composer at session
 * level. At rest it shows the target chip, the placeholder and ⌘K; clicking it opens the omnibar.
 *
 * While a prompt runs it carries the comet (it is Inspa's own surface: the spark is never drawn on
 * the screens, #1364) and says the next prompt waits its turn; the step, the time and Cancel are on
 * the run strip just above the dock (Ink v8, the prototype's #strip). Clicking it still opens the
 * omnibar, and what is asked then waits its turn (#733). When the run lands it says what changed,
 * with View changes. It never opens a panel by itself.
 *
 * You type in the bar itself (as in the editor's dock): focusing it opens the dock's Ask tray above it
 * (./DockAsk.tsx: Ask the agent, 3 options, a ticket, recent prompts); Enter asks, Shift+Enter asks for
 * options, Esc folds it back. ⌘K (its key cap) still opens the full omnibar for commands.
 */
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatKeys, shortcutKeys } from "./commands.js";
import { Icon } from "./Icon.js";
import type { IconName } from "./icons.js";
import { DockAsk } from "./DockAsk.js";
import { useDepthFlags } from "./modes/index.js";
import { levelOf, type OmnibarAsk, type OmnibarChip, type OmnibarLevel, type OmnibarTicket, placeholderFor } from "./palette/omnibar.js";
import { OPTIONS_COUNT } from "./palette/verbs.js";
import { RunStrip } from "./RunStrip.js";
import type { BarState } from "./sessionPrompt.js";

const CHIP_ICON: Record<OmnibarLevel, IconName> = { session: "flows", screen: "screen", element: "component" };

/** What the bar says while a run goes on: the step itself is on the run strip above the dock. */
export const QUEUE_PLACEHOLDER = "Queue the next change…";

export interface OmnibarBarProps {
  /** What the omnibar would act on, widest first: the session, then the one selected screen. */
  chips: readonly OmnibarChip[];
  bar: BarState;
  mac?: boolean;
  onOpen: () => void;
  onCancel: () => void;
  onDismiss: () => void;
  onViewChanges: () => void;
  /** Ask the agent with what was typed in the bar; omitted = asking isn't available here. */
  onAsk?: (ask: OmnibarAsk) => void;
  /** Why asking at this level can't run now, or null. */
  askBlocked?: (level: OmnibarLevel, options: number) => string | null;
  /** Create a ticket from what was typed. */
  onTicket?: (ticket: OmnibarTicket) => void;
  /** The session's prompts, newest first (the tray's Recent). */
  recent?: readonly string[];
}

export function OmnibarBar({ chips, bar, mac, onOpen, onCancel, onDismiss, onViewChanges, onAsk, askBlocked, onTicket, recent }: OmnibarBarProps) {
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  // Enter asks for the depth's default: one edit in Pro, ×3 in Simple (#53).
  const { defaultOptions } = useDepthFlags();
  // The run strip sits above the dock's bar, in the dock (a flex column); outside a dock it follows the bar.
  const [dock, setDock] = useState<HTMLElement | null>(null);
  // It rests above the tool group, whatever height that wraps to.
  useLayoutEffect(() => {
    const el = root.current;
    setDock(el?.closest<HTMLElement>(".ip-dock") ?? null);
    const tools = el?.closest(".ip-home")?.querySelector<HTMLElement>(".ip-tools--home");
    if (!el || !tools) return;
    const lift = () => el.style.setProperty("--ip-omnibar-lift", `${tools.offsetHeight}px`);
    lift();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(lift);
    ro.observe(tools);
    return () => ro.disconnect();
  }, []);

  // The dock opens (the Ask tray shows, the tools fold away) while the bar's field has focus, as in the editor.
  useEffect(() => {
    const el = field.current;
    const d = el?.closest<HTMLElement>(".ip-dock");
    if (!el || !d) return;
    const open = () => d.setAttribute("data-open", "");
    const close = (e: FocusEvent) => {
      if (e.relatedTarget instanceof Node && d.contains(e.relatedTarget)) return;
      d.removeAttribute("data-open");
    };
    el.addEventListener("focus", open);
    d.addEventListener("focusout", close);
    return () => {
      el.removeEventListener("focus", open);
      d.removeEventListener("focusout", close);
      d.removeAttribute("data-open");
    };
  }, [bar.state === "landed"]);

  const target = chips[chips.length - 1];
  const level = levelOf(chips);
  const placeholder = `${placeholderFor(chips)}…`;
  const keys = formatKeys(shortcutKeys("palette"), mac);
  const busy = bar.state === "running" || bar.state === "finding";
  const strip =
    bar.state === "running" || bar.state === "finding" ? (
      <RunStrip
        step={bar.text}
        queued={bar.state === "running" ? bar.queued : 0}
        thumb={bar.state === "running" ? bar.thumb : undefined}
        onCancel={bar.state === "running" && bar.canCancel ? onCancel : undefined}
        testId="omnibar-rest-strip"
        stepTestId="omnibar-rest-step"
        queuedTestId="omnibar-rest-queued"
        cancelTestId="omnibar-rest-cancel"
      />
    ) : null;
  const blocked = (lvl: OmnibarLevel, options: number) => (onAsk ? (askBlocked?.(lvl, options) ?? null) : "Open a screen to ask for a change");
  const fold = () => {
    dock?.removeAttribute("data-open");
    field.current?.blur();
  };
  const ask = (lvl: OmnibarLevel, options: number) => {
    const typed = text.trim();
    if (!typed || !onAsk || blocked(lvl, options)) return;
    onAsk({ text: typed, level: lvl, options });
    setText("");
    fold();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      fold();
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      ask(level, e.shiftKey ? OPTIONS_COUNT : defaultOptions);
    } else if (e.key === "ArrowUp" && !text && recent?.[0]) {
      e.preventDefault();
      setText(recent[0]);
    }
  };
  const tray = (
    <DockAsk
      chips={chips}
      text={text}
      {...(recent ? { recent } : {})}
      {...(mac !== undefined ? { mac } : {})}
      blocked={blocked}
      onAsk={(lvl, options) => ask(lvl, options)}
      {...(onTicket ? { onTicket: (lvl: OmnibarLevel) => { onTicket({ text: text.trim(), level: lvl }); setText(""); } } : {})}
      onFill={(t) => {
        setText(t);
        field.current?.focus();
      }}
    />
  );
  const shown = bar.state === "rest" ? placeholder : busy ? QUEUE_PLACEHOLDER : bar.text;
  if (bar.state !== "landed")
    return (
      <div ref={root} className={`ip-omnibar-rest${busy ? " ip-spark" : ""}`} data-testid="omnibar-rest" data-state={bar.state} data-level={level}>
        <label className="ip-omnibar-open ip-omnibar-field" title={busy ? "Ask for something else: it waits for the running change" : "Type what to change; Enter asks the agent"}>
          <span className="ip-omni-chip ip-omnibar-chip" data-level={level} data-testid="omnibar-rest-chip">
            <Icon name={CHIP_ICON[level]} className="ip-omni-icon" />
            <span className="ip-omni-chip-label">{target?.label ?? "Session"}</span>
          </span>
          <input
            ref={field}
            className="ip-omnibar-input"
            data-testid="omnibar-rest-input"
            aria-label={`Ask about ${target?.label ?? "the session"}`}
            placeholder={shown}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            spellCheck={false}
            autoComplete="off"
          />
          <span className="ip-sr-only" data-testid="omnibar-rest-text">
            {shown}
          </span>
        </label>
        <button type="button" className="ip-omnibar-keys" data-testid="omnibar-rest-open" aria-haspopup="dialog" aria-label="Open the omnibar: commands and search" title={`Commands and search (${keys}, or /)`} onClick={onOpen}>
          <kbd className="ip-kbd">{keys}</kbd>
        </button>
        <span className="ip-sr-only" role="status">
          {bar.state === "rest" ? "" : bar.text}
        </span>
        {strip && (dock ? createPortal(strip, dock) : strip)}
        {dock ? createPortal(tray, dock) : tray}
      </div>
    );
  return (
    <div ref={root} className={`ip-omnibar-rest${busy ? " ip-spark" : ""}`} data-testid="omnibar-rest" data-state={bar.state} data-level={level}>
      <button
        type="button"
        className="ip-omnibar-open"
        data-testid="omnibar-rest-open"
        aria-haspopup="dialog"
        aria-label={`${bar.text}. Open the omnibar`}
        title={`Ask, find or run a command (${keys}, or /)`}
        onClick={onOpen}
      >
        <span className="ip-omni-chip ip-omnibar-chip" data-level={level} data-testid="omnibar-rest-chip">
          <Icon name={CHIP_ICON[level]} className="ip-omni-icon" />
          <span className="ip-omni-chip-label">{target?.label ?? "Session"}</span>
        </span>
        <span className="ip-omnibar-text" data-testid="omnibar-rest-text">
          {bar.text}
        </span>
      </button>
      {/* What it is doing, for a screen reader: the button's own name is the action. */}
      <span className="ip-sr-only" role="status">
        {bar.text}
      </span>
      {bar.canView && (
        <button type="button" className="ip-toggle" data-testid="omnibar-rest-view" onClick={onViewChanges}>
          View changes
        </button>
      )}
      <button type="button" className="ip-icon-btn" aria-label="Clear this message" title="Clear" onClick={onDismiss}>
        <Icon name="close" />
      </button>
    </div>
  );
}
