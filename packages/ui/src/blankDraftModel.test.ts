import { describe, expect, it } from "vitest";
import {
  addBlankDraft,
  BLANK_DRAFT_SIZE,
  type BlankDraft,
  blankDraftsOf,
  deleteItem,
  draftLayout,
  draftSlug,
  dropItem,
  ITEM_SIZE,
  MIN_ITEM,
  moveDraft,
  moveItem,
  parseBlankDrafts,
  removeDraft,
  renameDraft,
  resizeItem,
  uniqueDraftName,
  withBlankDrafts,
} from "./blankDraftModel.js";
import { parseDoc, type WorkspaceDoc } from "./canvasModel.js";
import type { LibraryProps } from "./library.js";
import { draftComponentName, draftFile, fakeDraftCodegen } from "./draftCodegen.js";

const SIX: Array<{ component: string; import: string; props: LibraryProps; at: { x: number; y: number } }> = [
  { component: "Button", import: "src/components/Button.tsx", props: { variant: "primary" }, at: { x: 200, y: 100 } },
  { component: "Card", import: "src/components/Card.tsx", props: {}, at: { x: 600, y: 100 } },
  { component: "StatusPill", import: "src/components/StatusPill.tsx", props: { status: "Paid" }, at: { x: 1000, y: 100 } },
  { component: "StateMessage", import: "src/components/StateMessage.tsx", props: { title: "Title" }, at: { x: 200, y: 400 } },
  { component: "DownloadIcon", import: "src/components/icons.tsx", props: {}, at: { x: 600, y: 400 } },
  { component: "HelpIcon", import: "src/components/icons.tsx", props: {}, at: { x: 1000, y: 400 } },
];

/** One empty draft at (0, 0), and the six components dropped into it. */
function sixDropped(): { drafts: BlankDraft[]; id: string; items: string[] } {
  const start = addBlankDraft([], { x: BLANK_DRAFT_SIZE.w / 2, y: BLANK_DRAFT_SIZE.h / 2 });
  let drafts = start.drafts;
  const items: string[] = [];
  for (const c of SIX) {
    const r = dropItem(drafts, start.id, c, c.at);
    drafts = r.drafts;
    items.push(r.id!);
  }
  return { drafts, id: start.id, items };
}

describe("blank drafts", () => {
  it("a new draft is empty, named blank-draft (then blank-draft-2), centred where it is put", () => {
    const a = addBlankDraft([], { x: 1000, y: 500 });
    expect(a.drafts).toEqual([{ id: a.id, draft: "blank-draft", x: 1000 - 640, y: 500 - 400, w: 1280, h: 800, items: [] }]);
    const b = addBlankDraft(a.drafts, { x: 0, y: 0 });
    expect(b.drafts.map((d) => d.draft)).toEqual(["blank-draft", "blank-draft-2"]);
  });

  it("dropping 6 components gives 6 items, each centred on its drop point with its default props", () => {
    const { drafts } = sixDropped();
    const items = drafts[0]!.items;
    expect(items).toHaveLength(6);
    expect(items.map((i) => i.component)).toEqual(SIX.map((c) => c.component));
    items.forEach((i, k) => {
      expect({ x: i.x + i.w / 2, y: i.y + i.h / 2 }).toEqual(SIX[k]!.at);
      expect(i.w).toBe(ITEM_SIZE.w);
      expect(i.props).toEqual(SIX[k]!.props);
      expect(i.import).toBe(SIX[k]!.import);
    });
  });

  it("a drop near the edge stays inside the draft; a drop into an unknown draft adds nothing", () => {
    const a = addBlankDraft([], { x: 640, y: 400 });
    const r = dropItem(a.drafts, a.id, SIX[0]!, { x: 5, y: 795 });
    expect(r.drafts[0]!.items[0]).toMatchObject({ x: 0, y: 800 - ITEM_SIZE.h });
    const none = dropItem(a.drafts, "nope", SIX[0]!, { x: 5, y: 5 });
    expect(none.id).toBeNull();
    expect(none.drafts).toEqual(a.drafts);
  });

  it("move, resize and delete update the model; the lists before stay as they were (what Undo restores)", () => {
    const { drafts, id, items } = sixDropped();
    const before = structuredClone(drafts);
    const moved = moveItem(drafts, id, items[0]!, 30, -20);
    expect(moved[0]!.items[0]).toMatchObject({ x: drafts[0]!.items[0]!.x + 30, y: drafts[0]!.items[0]!.y - 20 });
    const resized = resizeItem(moved, id, items[1]!, { w: 400, h: 90 });
    expect(resized[0]!.items[1]).toMatchObject({ w: 400, h: 90 });
    const deleted = deleteItem(resized, id, items[2]!);
    expect(deleted[0]!.items.map((i) => i.component)).toEqual(["Button", "Card", "StateMessage", "DownloadIcon", "HelpIcon"]);
    // Each step is its own value: going back one step at a time gives each earlier state exactly.
    expect(resized[0]!.items).toHaveLength(6);
    expect(moved[0]!.items[1]).toMatchObject({ w: ITEM_SIZE.w, h: ITEM_SIZE.h });
    expect(drafts).toEqual(before);
  });

  it("a move can't take an item out of its draft, and a resize stops at the edge and at the minimum", () => {
    const { drafts, id, items } = sixDropped();
    const out = moveItem(drafts, id, items[0]!, -5000, -5000);
    expect(out[0]!.items[0]).toMatchObject({ x: 0, y: 0 });
    const big = resizeItem(drafts, id, items[2]!, { w: 9999, h: 9999 });
    const i = drafts[0]!.items[2]!;
    expect(big[0]!.items[2]).toMatchObject({ w: 1280 - i.x, h: 800 - i.y });
    const small = resizeItem(drafts, id, items[2]!, { w: 1, h: -10 });
    expect(small[0]!.items[2]).toMatchObject({ w: MIN_ITEM, h: MIN_ITEM });
  });

  it("moving the draft moves the frame, its items keep their places inside it", () => {
    const { drafts, id } = sixDropped();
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

  it("the layout for codegen is { draft, items: [{ component, import, props, x, y, w, h }] } in reading order", () => {
    const { drafts, id, items } = sixDropped();
    // Put HelpIcon top-left: it reads first.
    const next = moveItem(drafts, id, items[5]!, -1000, -400);
    const layout = draftLayout(next[0]!);
    expect(layout.draft).toBe("blank-draft");
    expect(layout.items).toHaveLength(6);
    expect(layout.items[0]).toEqual({ component: "HelpIcon", import: "src/components/icons.tsx", props: {}, x: 0, y: 0, w: ITEM_SIZE.w, h: ITEM_SIZE.h });
    expect(Object.keys(layout.items[1]!).sort()).toEqual(["component", "h", "import", "props", "w", "x", "y"]);
  });

  it("saved with the canvas: the workspace keeps blankDrafts through parseDoc, and drops malformed ones", () => {
    const { drafts } = sixDropped();
    const empty: WorkspaceDoc = { schemaVersion: 2, screens: [] };
    const doc = withBlankDrafts(empty, drafts);
    const back = parseDoc(JSON.parse(JSON.stringify(doc)));
    expect(blankDraftsOf(back)).toEqual(drafts);
    expect(withBlankDrafts(back, [])).not.toHaveProperty("blankDrafts");
    expect(
      parseBlankDrafts([
        { id: "a", draft: "Bad Name", x: 0, y: 0, w: 10, h: 10, items: [] },
        { id: "b", draft: "ok", x: 0, y: 0, w: 10, h: 10, items: [{ id: "i", component: "Button", import: "b.tsx", props: { n: 1, f: () => 1, bad: { x: 1 } }, x: 0, y: 0, w: 5, h: 5 }, { id: "j" }] },
        { id: "b", draft: "dup", x: 0, y: 0, w: 10, h: 10 },
        "nope",
      ]),
    ).toEqual([{ id: "b", draft: "ok", x: 0, y: 0, w: 10, h: 10, items: [{ id: "i", component: "Button", import: "b.tsx", props: { n: 1 }, x: 0, y: 0, w: 5, h: 5 }] }]);
  });
});

describe("draft codegen port (fake)", () => {
  it("records the layout it is given and returns the draft's file, writing nothing", async () => {
    const { drafts } = sixDropped();
    const codegen = fakeDraftCodegen();
    const r = await codegen.makeCode(draftLayout(drafts[0]!));
    expect(codegen.calls).toHaveLength(1);
    expect(codegen.calls[0]!.items).toHaveLength(6);
    expect(r).toEqual({ file: "inspa/drafts/blank-draft/BlankDraft.tsx", items: 6, written: false });
  });

  it("names the file after the draft", () => {
    expect(draftComponentName("welcome-2")).toBe("Welcome2");
    expect(draftComponentName("2-up")).toBe("Draft2Up");
    expect(draftFile("stat-cards")).toBe("inspa/drafts/stat-cards/StatCards.tsx");
  });
});
