/**
 * Designer controls over the agent (Ink v8, ui-revamp §12.7): the agent menu in the dock (scope, ask before keeping,
 * lock the selection, House rules), the lock outlines on the page, L to lock or unlock, and the Keep / Discard strip
 * that holds each landed change while "Ask before keeping changes" is on.
 *
 * The controls live in `.inspa/controls.json` and the rules in `.inspa/rules.md` (`/api/controls`, `/api/rules`);
 * core reads both on every edit, so the agent is told the scope and the locks, and a locked element is refused.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { lockKeyOf, type AgentControlsInfo, type AgentControlsPatch, type AgentScope, type InspaApi } from "../api.js";
import { Icon } from "../Icon.js";
import { Dialog } from "../kit/index.js";
import { PROTOCOL_VERSION, type UiToOverlayMessage } from "../protocol.js";
import { Menu } from "../shell/Menu.js";
import type { FrameReadyHandler, ShortcutHandlers } from "./dispatch.js";

export const SCOPES: ReadonlyArray<{ id: AgentScope; label: string; short: string; line: string }> = [
  { id: "element", label: "This element only", short: "Element", line: "Edits stay inside the selected element's file" },
  { id: "component", label: "Its component", short: "Component", line: "May change the component file, so every use updates" },
  { id: "screen", label: "The whole screen", short: "Screen", line: "May change any file the screen renders" },
];

export interface UseControlsArgs {
  api: InspaApi;
  /** The selected element's `data-inspa-src`, or null. */
  selectionSrc: string | null;
  /** The selection's label for messages, e.g. `<Button>`. */
  selectionLabel: string | null;
  broadcast: (msg: UiToOverlayMessage) => void;
  sendTo: (win: Window | null | undefined, msg: UiToOverlayMessage) => void;
  /** No page on the canvas (component view): no lock outlines. */
  componentView: boolean;
  /** The last edit, to hold it for Keep or Discard: a key that changes with each landed change (null = none). */
  landedKey: string | null;
  onDiscard: () => void;
  /** Say something in the status line. */
  say: (text: string) => void;
}

export function useControls({ api, selectionSrc, selectionLabel, broadcast, sendTo, componentView, landedKey, onDiscard, say }: UseControlsArgs) {
  const available = !!(api.getControls && api.saveControls);
  const [controls, setControls] = useState<AgentControlsInfo | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rulesText, setRulesText] = useState("");
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [rulesCount, setRulesCount] = useState(0);

  useEffect(() => {
    if (!available) return;
    let live = true;
    api.getControls!().then(
      (c) => live && setControls(c),
      () => {},
    );
    api.getRules?.().then(
      (r) => live && setRulesCount(r.text.split("\n").filter((l) => l.trim()).length),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [api, available]);

  const save = useCallback(
    async (patch: AgentControlsPatch) => {
      if (!api.saveControls) return null;
      // Optimistic for the plain fields, so a checkbox shows its new state at once; the server's answer replaces it.
      setControls((cur) => (cur ? { ...cur, ...(patch.scope ? { scope: patch.scope } : {}), ...(patch.askFirst !== undefined ? { askFirst: patch.askFirst } : {}) } : cur));
      try {
        const next = await api.saveControls(patch);
        setControls(next);
        return next;
      } catch (e) {
        say(`Couldn't save the agent controls: ${(e as Error).message}`);
        return null;
      }
    },
    [api, say],
  );

  const locks = useMemo(() => controls?.locks ?? [], [controls]);
  const selectedKey = selectionSrc ? lockKeyOf(selectionSrc) : null;
  const selectionLocked = !!selectedKey && locks.includes(selectedKey);

  const toggleLock = useCallback(async () => {
    if (!selectedKey) {
      say("Select an element to lock it from the agent");
      return;
    }
    const name = selectionLabel ?? selectedKey;
    const next = await save(selectionLocked ? { unlock: selectedKey } : { lock: selectedKey });
    if (next) say(selectionLocked ? `${name} unlocked` : `${name} is locked. The agent and options leave it exactly as it is`);
  }, [selectedKey, selectionLabel, selectionLocked, save, say]);

  // The lock outlines on the page, re-sent to every frame that (re)loads.
  const lockMsg = useMemo<UiToOverlayMessage>(() => ({ type: "inspa:lock-markers", version: PROTOCOL_VERSION, locks: componentView ? [] : locks }), [locks, componentView]);
  const lockMsgRef = useRef(lockMsg);
  lockMsgRef.current = lockMsg;
  useEffect(() => {
    if (available) broadcast(lockMsg);
  }, [lockMsg, available, broadcast]);
  const onFrameReady: FrameReadyHandler = ({ source }) => {
    if (available) sendTo(source, lockMsgRef.current);
  };

  const shortcuts = {
    lock: () => {
      if (!available || !selectedKey) return false;
      void toggleLock();
      return true;
    },
  } satisfies ShortcutHandlers;

  // Ask before keeping changes: each landed change waits for Keep or Discard.
  const [decided, setDecided] = useState<string | null>(null);
  const holding = !!controls?.askFirst && !!landedKey && decided !== landedKey;

  const openRules = async () => {
    setRulesError(null);
    try {
      setRulesText((await api.getRules!()).text);
    } catch {
      setRulesText("");
    }
    setRulesOpen(true);
  };
  const saveRules = async () => {
    try {
      const r = await api.saveRules!(rulesText);
      setRulesCount(r.text.split("\n").filter((l) => l.trim()).length);
      setRulesOpen(false);
      say(`${r.text.split("\n").filter((l) => l.trim()).length} house rules saved to ${r.file}`);
    } catch (e) {
      setRulesError((e as Error).message);
    }
  };

  const scope = SCOPES.find((s) => s.id === (controls?.scope ?? "component"))!;
  const menu: ReactNode = available ? (
    <Menu
      label="What the agent may change"
      testId="agent-controls"
      triggerClass="ip-leash"
      title={`The agent may change: ${scope.label.toLowerCase()}. Locks, ask before keeping, House rules`}
      plain
      value={
        <>
          <Icon name="lock" />
          <span className="ip-leash-label">{scope.short}</span>
        </>
      }
    >
      <div className="ip-leash-pop" data-testid="agent-controls-pop">
        <p className="ip-menu-label">What the agent may change</p>
        <span className="ip-seg" role="group" aria-label="Agent scope">
          {SCOPES.map((s) => (
            <button key={s.id} type="button" className="ip-toggle ip-leash-scope" aria-pressed={scope.id === s.id} data-menu-close="" onClick={() => void save({ scope: s.id }).then((n) => n && say(`The agent may now change ${s.label.toLowerCase()}`))}>
              <span>{s.label}</span>
              <span className="ip-leash-line">{s.line}</span>
            </button>
          ))}
        </span>
        <div className="ip-menu-sep" />
        <label className="ip-leash-check">
          <input type="checkbox" checked={!!controls?.askFirst} onChange={(e) => void save({ askFirst: e.target.checked }).then((n) => n && say(n.askFirst ? "Agent changes now wait for Keep or Discard" : "Agent changes are kept as they land"))} data-testid="ask-first" />
          Ask before keeping changes
        </label>
        <button type="button" className="ip-live-pop-item" data-testid="lock-toggle" data-menu-close="" disabled={!selectedKey} onClick={() => void toggleLock()}>
          <Icon name="lock" />
          <span>{selectionLocked ? "Unlock the selection" : "Lock the selection"}</span>
          <kbd className="ip-kbd">L</kbd>
        </button>
        {locks.length > 0 && (
          <div className="ip-leash-locks" data-testid="locks">
            <span>{locks.length} locked</span>
            <button type="button" className="ip-toggle" data-menu-close="" onClick={() => void save({ locks: [] }).then((n) => n && say("Every element is unlocked"))}>
              Unlock all
            </button>
          </div>
        )}
        <button type="button" className="ip-live-pop-item" data-testid="rules-open" data-menu-close="" onClick={() => void openRules()} disabled={!api.getRules}>
          <Icon name="file" />
          <span>House rules</span>
          <span className="ip-kbd">{rulesCount || ""}</span>
        </button>
      </div>
    </Menu>
  ) : null;

  const dialog: ReactNode = rulesOpen ? (
    <Dialog
      open
      onOpenChange={(o) => !o && setRulesOpen(false)}
      title="House rules"
      description={
        <>
          Plain rules the agent reads before every edit, kept in <code>.inspa/rules.md</code> and committed with the repo, so engineers see them too. A
          line like <code>- Allow `2px` for optical nudges</code> also stops the design check flagging that value.
        </>
      }
      className="ip-rules-dialog"
      data-testid="rules-dialog"
      onSubmit={(e) => {
        e.preventDefault();
        void saveRules();
      }}
    >
      <textarea className="ip-input ip-rules-text" aria-label="House rules" rows={8} value={rulesText} onChange={(e) => setRulesText(e.target.value)} placeholder={"- Use tokens from tokens.css, never raw values\n- Reuse components from src/components before writing markup"} />
      {rulesError && (
        <p className="ip-rules-error" role="alert">
          {rulesError}
        </p>
      )}
      <div className="ip-rules-actions">
        <button type="button" className="ip-cancel" onClick={() => setRulesOpen(false)}>
          Cancel
        </button>
        <button type="submit" className="ip-submit">
          Save rules
        </button>
      </div>
    </Dialog>
  ) : null;

  const strip: ReactNode = holding ? (
    <div className="ip-text-note ip-move-note ip-keep-strip" role="status" data-testid="keep-strip">
      <span className="ip-text-note-msg">
        <strong>Keep this change?</strong> You asked to review each change before keeping it.
      </span>
      <button
        type="button"
        onClick={() => {
          setDecided(landedKey);
          onDiscard();
        }}
      >
        Discard
      </button>
      <button type="button" className="ip-submit" onClick={() => setDecided(landedKey)}>
        Keep
      </button>
    </div>
  ) : null;

  return { controls, locks, selectionLocked, toggleLock, menu, dialog, strip, onFrameReady, shortcuts };
}
