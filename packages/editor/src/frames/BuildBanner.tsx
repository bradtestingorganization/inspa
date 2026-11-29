/**
 * The one banner for a broken build (FR-8; master doc › E04 Frames, "Build broken": project level, every frame dims to
 * 40% and one banner explains it; frames don't repeat it). SF-6, the banner surface, is slice 7: until then this is a
 * minimal stand-in on the kit's `.v-banner--err` (@inspa/kit/surfaces.css), mounted once over the canvas, top centre.
 */
import { useView } from "../stores.js";
import { useBuildFact } from "./facts.js";
import { buildBannerText, sourceLabel } from "./status.js";
import "@inspa/kit/surfaces.css";
import "./frame-status.css";

export function BuildBanner() {
  const build = useBuildFact();
  const depth = useView((s) => s.depth);
  if (build.ok) return null;
  return (
    <div className="v-banner v-banner--err ed-build-banner" role="alert" data-testid="editor-build-banner">
      {buildBannerText(depth)}
      {depth !== "simple" && build.source && <span className="ed-build-where">{sourceLabel(build.source)}</span>}
    </div>
  );
}
