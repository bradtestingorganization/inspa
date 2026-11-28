/**
 * The command palette (⌘K / Ctrl+K), which is the omnibar (#1357): chips for what it acts on, Ask
 * and Ticket rows, commands and Find. And the `?` keyboard cheat sheet (#270).
 */
import { perfMarkNextFrame } from "./perf.js";
import { Fragment, type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  type Command,
  type FindKind,
  formatKeys,
  type KeyLike,
  type ShortcutId,
  shortcutOf,
  SHORTCUTS,
  shortcutKeys,
  WORKS_WHILE_TYPING,
} from "./commands.js";
import { Icon } from "./Icon.js";
import type { IconName } from "./icons.js";
import { NUDGE_HELP } from "./nudge.js";
import {
  FIXED_ROWS,
  levelOf,
  MODE_HEADS,
  type OmnibarAsk,
  type OmnibarChip,
  type OmnibarLevel,
  omnibarList,
  type OmnibarRow,
  type OmnibarTicket,
  parseQuery,
  placeholderFor,
  SECTION_LABELS,
} from "./palette/omnibar.js";
import { useDepthFlags } from "./modes/index.js";
import { OPTIONS_COUNT, verb } from "./palette/verbs.js";
import { isTreeNavShortcut, treeNavAllowed } from "./treeNav.js";

const typingIn = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable;
};

/**
 * Runs a workspace shortcut (#270) for a key press in this window, or one the app's overlay
 * forwarded (`inspa:key`, focus inside the iframe). `handle` returns true when it used the key.
 * Esc is left to the existing selection / dialog handlers. While typing in a field only ⌘K and
 * ⌘Enter work; inside an open dialog only ⌘K does.
 */
export function useShortcuts(handle: (id: ShortcutId) => boolean): (e: KeyLike) => boolean {
  const ref = useRef(handle);
  ref.current = handle;
  const dispatch = useRef((e: KeyLike & { target?: EventTarget | null }): boolean => {
    const id = shortcutOf(e);
    if (!id || id === "clear") return false;
    // A bare key (`/` opens the omnibar, #1357) is typing when a field has focus.
    const bare = !e.metaKey && !e.ctrlKey;
    if (typingIn(e.target ?? null) && (bare || !WORKS_WHILE_TYPING.has(id))) return false;
    // Tree navigation (#504): Enter and Tab keep their meaning on a focused button or control.
    if (isTreeNavShortcut(id) && !treeNavAllowed(e.target ?? null, e.key)) return false;
    const inDialog = !!(e.target as HTMLElement | null)?.closest?.("[role=dialog]");
    if (inDialog && (id !== "palette" || bare)) return false;
    return ref.current(id);
  }).current;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (dispatch(e)) e.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dispatch]);
  return dispatch;
}

export interface CommandPaletteProps {
  /**
   * Everything it can run or find, in list order (`palette/*.commands.ts`). A command's `section`
   * says where it is listed: Commands (the default), Find, or with the recent prompts.
   */
  commands: Command[];
  onClose: () => void;
  mac?: boolean;
  /**
   * What it acts on, widest first: the top bar's breadcrumb as chips (`targetChips`). Backspace in
   * an empty input, or a click on a chip, removes the last one. Omitted = the session, no chip row.
   */
  chips?: readonly OmnibarChip[];
  /** The session's prompts, newest first: listed while the input is empty. */
  recent?: readonly string[];
  /**
   * Ask the agent with the text as typed: Tab, Enter on row 1, or ⌘↵ for `OPTIONS_COUNT` options.
   * The omnibar closes first. Omitted = row 1 is shown but can't run.
   */
  onAsk?: (ask: OmnibarAsk) => void;
  /** Why asking can't run at this level right now (shown on row 1), or null when it can. */
  askBlocked?: (level: OmnibarLevel, options: number) => string | null;
  /**
   * Create a ticket from what the chips name (row 2, ui-revamp §11.5). Omitted = the row is shown
   * disabled with a reason. Omnibar 3 wires this.
   */
  onCreateTicket?: (ticket: OmnibarTicket) => void;
  /**
   * `#` lists the repo's open issues (#1359, ui-revamp §11.5): `load` is called the first time `#`
   * is typed, and Enter on an issue calls `start` (a session named for it). Omitted = `#` lists nothing.
   */
  issues?: OmnibarIssues;
  /**
   * What row 1 and Tab ask for. `options` (the wheel's Options slice, #1360) makes them ask for
   * `OPTIONS_COUNT` options, as ⌘↵ does; the default is one change.
   */
  intent?: "ask" | "options";
  /** Open on this level instead of the last chip's (the wheel opened on the screen while an element is selected). */
  level?: OmnibarLevel;
}

/** An open issue, as `#` lists it. */
export interface OmnibarIssue {
  number: number;
  title: string;
  url: string;
}

export interface OmnibarIssues {
  load: () => Promise<readonly OmnibarIssue[]>;
  start: (issue: OmnibarIssue) => void;
}

const NO_CHIPS: readonly OmnibarChip[] = [];
const ROW_ICON: Record<FindKind, IconName> = { screen: "screen", layer: "frame", component: "component", token: "token", ticket: "ticket" };
const CHIP_ICON: Record<OmnibarLevel, IconName> = { session: "flows", screen: "screen", element: "component" };
const ASK = verb("ask");
const OPTIONS = verb("options");
const TICKET = verb("ticket");

/**
 * The omnibar (#1357, ui-revamp §11.1 to §11.3): the command palette given the composer's context.
 * ⌘K or `/` opens it. Chips say what it acts on; row 1 asks the agent and row 2 makes a ticket,
 * always; under them are the commands and Find. Enter runs the highlighted row, Tab always asks,
 * ⌘↵ asks for options. The rows and the highlight come from `palette/omnibar.ts`.
 */
export function CommandPalette({ commands: given, onClose, mac, chips = NO_CHIPS, recent, onAsk, askBlocked, onCreateTicket, issues, intent = "ask", level: openAt }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  // `#` (#1359): the open issues, asked for once, the first time the prefix is typed.
  const [found, setFound] = useState<{ state: "idle" | "loading" | "ready" | "error"; list: readonly OmnibarIssue[]; error?: string }>({ state: "idle", list: [] });
  const mode = parseQuery(query).mode;
  const issuesRef = useRef(issues);
  issuesRef.current = issues;
  useEffect(() => {
    const src = issuesRef.current;
    if (mode !== "tickets" || !src || found.state !== "idle") return;
    setFound({ state: "loading", list: [] });
    src.load().then(
      (list) => setFound({ state: "ready", list }),
      (e: unknown) => setFound({ state: "error", list: [], error: e instanceof Error ? e.message : String(e) }),
    );
  }, [mode, found.state]);
  const commands = useMemo(
    () =>
      found.list.length
        ? [
            ...given,
            ...found.list.map(
              (i): Command => ({
                id: `issue-${i.number}`,
                title: `#${i.number} ${i.title}`,
                keywords: `issue ticket ${i.number}`,
                group: "Start a session",
                section: "find",
                kind: "ticket",
                run: () => issuesRef.current?.start(i),
              }),
            ),
          ]
        : given,
    [given, found.list],
  );
  /** How many chips are left: Backspace in an empty input widens what it acts on, down to the session. */
  const [kept, setKept] = useState(() => (openAt ? chips.findIndex((c) => c.level === openAt) + 1 || chips.length : chips.length));
  /** The row the arrows or the pointer moved to; null = the model's highlight (the best match). */
  const [moved, setMoved] = useState<number | null>(null);
  /** Why the last key did nothing, said under the list. */
  const [note, setNote] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const shown = chips.slice(0, Math.max(1, Math.min(kept, chips.length)));
  const level = levelOf(shown);
  const { rows, active: best } = useMemo(() => omnibarList({ commands, query, ...(recent ? { recent } : {}) }), [commands, query, recent]);
  const active = Math.min(moved ?? best, rows.length - 1);
  const text = query.trim();
  // Focus moves into the palette and, when it closes, back to where it was (#953): the field or
  // control the designer was on, or the canvas iframe. A command that moves focus itself (Find
  // layer) still wins: its effect runs after this cleanup.
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    input.current?.focus();
    perfMarkNextFrame("inspa:palette-shown"); // speed budget (#742)
    return () => {
      const now = document.activeElement;
      if (back && back !== document.body && back.isConnected && (!now || now === document.body)) back.focus?.();
    };
  }, []);
  useEffect(() => {
    const el = list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  const type = (value: string) => {
    setQuery(value);
    setMoved(null);
    setNote(null);
  };
  const widen = () => {
    if (shown.length < 2) return;
    setKept(shown.length - 1);
    setNote(null);
    input.current?.focus();
  };
  const askReason = (options: number): string | null => askBlocked?.(level, options) ?? (onAsk ? null : "Not available here yet");
  /** What row 1 and Tab ask for: one change, or options when the wheel's Options slice opened it or the depth asks
   * for ×3 by default (Simple, #53). */
  const { defaultOptions } = useDepthFlags();
  const asOptions = intent === "options" || defaultOptions > 1;
  const plain = asOptions ? OPTIONS_COUNT : 1;
  const ask = (options: number) => {
    if (!text) return setNote("Type what to change first");
    const reason = askReason(options);
    if (reason || !onAsk) return setNote(reason);
    onClose();
    onAsk({ text, level, options });
  };
  const ticketReason = onCreateTicket ? null : "Not available yet";
  const run = (r: OmnibarRow | undefined) => {
    if (!r) return;
    if (r.type === "ask") return ask(plain);
    if (r.type === "ticket") {
      if (!onCreateTicket) return setNote(ticketReason);
      onClose();
      return onCreateTicket({ text, level });
    }
    if (r.type === "prompt") {
      type(r.text);
      input.current?.focus();
      return;
    }
    if (r.command.disabled) return setNote(r.command.reason ?? null);
    if (r.command.fill !== undefined) {
      // A recipe with no composer to fill (#1381): its text lands here, ready to send or edit.
      type(r.command.fill);
      input.current?.focus();
      return;
    }
    onClose();
    r.command.run();
  };

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === "ArrowDown") setMoved(Math.min(rows.length - 1, active + 1));
    else if (e.key === "ArrowUp") setMoved(Math.max(0, active - 1));
    else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) ask(OPTIONS_COUNT);
    else if (e.key === "Enter") run(rows[active]);
    else if (e.key === "Escape") onClose();
    // Tab always asks (§11.3). With nothing typed it stays the browser's Tab, so focus can move on.
    else if (e.key === "Tab" && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && text) ask(plain);
    else if (e.key === "Backspace" && query === "" && shown.length > 1) widen();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const rowBody = (r: OmnibarRow) => {
    if (r.type === "ask") {
      const reason = askReason(plain);
      return (
        <>
          <Icon name={asOptions ? OPTIONS.icon : ASK.icon} className="ip-omni-icon" />
          <span className="ip-palette-title">
            {asOptions ? OPTIONS.title : ASK.title}
            {text ? <span className="ip-omni-quote">{`: "${text}"`}</span> : null}
            {reason && <span className="ip-palette-reason"> · {reason}</span>}
          </span>
          <kbd className="ip-kbd">{formatKeys(ASK.keys!, mac)}</kbd>
        </>
      );
    }
    if (r.type === "ticket") {
      return (
        <>
          <Icon name={TICKET.icon} className="ip-omni-icon" />
          <span className="ip-palette-title">
            {TICKET.title}
            {ticketReason && <span className="ip-palette-reason"> · {ticketReason}</span>}
          </span>
          {onCreateTicket && <kbd className="ip-kbd">{formatKeys(TICKET.keys!, mac)}</kbd>}
        </>
      );
    }
    if (r.type === "prompt") {
      return (
        <>
          <Icon name="recent" className="ip-omni-icon" />
          <span className="ip-palette-title">{r.text}</span>
          <span className="ip-palette-group">Prompt</span>
        </>
      );
    }
    const c = r.command;
    return (
      <>
        <Icon name={c.section === "recent" ? "recipes" : c.kind ? ROW_ICON[c.kind] : "command"} className="ip-omni-icon" />
        <span className="ip-palette-title">
          {c.title}
          {c.detail && <span className="ip-omni-detail"> {c.detail}</span>}
          {c.disabled && c.reason && <span className="ip-palette-reason"> · {c.reason}</span>}
        </span>
        {c.group && <span className="ip-palette-group">{c.group}</span>}
        {c.shortcut && <kbd className="ip-kbd">{formatKeys(shortcutKeys(c.shortcut), mac)}</kbd>}
      </>
    );
  };
  const disabledRow = (r: OmnibarRow): boolean =>
    r.type === "ask" ? !!askReason(plain) : r.type === "ticket" ? !!ticketReason : r.type === "command" ? !!r.command.disabled : false;
  const nothing = !!text && rows.length === FIXED_ROWS.length;
  // After `#`: what the list is waiting for, or why it is empty.
  const issuesNote =
    mode !== "tickets"
      ? null
      : !issues
        ? "Issues aren't available here"
        : found.state === "error"
          ? (found.error ?? "The issues couldn't be read")
          : found.state !== "ready"
            ? "Loading the open issues…"
            : !found.list.length
              ? "No open issues"
              : rows.length === FIXED_ROWS.length
                ? "No open issue matches"
                : null;

  return (
    <div className="ip-compare-backdrop ip-palette-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section className="ip-palette ip-omni" role="dialog" aria-modal="true" aria-label="Command palette" data-testid="command-palette" data-level={level}>
        {chips.length > 0 && (
          <div className="ip-omni-chips" role="group" aria-label="Acts on" data-testid="omnibar-chips">
            {shown.map((c, i) => (
              <Fragment key={c.level}>
                {i > 0 && (
                  <span className="ip-crumb-sep" aria-hidden="true">
                    /
                  </span>
                )}
                <button
                  type="button"
                  className="ip-omni-chip"
                  data-level={c.level}
                  disabled={shown.length < 2}
                  title={shown.length < 2 ? "It acts on the session" : "Widen what it acts on (Backspace in the empty field)"}
                  onClick={widen}
                >
                  <Icon name={CHIP_ICON[c.level]} className="ip-omni-icon" />
                  <span className="ip-omni-chip-label">{c.label}</span>
                  {c.detail && <span className="ip-omni-detail">{c.detail}</span>}
                </button>
              </Fragment>
            ))}
          </div>
        )}
        <div className="ip-omni-field">
          <Icon name="search" className="ip-omni-icon" />
          <input
            ref={input}
            className="ip-palette-input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="ip-palette-list"
            aria-activedescendant={rows[active] ? `ip-cmd-${rows[active].id}` : undefined}
            aria-label="Ask, find or run a command"
            placeholder={`${placeholderFor(shown)}…`}
            value={query}
            onChange={(e) => type(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <kbd className="ip-kbd" aria-hidden="true">
            Esc
          </kbd>
        </div>
        <ul className="ip-palette-list" role="listbox" id="ip-palette-list" aria-label="Actions and results" ref={list}>
          {rows.map((r, i) => {
            const section = r.type === "prompt" || r.type === "command" ? r.section : null;
            const before = rows[i - 1];
            const head = section && (!before || !("section" in before) || before.section !== section) ? (MODE_HEADS[mode] ?? SECTION_LABELS[section]) : null;
            return (
              <Fragment key={r.id}>
                {head && (
                  <li className="ip-omni-head" role="presentation" data-testid={`omnibar-section-${section}`}>
                    {head}
                  </li>
                )}
                <li
                  id={`ip-cmd-${r.id}`}
                  role="option"
                  data-index={i}
                  data-row={r.type}
                  aria-selected={i === active}
                  aria-disabled={disabledRow(r) || undefined}
                  className="ip-palette-item"
                  onMouseMove={() => i !== active && setMoved(i)}
                  onClick={() => run(r)}
                >
                  {rowBody(r)}
                </li>
              </Fragment>
            );
          })}
          {issuesNote ? (
            <li className="ip-palette-empty" role="presentation" data-testid="omnibar-issues-note">
              {issuesNote}
            </li>
          ) : (
            nothing && (
              <li className="ip-palette-empty" role="presentation">
                No matching commands or places
              </li>
            )
          )}
        </ul>
        <div className="ip-omni-foot">
          <span role="status" data-testid="omnibar-note" className={note ? "ip-omni-note" : "ip-sr-only"}>
            {note}
          </span>
          <span className="ip-omni-keys" aria-hidden="true">
            <span>
              <kbd className="ip-kbd">{formatKeys("enter", mac)}</kbd> Run
            </span>
            <span>
              <kbd className="ip-kbd">{formatKeys(ASK.keys!, mac)}</kbd> {ASK.title}
            </span>
            <span>
              <kbd className="ip-kbd">{formatKeys(OPTIONS.keys!, mac)}</kbd> {OPTIONS_COUNT} options
            </span>
            {shown.length > 1 && (
              <span>
                <kbd className="ip-kbd">{mac ? "⌫" : "Backspace"}</kbd> Widen what it acts on
              </span>
            )}
          </span>
        </div>
      </section>
    </div>
  );
}

export function CheatSheet({ onClose, mac }: { onClose: () => void; mac?: boolean }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);
  return (
    <div className="ip-compare-backdrop ip-palette-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <section
        className="ip-palette ip-cheatsheet"
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
        data-testid="cheat-sheet"
        onKeyDown={(e) => {
          if (e.key === "Escape" || e.key === "?") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="ip-compare-bar">
          <strong className="ip-compare-title">Keyboard shortcuts</strong>
          <button ref={close} type="button" className="ip-icon-btn" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <dl className="ip-cheat-list">
          {[...SHORTCUTS, { id: "palette-slash", keys: "/", label: "Command palette, when no field has focus" }, { id: "select", keys: "v", label: "Toggle select mode" }, { id: "left", keys: "[", label: "Show / hide the left panel" }, { id: "right", keys: "]", label: "Show / hide the right panel" }, ...NUDGE_HELP.map((n, i) => ({ id: `nudge-${i}`, ...n }))].map((s) => (
            <div key={s.id} className="ip-cheat-row">
              <dt>{s.label}</dt>
              <dd>
                <kbd className="ip-kbd">{formatKeys(s.keys, mac)}</kbd>
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
