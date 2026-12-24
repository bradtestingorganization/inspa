/**
 * The state chip and its menu (FR-3; master doc › E04 Frames, anatomy callout 2 and the "Every part, specified" row):
 * "Overdue · 2 of 3", the state showing and its place among the states (V3-02 › Header chips, AU-4), then a chevron;
 * "Data" is a row of its menu, not the chip's label. Its menu lists the states
 * "How the page can look", then "Pinned", each row with a thumbnail, and after them "Add one from sample data", "Pin the
 * app's current state ⌘⇧S" and "Spread states ⇧S". Picking switches this frame only (`FrameCommands.switchState`);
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
import { useDoc, useView } from "../stores.js";
import { COMING_SOON } from "./commands.js";
import { useFrameCommands, useFrameFacts, type FrameStateFact } from "./facts.js";
import { registerFrameChip, useChipTone, type FrameChip } from "./FrameHeader.js";
import { headerMode } from "./header.js";
import { tip } from "../surfaces/tips.js";
import { ChipMenu, Chevron, useChipMenu } from "./SizeChip.js";
import { isSpreadOf } from "./spread.js";
import { chipLine, chipText, currentState, menuStates, stateHint, stateLabelOf } from "./states.js";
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
        data-tone={tone}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={toggle}
      >
        {/* FR-3 (#1450): no position until the app's states are known, so "1 of 3" never turns into "1 of 5". */}
        {badge ? (
          <span className="c">{facts.statesPending ? "…" : `${text.index}/${text.count}`}</span>
        ) : (
          <>
            {text.label}{" "}
            {!facts.statesPending && (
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
                          {!simple && <span className="r">{stateHint(s)}</span>}
                        </div>
                      );
                    })}
                  </div>
                ),
            )}
            <div className="v-sep" role="separator" />
            {!simple && (
              <ActionRow
                id="add-fixture"
                label="Add one from sample data"
                run={commands.addFixtureState && (() => (close(true), commands.addFixtureState!(frame.id)))}
              />
            )}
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
