/** Designer notes UI (#299): the Note tool, canvas markers, detached sync and the Notes section in History. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesignerNoteInfo, InspaApi, NoteRequest, SessionInfo } from "./api.js";
import { App } from "./App.js";
import { markerNotes, noteChip } from "./Notes.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const HEADER = "src/layout/PageHeader.tsx:8:7";

function post(data: object) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data } }));
  });
}

function select(src = HEADER, component = "PageHeader") {
  post({
    type: "inspa:select",
    src,
    source: null,
    component,
    tag: "h1",
    props: {},
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: `<${component}> ${src}`,
    text: "Invoices",
  });
}

/** A fake notes store that behaves like the server's (#290). */
function fakeServer(initial: DesignerNoteInfo[] = []) {
  let notes = structuredClone(initial);
  const session: SessionInfo = { id: "s1", name: "Design session", cur: 0, steps: [{ n: 0, kind: "manual", at: "2026-11-07T10:00:00Z" }] };
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true, message: "", files: [] })),
    getSession: vi.fn(async () => structuredClone(session)),
    sessionAction: vi.fn(async () => ({ session: structuredClone(session), files: [] })),
    listNotes: vi.fn(async () => structuredClone(notes)),
    addNote: vi.fn(async (req: NoteRequest) => {
      notes.push({ id: `id${notes.length + 1}`, n: notes.reduce((m, x) => Math.max(m, x.n), 0) + 1, ...req });
      return structuredClone(notes);
    }),
    updateNote: vi.fn(async (id: string, text: string) => {
      notes = notes.map((x) => (x.id === id ? { ...x, text } : x));
      return structuredClone(notes);
    }),
    deleteNote: vi.fn(async (id: string) => {
      notes = notes.filter((x) => x.id !== id);
      return structuredClone(notes);
    }),
    syncNotes: vi.fn(async (present: string[], route?: string) => {
      notes = notes.map(({ detached: _d, ...x }) =>
        route && x.route && x.route !== route ? { ...x, ...(_d ? { detached: _d } : {}) } : present.includes(x.src) ? x : { ...x, detached: true },
      );
      return structuredClone(notes);
    }),
  } satisfies InspaApi;
  return { api, get notes() { return notes; } };
}

async function setup(initial: DesignerNoteInfo[] = []) {
  const server = fakeServer(initial);
  render(<App api={server.api} search="" />);
  const frame = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
  await act(async () => {});
  const spy = vi.spyOn(frame.contentWindow!, "postMessage");
  post({ type: "inspa:ready", url: `${APP}/` });
  await act(async () => {});
  const markersSent = () =>
    spy.mock.calls.map((c) => c[0] as { type: string; notes?: unknown }).filter((m) => m.type === "inspa:note-markers").map((m) => m.notes);
  return { server, spy, markersSent };
}

const NOTE: DesignerNoteInfo = { id: "a", n: 1, src: HEADER, component: "PageHeader", route: "/", text: "Kept 28px to match the table" };

describe("Note tool (#299)", () => {
  it("toolbar Note → click an element → type → Add note posts it with src, component and route; a marker is sent", async () => {
    const { server, markersSent } = await setup();
    fireEvent.click(screen.getByTestId("note-tool"));
    expect(screen.getByTestId("note-tool").getAttribute("aria-pressed")).toBe("true");
    // The Review tab opens with the hint.
    expect(screen.getByTestId("notes-hint").textContent).toContain("Click an element");
    select();
    const form = screen.getByTestId("note-draft");
    expect(screen.getByTestId("notes-section").textContent).toContain("PageHeader · src/layout/PageHeader.tsx:8");
    fireEvent.change(within(form).getByLabelText("Note text"), { target: { value: "  Kept 28px to match the table " } });
    await act(async () => {
      fireEvent.click(within(form).getByRole("button", { name: "Add note" }));
    });
    expect(server.api.addNote).toHaveBeenCalledWith({ src: HEADER, component: "PageHeader", route: "/", text: "Kept 28px to match the table" });
    expect(screen.getByTestId("note-1").textContent).toContain("Kept 28px to match the table");
    expect(screen.queryByTestId("note-draft")).toBeNull();
    expect(screen.getByTestId("note-tool").getAttribute("aria-pressed")).toBe("false");
    expect(markersSent().at(-1)).toEqual([{ id: "id1", n: 1, src: HEADER }]);
  });

  it("N toggles the tool and drafts on the current selection; Cancel stops it", async () => {
    await setup();
    select();
    fireEvent.keyDown(window, { key: "n" });
    expect(screen.getByTestId("note-tool").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("note-draft")).toBeTruthy();
    fireEvent.click(within(screen.getByTestId("note-draft")).getByRole("button", { name: "Cancel" }));
    expect(screen.getByTestId("note-tool").getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByTestId("note-draft")).toBeNull();
    // A plain click with the tool off doesn't start a note.
    select();
    expect(screen.queryByTestId("note-draft")).toBeNull();
  });

  it("sends the markers again to a frame that reloads", async () => {
    const { spy } = await setup([NOTE]);
    spy.mockClear();
    post({ type: "inspa:ready", url: `${APP}/` });
    expect(spy).toHaveBeenCalledWith({ type: "inspa:note-markers", version: PROTOCOL_VERSION, notes: [{ id: "a", n: 1, src: HEADER }] }, APP);
  });
});

describe("detached notes (#299)", () => {
  it("syncs the page's srcs after a reload: a gone element's note is detached (no marker), and comes back", async () => {
    const { server, markersSent } = await setup([NOTE]);
    expect(markersSent().at(-1)).toEqual([{ id: "a", n: 1, src: HEADER }]);
    await act(async () => post({ type: "inspa:page-srcs", url: `${APP}/`, srcs: ["src/App.tsx:3:5"] }));
    await act(async () => {});
    expect(server.api.syncNotes).toHaveBeenLastCalledWith(["src/App.tsx:3:5"], "/");
    openPanel("Notes");
    expect(screen.getByTestId("note-detached-1")).toBeTruthy();
    expect(screen.getByTestId("note-1").textContent).toContain("src/layout/PageHeader.tsx:8");
    expect(markersSent().at(-1)).toEqual([]);
    // The same srcs again: no second request.
    post({ type: "inspa:page-srcs", url: `${APP}/`, srcs: ["src/App.tsx:3:5"] });
    expect(server.api.syncNotes).toHaveBeenCalledTimes(1);
    // The element is back (undo): attached again, marker back.
    await act(async () => post({ type: "inspa:page-srcs", url: `${APP}/`, srcs: ["src/App.tsx:3:5", HEADER] }));
    await act(async () => {});
    expect(screen.queryByTestId("note-detached-1")).toBeNull();
    expect(markersSent().at(-1)).toEqual([{ id: "a", n: 1, src: HEADER }]);
  });
});

describe("Notes section in Review (#299, Ink v8)", () => {
  it("edits, deletes and jumps to a note", async () => {
    const { server, spy } = await setup([NOTE, { id: "b", n: 2, src: "src/billing/InvoiceTable.tsx:42:5", route: "/", text: "Second" }]);
    openPanel("Notes");
    const first = screen.getByTestId("note-1");
    fireEvent.click(within(first).getByRole("button", { name: "Edit note 1" }));
    fireEvent.change(within(first).getByLabelText("Edit note 1"), { target: { value: "Kept 28px on purpose" } });
    await act(async () => {
      fireEvent.click(within(first).getByRole("button", { name: "Save" }));
    });
    expect(server.api.updateNote).toHaveBeenCalledWith("a", "Kept 28px on purpose");
    expect(screen.getByTestId("note-1").textContent).toContain("Kept 28px on purpose");

    spy.mockClear();
    fireEvent.click(within(screen.getByTestId("note-1")).getByRole("button", { name: "Jump to the element of note 1" }));
    expect(spy).toHaveBeenCalledWith({ type: "inspa:select-src", version: PROTOCOL_VERSION, src: HEADER }, APP);

    await act(async () => {
      fireEvent.click(within(screen.getByTestId("note-2")).getByRole("button", { name: "Delete note 2" }));
    });
    expect(server.api.deleteNote).toHaveBeenCalledWith("b");
    expect(screen.queryByTestId("note-2")).toBeNull();
  });

  it("a note made on another page opens that page, then selects its element once it has rendered", async () => {
    const { spy } = await setup([{ ...NOTE, route: "/settings" }]);
    openPanel("Notes");
    spy.mockClear();
    fireEvent.click(within(screen.getByTestId("note-1")).getByRole("button", { name: "Jump to the element of note 1" }));
    expect(spy).toHaveBeenCalledWith({ type: "inspa:route-go", version: PROTOCOL_VERSION, path: "/settings" }, APP);
    post({ type: "inspa:route", url: `${APP}/settings` });
    post({ type: "inspa:page-srcs", url: `${APP}/settings`, srcs: [HEADER] });
    expect(spy).toHaveBeenCalledWith({ type: "inspa:select-src", version: PROTOCOL_VERSION, src: HEADER }, APP);
  });

  it("shows how to add one when there are none", async () => {
    await setup();
    openPanel("Notes");
    expect(screen.getByTestId("notes-section").textContent).toContain("No notes yet");
  });
});

describe("notes helpers", () => {
  it("noteChip and markerNotes", () => {
    expect(noteChip(NOTE)).toBe("PageHeader · src/layout/PageHeader.tsx:8");
    expect(noteChip({ src: "a.tsx:3" })).toBe("a.tsx:3");
    const notes = [NOTE, { ...NOTE, id: "b", n: 2, detached: true }, { ...NOTE, id: "c", n: 3, route: "/x" }, { ...NOTE, id: "d", n: 4, route: undefined }];
    expect(markerNotes(notes, "/?state=empty").map((x) => x.n)).toEqual([1, 4]);
    expect(markerNotes(notes, null)).toEqual([]);
  });
});
