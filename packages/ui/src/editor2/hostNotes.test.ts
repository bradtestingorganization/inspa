import { createDocStore } from "@inspa/editor";
import { describe, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import type { WorkspaceDoc } from "../canvasModel.js";
import { withFrame } from "./hostFrames.js";
import {
  frameBoxes,
  imageBox,
  imageNoteCommand,
  imageSrc,
  notesCommands,
  notesFollow,
  notesOf,
  withImage,
  withNote,
  withNoteText,
  withoutNote,
} from "./hostNotes.js";

const WS = {
  schemaVersion: 2,
  screens: [
    { id: "a", route: "/a", label: "A", viewport: "desktop", x: 0, y: 0, w: 1000, h: 600 },
    { id: "b", route: "/b", label: "B", viewport: "desktop", x: 1200, y: 0, w: 1000, h: 600 },
  ],
  scratch: [
    { id: "n1", kind: "note", x: 50, y: 60, w: 240, h: 120, text: "Ask Maya" },
    { id: "n2", kind: "note", x: -400, y: 0, w: 240, h: 120, text: "Free" },
    { id: "d1", kind: "draft", x: 0, y: 900, w: 800, h: 500, name: "Draft", blocks: [] },
    { id: "n3", kind: "note", x: 10, y: 910, w: 240, h: 120, text: "On the draft" },
  ],
} as unknown as WorkspaceDoc;

describe("canvas notes, host side (FR-16)", () => {
  it("reads the layout's notes, anchored to the frame their corner is on (drafts too), free otherwise", () => {
    expect(frameBoxes(WS).map((f) => f.id)).toEqual(["a", "b", "d1"]);
    const notes = notesOf(WS);
    expect(notes.map((n) => [n.id, n.anchor?.frame ?? null, n.text])).toEqual([
      ["n1", "a", "Ask Maya"],
      ["n2", null, "Free"],
      ["n3", "d1", "On the draft"],
    ]);
    expect(notes[0]!.anchor).toEqual({ frame: "a", dx: 50, dy: 60 });
  });

  it("a frame's move takes its notes with it, in the same layout write; other notes stay", () => {
    const moved = withFrame(WS, "a", { x: 300, y: 200 })!;
    const byId = new Map((moved.scratch ?? []).map((d) => [d.id, d]));
    expect([byId.get("n1")!.x, byId.get("n1")!.y]).toEqual([350, 260]);
    expect([byId.get("n2")!.x, byId.get("n3")!.y]).toEqual([-400, 910]);
    // A reload anchors it to the same frame at the same offset.
    expect(notesOf(moved)[0]!.anchor).toEqual({ frame: "a", dx: 50, dy: 60 });
    const draft = withFrame(WS, "d1", { x: 100, y: 1000 })!;
    expect(draft.scratch!.find((d) => d.id === "n3")).toMatchObject({ x: 110, y: 1010 });
    // A rename or a resize moves nothing.
    expect(notesFollow(WS, withFrame(WS, "a", { name: "Home" })!, "a").scratch).toEqual(WS.scratch);
  });

  it("moves exactly the notes the doc store anchors to the frame, even when another frame lies over them", () => {
    // n1 is anchored to A. B is dropped over n1's corner (B draws above A), then A moves: n1 goes with A, not B.
    const bOver = withFrame(WS, "b", { x: 40, y: 50 })!;
    const anchoredToA = notesOf(WS).flatMap((n) => (n.anchor?.frame === "a" ? [n.id] : []));
    expect(anchoredToA).toEqual(["n1"]);
    const aAway = withFrame(bOver, "a", { x: 3000, y: 0 }, anchoredToA)!;
    expect(aAway.scratch!.find((d) => d.id === "n1")).toMatchObject({ x: 3050, y: 60 });
    // Re-inferred from the layout instead, n1 would have stayed behind under B (the 00:33 bug on #742).
    expect(withFrame(bOver, "a", { x: 3000, y: 0 })!.scratch!.find((d) => d.id === "n1")).toMatchObject({ x: 50, y: 60 });

    // A free note with a frame dropped on it stays put when that frame moves away: nothing is anchored to B.
    const onFree = withFrame(WS, "b", { x: -450, y: -10 }, [])!;
    const bAway = withFrame(onFree, "b", { x: 1200, y: 0 }, [])!;
    expect(bAway.scratch!.find((d) => d.id === "n2")).toMatchObject({ x: -400, y: 0 });
  });

  it("adds, edits and removes a note in the layout, with a height the layout keeps", () => {
    const added = withNote(WS, { id: "n9", text: "", x: 5, y: 5, w: 240 });
    expect(added.scratch!.at(-1)).toEqual({ id: "n9", kind: "note", x: 5, y: 5, w: 240, h: 120, text: "" });
    expect(withNoteText(added, "n9", "Hi").scratch!.at(-1)!.text).toBe("Hi");
    expect(withoutNote(added, "n9").scratch!.some((d) => d.id === "n9")).toBe(false);
  });

  it("commands mirror the doc at once, save one after another, and put the notes back when a save fails", async () => {
    let saved: WorkspaceDoc = WS;
    const api = {
      getWorkspace: vi.fn(async () => ({ workspace: saved })),
      saveWorkspace: vi.fn(async (ws: WorkspaceDoc) => {
        saved = ws;
      }),
    } as unknown as InspaApi;
    const doc = createDocStore({ notes: notesOf(WS) });
    const c = notesCommands(api, doc);
    c.addNote!({ id: "n9", text: "", x: 5, y: 5, w: 240, anchor: { frame: "a", dx: 5, dy: 5 } });
    c.editNote!("n9", "Check totals");
    expect(doc.getState().notes.find((n) => n.id === "n9")?.text).toBe("Check totals");
    await vi.waitFor(() => expect(api.saveWorkspace).toHaveBeenCalledTimes(2));
    expect(saved.scratch!.find((d) => d.id === "n9")?.text).toBe("Check totals");

    (api.saveWorkspace as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("offline"));
    c.removeNote!("n9");
    expect(doc.getState().notes.some((n) => n.id === "n9")).toBe(false);
    await vi.waitFor(() => expect(doc.getState().notes.some((n) => n.id === "n9")).toBe(true));
    expect(notesCommands({} as InspaApi, doc)).toEqual({});
  });
});

describe("image notes, host side (E12 SF-8)", () => {
  const NAME = "0123456789abcdef.png";
  const IMG = { ...WS, scratch: [...WS.scratch!, { id: "i1", kind: "image", x: -900, y: 0, w: 320, h: 200, image: NAME }] } as unknown as WorkspaceDoc;

  it("reads a layout picture as a note that draws it, served from the image store", () => {
    const n = notesOf(IMG).find((x) => x.id === "i1")!;
    expect(n).toMatchObject({ x: -900, y: 0, w: 320, image: { src: imageSrc(NAME), h: 200 } });
    expect(n.anchor).toBeUndefined();
    expect(imageSrc(NAME)).toBe(`/api/scratch/images/${NAME}`);
  });

  it("a picture follows its frame and goes with Remove, like a note", () => {
    const on = { ...IMG, scratch: [...IMG.scratch!, { id: "i2", kind: "image", x: 20, y: 20, w: 100, h: 100, image: NAME }] } as unknown as WorkspaceDoc;
    const moved = withFrame(on, "a", { x: 100, y: 0 })!;
    expect(moved.scratch!.find((d) => d.id === "i2")).toMatchObject({ x: 120, y: 20 });
    expect(withoutNote(on, "i2").scratch!.some((d) => d.id === "i2")).toBe(false);
  });

  it("sizes a picture to at most 640 on its longest side, its shape kept", () => {
    expect(imageBox({ w: 1280, h: 800 })).toEqual({ w: 640, h: 400 });
    expect(imageBox({ w: 200, h: 100 })).toEqual({ w: 200, h: 100 });
    expect(withImage(WS, { id: "i9", text: "", x: 1, y: 2, w: 200, image: { src: "x", h: 100 } }, NAME).scratch!.at(-1)).toEqual({
      id: "i9",
      kind: "image",
      x: 1,
      y: 2,
      w: 200,
      h: 100,
      image: NAME,
    });
  });

  it("stores the picture, then adds it centred where it was dropped; a refused picture adds nothing", async () => {
    let saved: WorkspaceDoc = WS;
    const upload = vi.fn(async (_data: string) => ({ name: NAME }));
    const api = {
      getWorkspace: vi.fn(async () => ({ workspace: saved })),
      saveWorkspace: vi.fn(async (ws: WorkspaceDoc) => {
        saved = ws;
      }),
      uploadScratchImage: upload,
    } as unknown as InspaApi;
    const doc = createDocStore({ notes: notesOf(WS) });
    const c = imageNoteCommand(
      api,
      doc,
      () => [],
      async () => ({ w: 400, h: 200 }),
    );
    await c.addImageNote!(new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" }), { x: -2000, y: 100 });
    expect(upload).toHaveBeenCalledWith("AQID");
    const note = doc.getState().notes.at(-1)!;
    expect(note).toMatchObject({ x: -2200, y: 0, w: 400, image: { src: imageSrc(NAME), h: 200 } });
    expect(saved.scratch!.at(-1)).toMatchObject({ kind: "image", x: -2200, y: 0, w: 400, h: 200, image: NAME });

    upload.mockRejectedValueOnce(new Error("Only PNG, JPEG, WebP and GIF images can go on the canvas."));
    const before = doc.getState().notes.length;
    await c.addImageNote!(new File([new Uint8Array([0])], "b.png", { type: "image/png" }), { x: 0, y: 0 });
    expect(doc.getState().notes.length).toBe(before);
    expect(imageNoteCommand({ getWorkspace: vi.fn(), saveWorkspace: vi.fn() } as unknown as InspaApi, doc, () => [])).toEqual({});
  });
});
