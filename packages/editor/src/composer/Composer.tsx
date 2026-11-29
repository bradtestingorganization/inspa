/**
 * The composer (master doc › E10 Composer; #609, part 1): one input at the bottom of the canvas for commands (/),
 * going to a screen (⌘P) and prompting the agent (⌘K). Built so far: the frame (CM-1), the input with its control
 * row (CM-3), / commands (CM-3b, built-ins plus `registerCommand`), the permission mode (CM-3e), the target chip for
 * the selected frames (CM-4), ×3 (CM-7), the agent's name (CM-8, plain ink), Send (CM-10), the suggestions (CM-11)
 * and the no-agent state. The +, @ and voice menus, attachments, the agent picker and the element chip are part 2.
 *
 * It holds no project state: it reads the doc and view stores and sends through the host's `prompt` command, one
 * prompt per target. Without `prompt` (no agent connected), commands and Go to still work and the prompt row says how
 * to connect, in place. Classes are the kit's (@inspa/kit/composer.css); composer.css only places it.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useStore } from "zustand";
import "@inspa/kit/composer.css";
import "./composer.css";
import type { Frame } from "../doc.js";
import { createPanelCamera } from "../panels/flights.js";
import { flyTarget } from "../panels/geometry.js";
import { useCommands, useDoc, useView, useViewApi } from "../stores.js";
import type { EditorCommands } from "../stores.js";
import { commandList, onCommandsChange, type ComposerCommand } from "./commands.js";
import { createComposerStore, PERMISSION_LABEL, type ComposerStore, type PermissionMode } from "./store.js";
import { activeIndex, suggestions, type Suggestion } from "./suggest.js";
import { inputKey, useComposerKeys } from "./useComposerKeys.js";

export { registerCommand, type ComposerCommand } from "./commands.js";

/** One target of a prompt: a frame, or the whole screen when the chip was removed. */
export interface PromptTarget {
  frameId: string | null;
  name: string;
}

/** What the composer sends for one target. Several targets send one each (#559, "one prompt over many targets"). */
export interface ComposerPrompt {
  text: string;
  target: PromptTarget;
  /** The run's leash (CM-3e). */
  mode: PermissionMode;
  /** CM-7: ask for three options. */
  x3: boolean;
}

/** The host's composer commands, beside the editor's own (the host passes them in the same `commands`). */
export interface ComposerCommands {
  /** Sends one prompt to the agent; resolves when its run is done. Left out: no agent connected (state 5). */
  prompt?: (p: ComposerPrompt) => Promise<void> | void;
  /** The connected agent's name (CM-8), "Claude Code" when the host doesn't say. */
  agentName?: string;
}

const MIN_INPUT = 280;

function useCommandList(): readonly ComposerCommand[] {
  const ref = useRef<readonly ComposerCommand[]>(commandList());
  const subscribe = useCallback(
    (cb: () => void) =>
      onCommandsChange(() => {
        ref.current = commandList();
        cb();
      }),
    [],
  );
  return useSyncExternalStore(subscribe, () => ref.current);
}

/** The targets: the selected frames, each by its screen name. */
export function targetsFor(selection: readonly string[], frames: readonly Frame[]): PromptTarget[] {
  return selection.flatMap((id) => {
    const f = frames.find((x) => x.id === id);
    return f ? [{ frameId: f.id, name: f.name }] : [];
  });
}

/** CM-4: one frame reads its screen name; several read the count. */
export function chipLabel(targets: readonly PromptTarget[]): string {
  if (!targets.length) return "";
  return targets.length === 1 ? targets[0]!.name : `${targets.length} screens`;
}

/** State 1 and 2: the placeholder names what will change. */
export function placeholderFor(targets: readonly PromptTarget[], canPrompt: boolean): string {
  if (!canPrompt) return "Go to a screen, or type / for commands";
  if (!targets.length) return "Describe a change, or type / for commands";
  return targets.length === 1 ? `Describe a change to ${targets[0]!.name}` : "Describe a change to these";
}

export function Composer({ store: storeProp }: { store?: ComposerStore } = {}) {
  const [own] = useState(() => storeProp ?? createComposerStore());
  const store = storeProp ?? own;
  const s = useStore(store);
  const commands = useCommands() as EditorCommands & ComposerCommands;
  const view = useViewApi();
  const frames = useDoc((d) => d.frames);
  const selection = useView((v) => v.selection);
  const hidden = useView((v) => v.chromeHidden);
  const list = useCommandList();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(0);

  const canPrompt = !!commands.prompt;
  const selected = useMemo(() => targetsFor(selection, frames), [selection, frames]);
  const targets = s.targetCleared ? [] : selected;
  const rows = useMemo(() => (s.open ? suggestions({ text: s.text, goTo: s.goTo, commands: list, frames }) : []), [s.open, s.text, s.goTo, list, frames]);
  const active = activeIndex(rows, s.active, s.goTo);

  // A new selection brings its chip back.
  useEffect(() => store.getState().setTargetCleared(false), [selection, store]);

  const focus = useCallback(() => {
    store.getState().setOpen(true);
    inputRef.current?.focus();
  }, [store]);
  // ⌘K and ⌘P leave a modal sheet (SF-1) alone: focus never goes to the composer under it.
  const isHidden = useCallback(() => view.getState().chromeHidden || view.getState().sheet !== null, [view]);
  useComposerKeys(store, focus, isHidden);
  usePlacement(wrapRef, setLeft);

  const fly = useCallback(
    (f: Frame) => {
      const host = wrapRef.current?.parentElement;
      const w = host?.clientWidth || window.innerWidth;
      const h = host?.clientHeight || window.innerHeight;
      view.getState().select(f.id);
      createPanelCamera(view, () => ({ w, h })).fly(flyTarget(view.getState().camera, f, w, h, null));
    },
    [view],
  );

  const send = useCallback(
    async (x3: boolean) => {
      const st = store.getState();
      const text = st.text.trim();
      if (!text || !commands.prompt) return;
      const to: PromptTarget[] = targets.length ? targets : [{ frameId: null, name: "" }];
      st.sent(text);
      setBusy((n) => n + 1);
      try {
        // Several targets: one run each, sent in turn until the server-side queue (#556) lands.
        for (const target of to) await commands.prompt({ text, target, mode: st.mode, x3: x3 || st.x3 });
      } finally {
        setBusy((n) => n - 1);
        store.getState().afterRun();
      }
    },
    [store, commands, targets],
  );

  const pick = useCallback(
    (row: Suggestion | undefined, x3 = false) => {
      if (!row) return;
      const st = store.getState();
      if (row.kind === "prompt") return void send(x3);
      if (row.kind === "place") {
        st.clear();
        fly(row.frame);
        return;
      }
      if (row.command.name === "go-to" && !row.command.run) {
        st.setText("");
        st.setGoTo(true);
        return;
      }
      st.clear();
      row.command.run?.();
    },
    [store, send, fly],
  );

  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const el = e.currentTarget;
    const k = inputKey(e, s.text, el.selectionStart === 0 && el.selectionEnd === 0);
    if (!k || k === "newline") return;
    const st = store.getState();
    switch (k) {
      case "send":
      case "send-x3":
        e.preventDefault();
        if (rows.length) pick(rows[active], k === "send-x3");
        else if (k === "send-x3" || s.text.trim()) void send(k === "send-x3");
        return;
      case "accept": {
        const row = rows[active];
        if (!row || row.kind === "prompt") return;
        e.preventDefault();
        if (row.kind === "command") st.setText(`/${row.command.name} `);
        else pick(row);
        return;
      }
      case "mode":
        e.preventDefault();
        st.cycleMode();
        return;
      case "recall":
        if (!st.lastPrompt) return;
        e.preventDefault();
        st.setText(st.lastPrompt);
        return;
      case "up":
      case "down":
        if (!rows.length) return;
        e.preventDefault();
        st.setActive((active + (k === "up" ? rows.length - 1 : 1)) % rows.length);
        return;
      case "leave":
        e.preventDefault();
        if (st.goTo) st.setGoTo(false);
        else el.blur();
        return;
      case "untarget":
        if (st.goTo) {
          e.preventDefault();
          st.setGoTo(false);
        } else if (targets.length) {
          e.preventDefault();
          st.setTargetCleared(true);
        }
        return;
    }
  };

  const onBlur = (e: React.FocusEvent) => {
    // Blur collapses it and keeps the text as a draft; a click inside (a control, a row) keeps it open.
    if (wrapRef.current?.contains(e.relatedTarget as Node | null)) return;
    store.getState().setOpen(false);
    store.getState().setGoTo(false);
  };

  if (hidden) return null;
  const open = s.open;
  const hasText = s.text.trim().length > 0;
  const agent = commands.agentName ?? "Claude Code";
  // The agent chip's "Manage agents" (C10, Decisions › Settings and agents): Settings opens on Connections, the same
  // place the mark menu's Connections goes; a host with its own surface for it (`commands.connections`) wins.
  const manageAgents = () => (commands.connections ? commands.connections() : view.getState().openSheet("settings", "connections"));

  return (
    <div className="ed-compwrap" ref={wrapRef} style={{ left }} data-testid="composer-wrap" onBlur={onBlur}>
      {open && rows.length > 0 && (
        <div className="v-sugg ed-sugg" role="listbox" id="composer-sugg" aria-label="Suggestions" data-testid="composer-sugg">
          {rows.map((row, i) => (
            <SuggestionRow
              key={rowKey(row)}
              id={`composer-row-${i}`}
              row={row}
              on={i === active}
              canPrompt={canPrompt}
              agent={agent}
              onPick={() => pick(row)}
            />
          ))}
        </div>
      )}
      <div
        className={`v-comp ed-comp${open ? " v-comp--open" : ""}`}
        data-testid="composer"
        data-open={open ? "" : undefined}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) e.preventDefault();
          if (!open) focus();
        }}
      >
        <div className={open ? "v-cbox" : "v-in"} style={{ minWidth: open ? undefined : MIN_INPUT }}>
          <div className={open ? "v-ctext" : "ed-cline"}>
            {s.goTo && (
              <span className="v-chip2" data-testid="composer-goto">
                Go to
              </span>
            )}
            {!s.goTo && targets.length > 0 && (
              <span className="v-chip2 v-chip2--sel" data-testid="composer-target" title={targets.map((t) => t.name).join(", ")}>
                {chipLabel(targets)}
              </span>
            )}
            <textarea
              ref={inputRef}
              rows={1}
              value={s.text}
              aria-label="Composer"
              aria-controls={rows.length ? "composer-sugg" : undefined}
              aria-activedescendant={rows.length && active >= 0 ? `composer-row-${active}` : undefined}
              placeholder={s.goTo ? "A screen" : placeholderFor(targets, canPrompt)}
              data-testid="composer-input"
              onFocus={() => store.getState().setOpen(true)}
              onChange={(e) => store.getState().setText(e.target.value)}
              onKeyDown={onKeyDown}
            />
            {!open && <span className="v-chint">⌘K</span>}
          </div>
          {open && !canPrompt && (
            <div className="v-cctl ed-noagent" data-testid="composer-noagent">
              <span className="v-chint">Commands and search work. To prompt, connect an agent.</span>
              <span className="v-csp" />
              <button type="button" className="v-mod v-mod--agent" data-testid="composer-connect" onClick={manageAgents}>
                <b>Sign in to Claude</b>
              </button>
            </div>
          )}
          {open && canPrompt && (
            <div className="v-cctl" data-testid="composer-controls">
              <button
                type="button"
                className={`v-mod${s.mode === "auto" ? " v-mod--auto" : ""}`}
                data-testid="composer-mode"
                data-mode={s.mode}
                title="Next permission mode (⇧Tab)"
                onClick={() => store.getState().cycleMode()}
              >
                {PERMISSION_LABEL[s.mode]}
              </button>
              <button
                type="button"
                className="v-mod v-mod--agent"
                data-testid="composer-agent"
                title="Manage agents (Settings › Connections)"
                aria-label={`${agent}: manage agents`}
                onClick={manageAgents}
              >
                <b>{agent}</b>
              </button>
              <button
                type="button"
                className={`v-mod${s.x3 ? " v-mod--on" : ""}`}
                aria-pressed={s.x3}
                data-testid="composer-x3"
                title="Three options (⌘↵ sends as ×3)"
                onClick={() => store.getState().toggleX3()}
              >
                ×3
              </button>
              <span className="v-csp" />
              <span className="v-chint">{busy > 0 ? "Running" : "↵ send · ⇧↵ new line · ⌘↵ ×3"}</span>
              <button
                type="button"
                className={`v-send${hasText ? "" : " v-send--off"}`}
                aria-label="Send"
                aria-disabled={!hasText}
                data-testid="composer-send"
                onClick={() => void send(false)}
              >
                <svg viewBox="0 0 14 14" aria-hidden="true">
                  <path d="M7 11.5V2.5M3 6.5l4-4 4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function rowKey(row: Suggestion): string {
  return row.kind === "command" ? `c:${row.command.name}` : row.kind === "place" ? `p:${row.frame.id}` : "prompt";
}

function SuggestionRow({
  id,
  row,
  on,
  canPrompt,
  agent,
  onPick,
}: {
  id: string;
  row: Suggestion;
  on: boolean;
  canPrompt: boolean;
  agent: string;
  onPick: () => void;
}) {
  const props = {
    id,
    role: "option" as const,
    "aria-selected": on,
    className: `v-li${on ? " v-li--on" : ""}`,
    "data-kind": row.kind,
    onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
    onClick: onPick,
  };
  if (row.kind === "command") {
    return (
      <div {...props} data-testid={`composer-row-command-${row.command.name}`}>
        <span>/{row.command.name}</span>
        <span className="ed-sdesc">{row.command.description}</span>
        {row.command.key && <span className="k2">{row.command.key}</span>}
      </div>
    );
  }
  if (row.kind === "place") {
    return (
      <div {...props} data-testid={`composer-row-place-${row.frame.id}`}>
        <span>Go to {row.frame.name}</span>
        <span className="r">{row.frame.route || "draft"}</span>
      </div>
    );
  }
  return (
    <div {...props} data-testid="composer-row-prompt" aria-disabled={!canPrompt}>
      <span className="ed-sprompt">{canPrompt ? row.text : "Connect an agent to send this"}</span>
      <span className="r">{canPrompt ? `Ask ${agent} ↵` : "Settings › Connections"}</span>
    </div>
  );
}

/** CM-1: centred on the canvas area right of the open panel, so it never sits under it. */
function usePlacement(ref: React.RefObject<HTMLDivElement | null>, setLeft: (n: number) => void) {
  useLayoutEffect(() => {
    const wrap = ref.current;
    const host = wrap?.parentElement;
    if (!wrap || !host) return;
    const measure = () => {
      const rail = host.querySelector<HTMLElement>(".ed-rail[data-open]");
      if (!rail) return setLeft(0);
      const r = rail.getBoundingClientRect();
      setLeft(Math.max(0, Math.round(r.right - host.getBoundingClientRect().left)));
    };
    measure();
    // Only the rail's open state and the window's size move it: the camera's per-frame style writes don't.
    const mo = new MutationObserver(measure);
    mo.observe(host, { subtree: true, attributes: true, attributeFilter: ["data-open"] });
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    const rail = host.querySelector(".ed-rail");
    if (ro && rail) ro.observe(rail);
    window.addEventListener("resize", measure);
    return () => {
      mo.disconnect();
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref, setLeft]);
}
