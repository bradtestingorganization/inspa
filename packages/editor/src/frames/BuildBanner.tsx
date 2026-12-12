/**
 * Why an edit isn't in the frames yet (FR-8; `FramesData.updates`, engine's `frameUpdates.message`): a project-level
 * fact, so one quiet line over the canvas, top centre, not a line in every frame.
 *
 * A broken build is not drawn here any more (#1728): it is the SF-6 banner (surfaces/Surfaces.tsx, "Build broken ·
 * TypeError in useInvoices.ts:18" with Show and Fix it), first in banner priority, while every frame dims to 40%
 * (FrameStatus). With the build broken this line steps aside, so only one banner shows.
 */
import { useBuildFact, useFrameUpdates } from "./facts.js";
import "@inspa/kit/surfaces.css";
import "./frame-status.css";

export function BuildBanner() {
  const build = useBuildFact();
  const updates = useFrameUpdates();
  if (!build.ok || !updates) return null;
  return (
    <div className="v-banner v-banner--quiet ed-build-banner" role="status" data-testid="editor-frame-updates">
      {updates}
    </div>
  );
}
