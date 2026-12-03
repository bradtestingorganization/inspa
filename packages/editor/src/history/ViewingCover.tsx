/**
 * Viewing a History step (E12 SF-10: "Click: the canvas shows the app as it was then, read-only, with a Viewing 13:30 ·
 * Back to now banner"). Every frame gets a read-only cover while viewing. A frame whose screen no later step changed is
 * already as it was, so it stays live under the cover; any other shows its picture from then (`frameAtStep`), or says
 * plainly that there is none (a step that recorded no screen may have changed any of them). Rebuilt from the steps' pictures, not from an engine checkout of the files.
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
  return (
    <div className="ed-hist-viewing" data-view={how.kind} data-testid="history-viewing-cover" aria-label={`${frame.name} at ${at}, read-only`}>
      {how.kind === "shot" &&
        (pic ? (
          <img src={pic} alt={`${frame.name} at ${at}`} data-testid="history-viewing-shot" />
        ) : (
          <span className="ed-hist-viewing-why">{pic === undefined ? "Finding the picture…" : `No picture of this screen at ${at}`}</span>
        ))}
      {how.kind === "none" && <span className="ed-hist-viewing-why">History doesn't keep pictures of this frame</span>}
      {how.kind === "missing" && <span className="ed-hist-viewing-why">No picture of this screen at {at}</span>}
    </div>
  );
}
