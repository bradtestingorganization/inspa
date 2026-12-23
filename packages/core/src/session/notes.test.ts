import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sessionPrBody } from "./handoff.js";
import {
  addNote,
  deleteNote,
  designerNotesSection,
  listNotes,
  markDetached,
  NoteError,
  noteLocation,
  syncNotes,
  updateNote,
  type DesignerNote,
} from "./notes.js";

let root: string;
const s = () => ({ root, id: "design-session-abc" });

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "inspa-notes-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("session note store (#290)", () => {
  it("adds, numbers, edits and deletes notes, kept under .inspa/ per session", async () => {
    expect(await listNotes(s())).toEqual([]);
    const a = await addNote(s(), { src: "src/Table.tsx:42:5", component: "InvoiceTable", route: "/", text: "  kept 16px to align  " });
    const b = await addNote(s(), { src: "src/App.tsx:3:1", text: "bigger title" });
    expect(a).toMatchObject({ n: 1, src: "src/Table.tsx:42:5", component: "InvoiceTable", route: "/", text: "kept 16px to align" });
    expect(b.n).toBe(2);
    expect(existsSync(path.join(root, ".inspa", "session-notes", "design-session-abc.json"))).toBe(true);

    await updateNote(s(), a.id, { text: "kept 16px here to align with the table" });
    expect((await listNotes(s()))[0]!.text).toBe("kept 16px here to align with the table");

    expect(await deleteNote(s(), a.id)).toBe(true);
    expect(await deleteNote(s(), a.id)).toBe(false);
    const c = await addNote(s(), { src: "src/App.tsx:4:1", text: "third" });
    expect(c.n).toBe(3); // numbers aren't reused
    expect((await listNotes(s())).map((x) => x.n)).toEqual([2, 3]);

    // Another session sees none of them.
    expect(await listNotes({ root, id: "other-session" })).toEqual([]);
  });

  it("a note on a whole page: kept, never detached, and in the PR by its address", async () => {
    await addNote(s(), { src: "frame:s2", component: "Invoices", route: "/invoices", text: "Too busy" });
    const [n] = await syncNotes(s(), [], "/invoices");
    expect(n).toMatchObject({ src: "frame:s2", text: "Too busy" });
    expect(n!.detached).toBeUndefined();
    expect(designerNotesSection([n!]).join("\n")).toContain("| 1 | Invoices | `/invoices` | Too busy |");
  });

  it("rejects empty text, a missing element and unknown ids", async () => {
    await expect(addNote(s(), { src: "src/App.tsx:3:1", text: "  " })).rejects.toBeInstanceOf(NoteError);
    await expect(addNote(s(), { src: "", text: "x" })).rejects.toBeInstanceOf(NoteError);
    await expect(updateNote(s(), "nope", { text: "x" })).rejects.toThrow(/No note nope/);
  });
});

describe("notes about a whole page or a drawing", () => {
  it("are kept without a line of code, and never lose their place", async () => {
    const a = await addNote(s(), { src: "frame:screen-1", text: "Too busy", route: "/" });
    const b = await addNote(s(), { src: "layer:ab_12", text: "This one" });
    expect(markDetached([a, b], [], "/").map((n) => n.detached)).toEqual([undefined, undefined]);
    await expect(addNote(s(), { src: "frame:../x", text: "x" })).rejects.toThrow("Click something on a page");
  });
});

describe("detached notes (#290)", () => {
  const note = (n: number, src: string, route?: string): DesignerNote => ({ id: `id${n}`, n, src, text: `t${n}`, at: "", ...(route ? { route } : {}) });

  it("marks notes whose element is gone as detached, keeping the last file:line, and re-attaches", () => {
    const notes = [note(1, "src/A.tsx:1:1", "/"), note(2, "src/B.tsx:9:3", "/"), note(3, "src/C.tsx:5", "/")];
    const out = markDetached(notes, ["src/A.tsx:1:1", "src/C.tsx:5:7"], "/");
    expect(out.map((x) => !!x.detached)).toEqual([false, true, false]);
    expect(out[1]!.src).toBe("src/B.tsx:9:3");
    expect(markDetached(out, ["src/B.tsx:9:3"], "/")[1]!.detached).toBeUndefined();
  });

  it("leaves notes from other routes alone", () => {
    const out = markDetached([note(1, "src/A.tsx:1:1", "/settings")], [], "/");
    expect(out[0]!.detached).toBeUndefined();
  });

  it("syncNotes persists the detached state", async () => {
    await addNote(s(), { src: "src/A.tsx:1:1", route: "/", text: "a" });
    await syncNotes(s(), [], "/");
    expect((await listNotes(s()))[0]).toMatchObject({ detached: true, src: "src/A.tsx:1:1" });
  });
});

describe("Designer notes PR section (#290)", () => {
  it("lists number, element, file:line and the note; nothing when there are no notes", () => {
    expect(noteLocation("src/Table.tsx:42:5")).toBe("src/Table.tsx:42");
    expect(designerNotesSection([])).toEqual([]);
    const md = designerNotesSection([
      { n: 1, src: "src/Table.tsx:42:5", component: "InvoiceTable", text: "kept 16px | aligned" },
      { n: 3, src: "src/Old.tsx:7:2", text: "was here", detached: true },
    ]).join("\n");
    expect(md).toContain("## Designer notes");
    expect(md).toContain("| 1 | InvoiceTable | `src/Table.tsx:42` | kept 16px \\| aligned |");
    expect(md).toContain("| 3 | _element_ | `src/Old.tsx:7` (detached) | was here |");
  });

  it("goes into the session PR body only when there are notes", () => {
    const base = {
      name: "S",
      steps: [],
      excluded: [],
      shots: [],
      branch: "inspa/s",
      screenshots: [],
      screenshotsSkipped: "none",
      designCheck: { error: "n/a" },
    } as unknown as Parameters<typeof sessionPrBody>[0];
    expect(sessionPrBody(base)).not.toContain("## Designer notes");
    const body = sessionPrBody({ ...base, pinnedNotes: [{ n: 1, src: "src/A.tsx:2:1", component: "App", text: "hello reviewer" }] });
    expect(body).toContain("## Designer notes");
    expect(body).toContain("| 1 | App | `src/A.tsx:2` | hello reviewer |");
  });
});

describe("resolved notes (Review, Ink v8)", () => {
  it("resolves and reopens a note, and the PR section leaves resolved notes out", async () => {
    const a = await addNote(s(), { src: "src/App.tsx:3:5", text: "Kept 28px on purpose" });
    await addNote(s(), { src: "src/App.tsx:9", text: "Check the empty state" });
    expect((await updateNote(s(), a.id, { resolved: true })).resolved).toBe(true);
    const notes = await listNotes(s());
    expect(designerNotesSection(notes).join("\n")).not.toContain("Kept 28px");
    expect(designerNotesSection(notes).join("\n")).toContain("Check the empty state");
    expect((await updateNote(s(), a.id, { resolved: false })).resolved).toBeUndefined();
    await expect(updateNote(s(), a.id, { resolved: "yes" as unknown as boolean })).rejects.toThrow(/resolved/);
  });
});
