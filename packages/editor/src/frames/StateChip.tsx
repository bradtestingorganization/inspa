/**
 * The state chip and its menu (FR-3; master doc › E04 Frames, anatomy callout 2 and the "Every part, specified" row):
 * "Overdue · 2 of 3", the state showing and its place among the states (V3-02 › Header chips, AU-4), then a chevron;
 * Its menu lists the looks the page really has under "How the page can look", then "Pinned" (each with a delete button),
 * then "Not designed yet": the states the page can be in but shows nothing for, with what it shows instead, where a pick
 * has the AI design one. Each row has a thumbnail. After them come "Pin the app's current state ⌘⇧S" and "Spread states ⇧S". Picking switches this frame only (`FrameCommands.switchState`);
 * ⌥-pick asks for that state as its own frame (`FrameCommands.openState`). ← → cycle the states while the frame is
 * selected and nothing else has the keyboard (`useStateKeys`). Simple (SY-3) calls it "Looks like": Normal, Empty,
 * Loading, Problem.
 *
 * Thumbnails come from the engine (#440). Until a state has one its row shows the kit's `.v-tn--loading` fill, never a
 * made-up picture. A command the host doesn't offer yet shows `aria-disabled` with the "Coming in the new editor"
 * tooltip. Drafts (FR-9) have no app data, so they have no state chip.
 *
 * It joins every header through `registerFrameChip` at order 10, kind "state", so it is the chip that stays when the
 * header is narrow. Narrower still (under 200 px of frame on screen, a phone-width frame at 24%) it is its badge, "2/5",
 * so it never crosses the frame's right edge (#1412; header.ts `STATE_BADGE_MIN_PX`): same name, menu and keys, and the
 * words in its tooltip.
 */
import type { Frame } from "../doc.js";
import { keyText } from "../keyText.js";
import { agentName } from "../history/turns.js";
import { useDoc, useView } from "../stores.js";
import { COMING_SOON } from "./commands.js";
import { useFrameCommands, useFrameFacts, type FrameStateFact } from "./facts.js";
import { registerFrameChip, useChipTone, type FrameChip } from "./FrameHeader.js";
import { headerMode } from "./header.js";
import { tip } from "../surfaces/tips.js";
import { useSampleFacts } from "./SampleChip.js";
import { ChipMenu, Chevron, useChipMenu } from "./SizeChip.js";
import { isSpreadOf } from "./spread.js";
import { chipLine, chipText, currentState, menuStates, MISSING_WORDS, orderedStates, stateHint, stateLabelOf } from "./states.js";
import { useStateKeys } from "./useStateKeys.js";
import "./frame-states.css";

export { fixtureStates } from "./states.js";

function Thumb({ state }: { state: FrameStateFact }) {
  if (state.thumbnail) return <img className="v-tn" src={state.thumbnail} alt="" />;
  const err = state.id === "request-error" || state.id.includes("error");
  return <span className={`v-tn v-tn--loading${err ? " v-tn--err" : ""}`} aria-hidden="true" />;
}

/** A command row after the states: disabled with the tooltip when the host has no command for it. */
function ActionRow({ id, label, keys, run }: { id: string; label: string; keys?: string; run: (() => void) | undefined }) {
  return (
    <div
      role="menuitem"
      tabIndex={-1}
      className={`v-li${run ? "" : " v-li--dim"}`}
      aria-disabled={run ? undefined : true}
      title={run ? undefined : COMING_SOON}
      data-item={id}
      onClick={() => run?.()}
      onKeyDown={(e) => {
        if (run && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          run();
        }
      }}
    >
      <span>{label}</span>
      {keys && (
        <span className="k2">
          <kbd>{keyText(keys)}</kbd>
        </span>
      )}
    </div>
  );
}

export function StateChip({ frame }: { frame: Frame }) {
  const tone = useChipTone();
  const facts = useFrameFacts(frame.id);
  const commands = useFrameCommands();
  const simple = useView((s) => s.depth === "draft");
  const sample = useSampleFacts(frame.id);
  const { chip, at, toggle, close } = useChipMenu();
  // Any spread row (states, sizes or themes) makes ⇧S Collapse, as the bracket's "Collapse ⇧S" says.
  const spreadOut = useDoc((d) => d.frames.some((f) => isSpreadOf(f, frame.id)));
  const toggleSpread =
    (spreadOut ? commands.collapseStates : commands.spreadStates) && (() => (spreadOut ? commands.collapseStates : commands.spreadStates)!(frame.id));
  useStateKeys(frame.id, facts, simple, commands.switchState, toggleSpread);
  // The header's own rule (FrameHeader.tsx reads the same mode), as a boolean so a camera move re-renders nothing.
  const badge = useView((s) => headerMode(frame.w * s.camera.zoom, s.camera.zoom, s.depth === "draft").chips === "badge");
  if (frame.draft || !facts) return null;
  const text = chipText(facts, simple);
  if (!text) return null;
  // FR-3 (#1450): while the app's states are still unknown, the words carry no "i of n".
  const line = facts.statesPending ? text.label : chipLine(text);
  const cur = currentState(facts);
  const list = menuStates(facts.states, simple);
  const groups: Array<{ id: string; head: string; rows: FrameStateFact[] }> = [
    {
      id: "fixtures",
      head: simple ? "Looks like" : "How the page can look",
      rows: list.filter((s) => s.kind === "fixture"),
    },
    {
      id: "pinned",
      head: simple ? "Saved views" : "Pinned",
      rows: list.filter((s) => s.kind === "pinned"),
    },
  ];
  const pick = (s: FrameStateFact, alt: boolean) => {
    close(true);
    if (alt) return commands.openState?.(frame.id, s.id);
    if (s.id !== cur) commands.switchState?.(frame.id, s.id);
  };
  const pin = commands.pinState;
  // A role that can't change the design still sees which are missing.
  const missing = facts.statesPending ? [] : orderedStates(facts.states).filter((s) => s.missing);
  const design = sample.agent ? commands.designState : undefined;
  return (
    <>
      <button
        ref={chip}
        type="button"
        className={`v-chip ed-chipbtn ed-statechip${badge ? " ed-statechip--badge" : ""}`}
        aria-label={`${simple ? "Looks like" : "State"}: ${line}`}
        {...(badge ? tip(line) : {})}
        aria-haspopup="menu"
        aria-expanded={at ? true : undefined}
        data-open={at ? "" : undefined}
        data-state={cur}
        data-testid="editor-frame-state"
        data-pending={facts.statesPending ? "" : undefined}
        data-tone={tone}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={toggle}
      >
        {/* FR-3 (#1450): no position until the app's states are known, so "1 of 3" never turns into "1 of 5". */}
        {badge ? (
          <span className="c">{facts.statesPending ? "…" : text.count > 1 ? `${text.index}/${text.count}` : text.label}</span>
        ) : (
          <>
            {text.label}{" "}
            {!facts.statesPending && text.count > 1 && (
              <span className="c">
                · {text.index} of {text.count}
              </span>
            )}
            <Chevron />
          </>
        )}
      </button>
      {at && (
        <ChipMenu label={`${frame.name} ${simple ? "looks" : "states"}`} at={at} opener={chip.current} onClose={close} testId="editor-frame-state-menu">
          <div className="ed-statemenu" role="none">
            {groups.map(
              (g) =>
                g.rows.length > 0 && (
                  <div key={g.id} role="group" aria-label={g.head} data-group={g.id} className="ed-chipmenu-group">
                    <span className="v-gh">{g.head}</span>
                    {g.rows.map((s) => {
                      const on = s.id === cur;
                      return (
                        <div
                          key={`${s.kind}:${s.id}`}
                          role="menuitemradio"
                          aria-checked={on}
                          tabIndex={-1}
                          className={`v-li${on ? " v-li--on" : ""}`}
                          data-item={s.id}
                          title={commands.switchState ? undefined : COMING_SOON}
                          aria-disabled={commands.switchState ? undefined : true}
                          onClick={(e) => commands.switchState && pick(s, e.altKey)}
                          onKeyDown={(e) => {
                            if (commands.switchState && (e.key === "Enter" || e.key === " ")) {
                              e.preventDefault();
                              pick(s, e.altKey);
                            }
                          }}
                        >
                          <Thumb state={s} />
                          <span>{stateLabelOf(s, simple)}</span>
                          {!simple && s.kind === "fixture" && <span className="r">{stateHint(s)}</span>}
                          {s.kind === "pinned" && commands.deletePinned && (
                            <button
                              type="button"
                              className="v-ib ed-state-delete"
                              aria-label={`Delete ${s.label}`}
                              data-testid="state-delete"
                              {...tip("Delete")}
                              onKeyDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                close(true);
                                commands.deletePinned!(frame.id, s.id);
                              }}
                            >
                              <svg viewBox="0 0 16 16" aria-hidden="true">
                                <path
                                  d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5M7 7v3.5M9 7v3.5"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="1.3"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                />
                              </svg>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ),
            )}
            {missing.length > 0 && (
              <div role="group" aria-label="Not designed yet" data-group="missing" className="ed-chipmenu-group">
                <span className="v-gh">Not designed yet</span>
                {missing.map((s) => {
                  const run = design && (() => (close(true), design(frame.id, s.id)));
                  return (
                    <div
                      key={s.id}
                      role="menuitem"
                      tabIndex={-1}
                      className={`v-li${run ? "" : " v-li--dim"}`}
                      aria-disabled={run ? undefined : true}
                      data-item={s.id}
                      {...tip(run ? `Have ${agentName(sample.agent)} design it` : "Connect an AI to design it")}
                      onClick={run}
                      onKeyDown={(e) => {
                        if (run && (e.key === "Enter" || e.key === " ")) {
                          e.preventDefault();
                          run();
                        }
                      }}
                    >
                      <Thumb state={s} />
                      <span>{stateLabelOf(s, simple)}</span>
                      <span className="r">{MISSING_WORDS[s.missing!]}</span>
                      {run && <span className="ed-state-design">Design it</span>}
                    </div>
                  );
                })}
              </div>
            )}
            {facts.loads === false && <p className="ed-gap-note ed-state-note">This page loads nothing, so it has no loading, empty or error state.</p>}
            {sample.missing && commands.fillSampleData && (
              <ActionRow id="fill" label="Fill with sample data to see more" run={() => (close(true), commands.fillSampleData!(frame.id))} />
            )}
            <div className="v-sep" role="separator" />
            <ActionRow
              id="pin"
              label={simple ? "Save this view" : "Pin the app's current state"}
              keys="⌘⇧S"
              run={pin && (() => (close(true), pin(frame.id)))}
            />
            <ActionRow
              id="spread"
              label={spreadOut ? (simple ? "Fold the looks back" : "Collapse states") : simple ? "Show all looks" : "Spread states"}
              keys="⇧S"
              run={toggleSpread && (() => (close(true), toggleSpread()))}
            />
          </div>
        </ChipMenu>
      )}
    </>
  );
}

export const STATE_CHIP: FrameChip = {
  id: "state",
  order: 10,
  kind: "state",
  Chip: StateChip,
};

registerFrameChip(STATE_CHIP);
