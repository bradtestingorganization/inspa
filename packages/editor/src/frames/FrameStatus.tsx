/**
 * Frame status in the frame (FR-8; master doc › Canvas screens › E04 Frames › "FR-8 Frame status"): a frame that can't
 * show its screen says so inside itself, in inspa's own voice, with the next step. The words are status.ts's; this file
 * draws them on the kit's `.v-fstat` card (@inspa/kit/frame.css) over the frame's body, puts the status chip in the
 * header (`.v-chip--err` "Crashed", "Sign in", "Snapshot · 2 h"), and says a change in a polite live region (SY-2).
 *
 * Loading is FrameBody's own (nothing for 300 ms, then the skeleton). A snapshot fades the frame to 60% over its last
 * picture (`.v-frame--snap`); a broken build dims every frame to 40% (`.v-frame--dim`) under BuildBanner's one banner.
 * A card action whose `FrameCommands` slot the host leaves out shows `aria-disabled` with the "Coming in the new
 * editor" tooltip.
 */
import { useEffect, useRef, useState } from "react";
import type { Frame } from "../doc.js";
import type { Depth } from "../session.js";
import { useCommands, useView, useViewApi } from "../stores.js";
import { openFeedbackSheet } from "../feedback/FeedbackSheet.js";
import { frameCrashDoing } from "../feedback/feedback.js";
import { COMING_SOON } from "./commands.js";
import { useBuildFact, useFrameCommands, useFrameFacts, type FrameStatusFact } from "./facts.js";
import { registerFrameChip } from "./FrameHeader.js";
import { askToFixText, statusAnnouncement, statusCard, statusChip } from "./status.js";
import { attachToComposer, useComposerListening } from "../composer/attach.js";
import "@inspa/kit/frame.css";
import "./frame-status.css";

const LIVE: FrameStatusFact = { kind: "live" };

/**
 * The frame body's status class: dimmed under a broken build (wins), faded on a snapshot, faded to 60% on an option
 * that lost a pick (E04 FR-9, E11 RN-8: "a Rejected chip at 60%"), else none.
 */
export function useFrameStatusClass(id: string): string {
  const facts = useFrameFacts(id);
  const build = useBuildFact();
  if (!build.ok) return "v-frame--dim";
  if (facts?.status.kind === "snapshot") return "v-frame--snap";
  return facts?.pick?.rejected ? "ed-frame--rejected" : "";
}

/** Whether the frame shows its last picture instead of the live app (the app stopped or the relay is lost). */
export function useShowsSnapshot(id: string): boolean {
  return useFrameFacts(id)?.status.kind === "snapshot";
}

/** The card over a frame's body, and its live-region line. Nothing while the frame is live or loading. */
export function FrameStatus({ frame: f }: { frame: Frame }) {
  const facts = useFrameFacts(f.id);
  const status = facts?.status ?? LIVE;
  const depth = useView((s) => s.depth);
  const commands = useFrameCommands();
  // Optional: a FrameStatus rendered without the editor's providers (tests) has no commands.
  const editorCommands = useCommands() as ReturnType<typeof useCommands> | undefined;
  const view = useViewApi();
  const said = useAnnouncement(f.name, status, depth);
  const card = statusCard(status, depth, facts?.fix);
  // Ask to fix puts the error into the composer: with none mounted (a viewer) it is left out, not a dead button (#1728).
  const canAsk = useComposerListening();
  const actions = card ? card.actions.filter((a) => a.slot !== "askToFix" || canAsk) : [];
  return (
    <>
      <span className="ed-fstat-live" role="status" aria-live="polite" data-testid="editor-frame-status-live">
        {said}
      </span>
      {card && (
        <div
          className={card.kind === "crashed" ? "v-fstat v-fstat--err" : "v-fstat"}
          role={card.kind === "crashed" ? "alert" : "group"}
          aria-label={card.title}
          data-status={card.kind}
          data-fix={facts?.fix}
          data-testid="editor-frame-status-card"
        >
          <b>{card.title}</b>
          {card.body && <span>{card.body}</span>}
          {card.detail && (
            <span className="m" data-testid="editor-frame-status-detail">
              {card.detail.map((line, i) => (
                <span key={i} className="ed-fstat-line">
                  {line}
                </span>
              ))}
            </span>
          )}
          {actions.length > 0 && (
            <div className="a">
              {actions.map((a) => {
                // Ask to fix (V3-02 design 6): the error goes into the composer, for the designer to send or edit.
                const ask = status.kind === "crashed" ? () => attachToComposer(askToFixText(f.name, status.message, depth)) : undefined;
                const run = a.slot === "askToFix" ? ask : commands[a.slot];
                return (
                  <button
                    key={a.slot}
                    type="button"
                    className={a.primary ? "p" : undefined}
                    aria-disabled={run ? undefined : "true"}
                    title={run ? undefined : COMING_SOON}
                    data-slot={a.slot}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => run?.(f.id)}
                  >
                    {a.label}
                  </button>
                );
              })}
              {/* FB-2 (#1535): a crashed screen can also go to the inspa team, the error in the person's words box. */}
              {status.kind === "crashed" && editorCommands?.loadFeedback && (
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => openFeedbackSheet(view, { doing: frameCrashDoing(f.name, status.message) })}
                  data-testid="editor-frame-status-report"
                >
                  Send report
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** The live-region line for the latest change of kind, kept until the next one. */
function useAnnouncement(name: string, status: FrameStatusFact, depth: Depth): string {
  const prev = useRef<FrameStatusFact["kind"] | null>(null);
  const [said, setSaid] = useState("");
  useEffect(() => {
    const line = statusAnnouncement(name, status, prev.current, depth);
    prev.current = status.kind;
    if (line) setSaid(line);
  }, [name, status, depth]);
  return said;
}

/** The status chip in the frame's header: "Crashed" in danger, "Sign in", "Snapshot · 2 h". */
function StatusChipView({ frame: f }: { frame: Frame }) {
  const facts = useFrameFacts(f.id);
  const status = facts?.status ?? LIVE;
  const depth = useView((s) => s.depth);
  const chip = statusChip(status, depth, undefined, facts?.fix);
  if (!chip) return null;
  return (
    <span className={chip.tone === "err" ? "v-chip v-chip--err" : "v-chip"} data-testid="editor-frame-status">
      {chip.label}
    </span>
  );
}

// V3-02 › Frame status: the word sits on the header lane right after the route, before the state, size and theme chips,
// and it shows at every width that shows chips (a status always comes with a word).
registerFrameChip({ id: "status", order: 5, kind: "state", Chip: StatusChipView });
