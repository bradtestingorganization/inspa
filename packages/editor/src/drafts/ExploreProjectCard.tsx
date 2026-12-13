/**
 * The explore project card (#448; master doc › PF-Explore, P0-12): on a canvas with no screens, a line saying what an
 * explore project starts from (the repo's design system, or the inspa starter kit when there is none) and Start
 * exploring, which draws the explore draft seeded with its components and tokens (#1794). Nothing in the project changes until Make it real.
 */
import { useEffect, useState } from "react";
import { useFrameCommands } from "../frames/facts.js";
import { useCommands, useDocApi, useSession, useViewApi } from "../stores.js";
import type { ExploreStart } from "./blank.js";
import { startExploreFromLibrary } from "./startExplore.js";
import "./blank-draft.css";

export function ExploreProjectCard() {
  const blank = useFrameCommands().blank;
  const view = useViewApi();
  const docApi = useDocApi();
  const loadComponents = useCommands().panels?.loadComponents;
  const project = useSession((s) => s.project);
  const [ds, setDs] = useState<ExploreStart | null>(null);
  useEffect(() => {
    let live = true;
    void blank?.exploreProject?.().then((d) => live && setDs(d));
    return () => {
      live = false;
    };
  }, [blank]);
  if (!ds || !blank?.create) return null;
  const from =
    ds.source === "starter"
      ? "The inspa starter kit: a Button, a Card, and its colours and spacing"
      : `${ds.components} ${ds.components === 1 ? "component" : "components"} and ${ds.tokens} ${ds.tokens === 1 ? "token" : "tokens"} from your design system`;
  return (
    <div className="ed-empty-explore" data-testid="editor-explore-project">
      <span className="ed-empty-t">Explore project</span>
      <span>{from}. Nothing in your project changes until you choose Make it real.</span>
      <button
        type="button"
        className="ip-kit-btn ip-kit-btn--sm"
        data-testid="editor-explore-start"
        onClick={() =>
          ds.list
            ? void startExploreFromLibrary({ project: (project ?? "").split(/[\\/]/).pop() ?? "", ...ds.list }, loadComponents, docApi, view)
            : void blank.create!({ x: 0, y: 0 }).then((id) => id && view.getState().select(id))
        }
      >
        Start exploring
      </button>
    </div>
  );
}
