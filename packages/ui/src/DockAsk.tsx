/**
 * The dock's Ask tray (Ink v8, the prototype's #omni over the dock): click into the editor dock's
 * composer and, above the bar, the omnibar's Ask options show for what you are typing. The chips
 * say what it acts on (click a wider one to ask about the whole screen); then Ask the agent,
 * Ask for 3 options, Create a ticket, and the session's recent prompts, which fill the field.
 *
 * It is the omnibar's model and markup (`palette/omnibar.ts`, `palette/verbs.ts`, the `ip-omni`
 * classes), driven by the composer's own field instead of a field of its own, so typing stays in
 * the composer and nothing moves focus. It shows while the dock is open (`data-open`, set by
 * `useDockOpen` while the field has focus): it watches that attribute itself, so opening and
 * closing render only this tray, never App.
 */
import { Fragment, useEffect, useRef, useState } from "react";
import { formatKeys } from "./commands.js";
import { Icon } from "./Icon.js";
import type { IconName } from "./icons.js";
import { levelOf, omnibarList, type OmnibarChip, type OmnibarLevel, type OmnibarRow, SECTION_LABELS } from "./palette/omnibar.js";
import { OPTIONS_COUNT, verb } from "./palette/verbs.js";

type OmnibarPromptRow = Extract<OmnibarRow, { type: "prompt" }>;

const CHIP_ICON: Record<OmnibarLevel, IconName> = { session: "flows", screen: "screen", element: "component" };
const ASK = verb("ask");
const OPTIONS = verb("options");
const TICKET = verb("ticket");
const LEVEL_WORD: Record<OmnibarLevel, string> = { session: "the whole session", screen: "this screen", element: "this element" };

export interface DockAskProps {
  /** What it acts on, widest first (the omnibar's chips). */
  chips: readonly OmnibarChip[];
  /** The composer's text. */
  text: string;
  /** The session's prompts, newest first. */
  recent?: readonly string[];
  mac?: boolean;
  /** Why asking (`options` = 1 or `OPTIONS_COUNT`) at this level can't run now, or null when it can. */
  blocked: (level: OmnibarLevel, options: number) => string | null;
  /** Ask the agent with the composer's text at this level; `options` > 1 asks for options. */
  onAsk: (level: OmnibarLevel, options: number) => void;
  /** Create a ticket from the text at this level; omitted = the row says it isn't available. */
  onTicket?: (level: OmnibarLevel) => void;
  /** Put a recent prompt in the composer. */
  onFill: (text: string) => void;
}

export function DockAsk({ chips, text, recent, mac, blocked, onAsk, onTicket, onFill }: DockAskProps) {
  const root = useRef<HTMLDivElement>(null);
  // Which opening this is (0 = closed): each one starts again from what is selected.
  const [opening, setOpening] = useState(0);
  const open = opening > 0;
  // How many chips are kept: a click on a wider chip asks about it instead (the omnibar's Backspace). It holds for
  // this opening and these chips only: a new selection, or opening again, starts from what is selected.
  const at = `${opening}|${chips.map((c) => `${c.level}:${c.label}`).join("/")}`;
  const [widened, setWidened] = useState<{ at: string; kept: number } | null>(null);
  const kept = widened?.at === at ? widened.kept : chips.length;
  const setKept = (n: number) => setWidened({ at, kept: n });
  useEffect(() => {
    const dock = root.current?.closest<HTMLElement>(".ip-dock");
    if (!dock) return;
    let openings = 0;
    const sync = () => setOpening((o) => (!dock.hasAttribute("data-open") ? 0 : o || ++openings));
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(dock, { attributes: true, attributeFilter: ["data-open"] });
    return () => mo.disconnect();
  }, []);

  const shown = chips.slice(0, Math.max(1, Math.min(kept, chips.length)));
  const level = levelOf(shown);
  const typed = text.trim();
  // With nothing typed, the omnibar's Recent rows: the session's prompts, newest first, deduplicated.
  const prompts = typed ? [] : omnibarList({ commands: [], query: "", ...(recent ? { recent } : {}) }).rows.filter((r): r is OmnibarPromptRow => r.type === "prompt");
  const reason = (options: number) => (typed ? blocked(level, options) : "Type what to change first");
  const askReason = reason(1);
  const optionsReason = reason(OPTIONS_COUNT);
  const ticketReason = onTicket ? null : "Not available here yet";
  // Asking or making a ticket leaves the field, so the dock folds back.
  const leave = () => (document.activeElement as HTMLElement | null)?.blur?.();
  const keep = (e: { preventDefault: () => void }) => e.preventDefault();

  return (
    <div ref={root} className="ip-omni ip-dock-ask" data-testid="dock-ask" data-level={level} hidden={!open}>
      {open && (
        <>
          <div className="ip-omni-chips" role="group" aria-label="Acts on" data-testid="dock-ask-chips">
            {chips.map((c, i) => {
              const on = i < shown.length;
              return (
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
                    data-off={on ? undefined : ""}
                    aria-pressed={i === shown.length - 1}
                    title={i === shown.length - 1 ? `It acts on ${LEVEL_WORD[c.level]}` : `Ask about ${LEVEL_WORD[c.level]} instead`}
                    onPointerDown={keep}
                    onClick={() => setKept(i + 1)}
                  >
                    <Icon name={CHIP_ICON[c.level]} className="ip-omni-icon" />
                    <span className="ip-omni-chip-label">{c.label}</span>
                    {c.detail && <span className="ip-omni-detail">{c.detail}</span>}
                  </button>
                </Fragment>
              );
            })}
            <span className="ip-dock-ask-hint">Acts on {LEVEL_WORD[level]}</span>
          </div>
          <ul className="ip-palette-list" aria-label="Ask options">
            <li>
              <button
                type="button"
                className="ip-palette-item"
                data-row="ask"
                data-testid="dock-ask-agent"
                aria-disabled={!!askReason || undefined}
                onPointerDown={keep}
                onClick={() => {
                  if (askReason) return;
                  onAsk(level, 1);
                  leave();
                }}
              >
                <Icon name={ASK.icon} className="ip-omni-icon" />
                <span className="ip-palette-title">
                  {typed ? ASK.title : `${ASK.title} about ${LEVEL_WORD[level]}…`}
                  {typed ? <span className="ip-omni-quote">{`: "${typed}"`}</span> : null}
                  {typed && askReason && <span className="ip-palette-reason"> · {askReason}</span>}
                </span>
                <kbd className="ip-kbd">{formatKeys("mod+enter", mac)}</kbd>
              </button>
            </li>
            <li>
              <button
                type="button"
                className="ip-palette-item"
                data-row="options"
                data-testid="dock-ask-options"
                aria-disabled={!!optionsReason || undefined}
                onPointerDown={keep}
                onClick={() => {
                  if (optionsReason) return;
                  onAsk(level, OPTIONS_COUNT);
                  leave();
                }}
              >
                <Icon name={OPTIONS.icon} className="ip-omni-icon" />
                <span className="ip-palette-title">
                  {OPTIONS.title}
                  {typed && optionsReason && <span className="ip-palette-reason"> · {optionsReason}</span>}
                </span>
                <kbd className="ip-kbd">{formatKeys("shift+enter", mac)}</kbd>
              </button>
            </li>
            <li>
              <button
                type="button"
                className="ip-palette-item"
                data-row="ticket"
                data-testid="dock-ask-ticket"
                aria-disabled={!!ticketReason || undefined}
                onPointerDown={keep}
                onClick={() => {
                  if (!onTicket) return;
                  onTicket(level);
                  leave();
                }}
              >
                <Icon name={TICKET.icon} className="ip-omni-icon" />
                <span className="ip-palette-title">
                  {typed ? `Create a ticket: "${typed}"` : TICKET.title}
                  {ticketReason && <span className="ip-palette-reason"> · {ticketReason}</span>}
                </span>
              </button>
            </li>
            {prompts.length > 0 && (
              <li className="ip-omni-head" role="presentation">
                {SECTION_LABELS.recent}
              </li>
            )}
            {prompts.map((r) => (
              <li key={r.id}>
                <button type="button" className="ip-palette-item" data-row="prompt" onPointerDown={keep} onClick={() => onFill(r.text)}>
                  <Icon name="recent" className="ip-omni-icon" />
                  <span className="ip-palette-title">{r.text}</span>
                  <span className="ip-palette-group">Prompt</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="ip-omni-foot">
            <span className="ip-omni-keys" aria-hidden="true">
              <span>
                <kbd className="ip-kbd">{formatKeys("enter", mac)}</kbd> Apply
              </span>
              <span>
                <kbd className="ip-kbd">{formatKeys("shift+enter", mac)}</kbd> {OPTIONS_COUNT} options
              </span>
              <span>
                <kbd className="ip-kbd">@</kbd> Mention
              </span>
              <span>
                <kbd className="ip-kbd">↑</kbd> Recent
              </span>
              <span>
                <kbd className="ip-kbd">{formatKeys("mod+k", mac)}</kbd> Commands
              </span>
              <span>
                <kbd className="ip-kbd">Esc</kbd> Close
              </span>
            </span>
          </div>
        </>
      )}
    </div>
  );
}
