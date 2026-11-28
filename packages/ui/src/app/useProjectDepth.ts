import { useEffect } from "react";
import type { InspaApi } from "../api.js";
import { type DepthStore, depthStore, projectDepth } from "../modes/index.js";

/**
 * Simple or Pro on project open (#53; `docs/architecture.md`, "Simple and Pro"): Pro for a repo with a component
 * library, Simple for HTML/CSS and new projects. "Has a component library" = the app's component catalog
 * (`GET /api/components`) lists at least one component; an empty catalog (plain HTML/CSS, a new project) is Simple.
 * A client without the catalog, or a failed read, changes nothing, so the store keeps answering Pro. The person's own choice always wins
 * (`depthStore.setProjectDefault` only sets the fallback).
 */
export function useProjectDepth(api: Pick<InspaApi, "getComponents">, store: DepthStore = depthStore): void {
  useEffect(() => {
    let live = true;
    // Every real server answers the catalog (an HTML/CSS project with an empty list); a client without it can't tell.
    if (!api.getComponents) return;
    api.getComponents().then(
      (components) => live && store.setProjectDefault(projectDepth({ componentLibrary: components.length > 0 })),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, store]);
}
