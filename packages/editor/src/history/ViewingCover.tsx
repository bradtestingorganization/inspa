/**
 * Viewing a History step (E12 SF-10: "Click: the canvas shows the app as it was then, read-only, with a Viewing 13:30 ·
 * Back to now banner"). Every frame gets a read-only cover while viewing. A frame whose screen no later step changed is
 * already as it was, so it stays live under the cover; any other shows its picture from then (`frameAtStep`). With no
 * picture (a step that recorded no screen may have changed any of them), the cover stays see-through, so the frame shows as
 * it is, with a note that there is no picture from then (#1300): never a blank card. Rebuilt from the steps' pictures, not from an engine checkout of the files.
 */
import { useEffect, useState } from "react";
import type { Frame } from "../doc.js";
import { useCommands, useSession, useView } from "../stores.js";
import { frameAtStep } from "./turns.js";
import "./history.css";

export function ViewingCover({ frame }: { frame: Frame }) {
  const viewing = useView((s) => s.historyViewing);
  if (!viewing) return null;
  return <Cover frame={frame} n={viewing.n} at={viewing.at} />;
}

function Cover({ frame, n, at }: { frame: Frame; n: number; at: string }) {
  const steps = useSession((s) => s.steps);
  const { loadStepShots } = useCommands();
  const how = frameAtStep(steps, n, frame);
  const [pic, setPic] = useState<string | null | undefined>(undefined);
  const shotN = how.kind === "shot" ? how.n : null;
  const side = how.kind === "shot" ? how.side : null;
  useEffect(() => {
    if (shotN === null || !side) return;
    let live = true;
    setPic(undefined);
    if (!loadStepShots) return setPic(null);
    loadStepShots(shotN).then(
      (r) => live && setPic(r[side] ?? null),
      () => live && setPic(null),
    );
    return () => {
      live = false;
    };
  }, [shotN, side, loadStepShots]);
  // #1300: with no picture of the frame then, the cover never paints a blank card over it. The frame shows through,
  // stepped back like an untouched one, with a small note that there is no picture from then.
  const noPic = how.kind === "missing" || how.kind === "none" || (how.kind === "shot" && pic === null);
  const view = noPic ? "missing" : how.kind;
  return (
    <div className="ed-hist-viewing" data-view={view} data-testid="history-viewing-cover" aria-label={`${frame.name} at ${at}, read-only`}>
      {how.kind === "shot" && pic && <img src={pic} alt={`${frame.name} at ${at}`} data-testid="history-viewing-shot" />}
      {how.kind === "shot" && pic === undefined && <span className="ed-hist-viewing-why">Finding the picture…</span>}
      {noPic && (
        <span className="ed-hist-viewing-note" data-testid="history-viewing-note">
          {how.kind === "none" ? "History doesn't keep pictures of this frame" : `No picture from ${at}: this is the page now`}
        </span>
      )}
    </div>
  );
}
