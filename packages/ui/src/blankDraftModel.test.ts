import { describe, expect, it } from "vitest";
import {
  addBlankDraft,
  BLANK_DRAFT_SIZE,
  type BlankDraft,
  blankDraftsOf,
  draftSlug,
  moveDraft,
  parseBlankDrafts,
  removeDraft,
  renameDraft,
  uniqueDraftName,
  withBlankDrafts,
} from "./blankDraftModel.js";
import { parseDoc, type WorkspaceDoc } from "./canvasModel.js";

/** One draft at (0, 0) holding three placed items (what an older canvas saved). */
function withItems(): { drafts: BlankDraft[]; id: string } {
  const start = addBlankDraft([], { x: BLANK_DRAFT_SIZE.w / 2, y: BLANK_DRAFT_SIZE.h / 2 });
  const items = ["Button", "Card", "StatusPill"].map((component, k) => ({
    id: `i${k}`,
    component,
    import: `src/components/${component}.tsx`,
    props: {},
    x: k * 100,
    y: 0,
    w: 90,
    h: 40,
  }));
  return { drafts: [{ ...start.drafts[0]!, items }], id: start.id };
}

describe("blank drafts", () => {
  it("a new draft is empty, named blank-draft (then blank-draft-2), centred where it is put", () => {
    const a = addBlankDraft([], { x: 1000, y: 500 });
    expect(a.drafts).toEqual([{ id: a.id, draft: "blank-draft", x: 1000 - 640, y: 500 - 400, w: 1280, h: 800, items: [] }]);
    const b = addBlankDraft(a.drafts, { x: 0, y: 0 });
    expect(b.drafts.map((d) => d.draft)).toEqual(["blank-draft", "blank-draft-2"]);
  });

  it("moving the draft moves the frame, its items keep their places inside it", () => {
    const { drafts, id } = withItems();
    const next = moveDraft(drafts, id, 100, 50);
    expect(next[0]).toMatchObject({ x: drafts[0]!.x + 100, y: drafts[0]!.y + 50 });
    expect(next[0]!.items).toEqual(drafts[0]!.items);
    expect(removeDraft(next, id)).toEqual([]);
  });

  it("names are folder names: slugged, unique, and an empty one keeps the old name", () => {
    expect(draftSlug("Welcome Screen!")).toBe("welcome-screen");
    expect(draftSlug("  ")).toBe("");
    const a = addBlankDraft([], { x: 0, y: 0 });
    const b = addBlankDraft(a.drafts, { x: 0, y: 0 });
    expect(renameDraft(b.drafts, b.id, "Blank draft").find((d) => d.id === b.id)!.draft).toBe("blank-draft-2");
    expect(renameDraft(b.drafts, b.id, "Welcome").find((d) => d.id === b.id)!.draft).toBe("welcome");
    expect(renameDraft(b.drafts, b.id, "???").find((d) => d.id === b.id)!.draft).toBe("blank-draft-2");
    expect(uniqueDraftName([], "x".repeat(80))).toHaveLength(64);
  });

  it("saved with the canvas: the workspace keeps blankDrafts through parseDoc, and drops malformed ones", () => {
    const { drafts } = withItems();
    const empty: WorkspaceDoc = { schemaVersion: 2, screens: [] };
    const doc = withBlankDrafts(empty, drafts);
    const back = parseDoc(JSON.parse(JSON.stringify(doc)));
    expect(blankDraftsOf(back)).toEqual(drafts);
    expect(withBlankDrafts(back, [])).not.toHaveProperty("blankDrafts");
    expect(
      parseBlankDrafts([
        { id: "a", draft: "Bad Name", x: 0, y: 0, w: 10, h: 10, items: [] },
        {
          id: "b",
          draft: "ok",
          x: 0,
          y: 0,
          w: 10,
          h: 10,
          items: [{ id: "i", component: "Button", import: "b.tsx", props: { n: 1, f: () => 1, bad: { x: 1 } }, x: 0, y: 0, w: 5, h: 5 }, { id: "j" }],
        },
        { id: "b", draft: "dup", x: 0, y: 0, w: 10, h: 10 },
        "nope",
      ]),
    ).toEqual([
      { id: "b", draft: "ok", x: 0, y: 0, w: 10, h: 10, items: [{ id: "i", component: "Button", import: "b.tsx", props: { n: 1 }, x: 0, y: 0, w: 5, h: 5 }] },
    ]);
  });
});
