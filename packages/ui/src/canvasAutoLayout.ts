import { sectionsOf, type WorkspaceDoc } from "./canvasModel.js";

/**
 * Screen groups are gone (master doc › Decisions, E00): a layout saved with route sections reads without them, and its
 * screens keep their places. Scratch, Options and System groups (the drafts lane's) stay.
 */
export function withoutScreenGroups(doc: WorkspaceDoc): WorkspaceDoc {
  const keep = sectionsOf(doc).filter((s) => s.kind === "scratch" || s.kind === "options" || s.kind === "system");
  if (keep.length === sectionsOf(doc).length) return doc;
  const { sections: _old, ...rest } = doc;
  return keep.length ? { ...rest, sections: keep } : rest;
}
