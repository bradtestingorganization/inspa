/**
 * The canvas's crit deck (P1-6): open builds the deck from the screens, their options boards and the session's notes;
 * Download inlines each screen's cached canvas shot (else a fresh export) as a data URI; paste back adds each comment
 * as a designer note on an element of its screen's page, and keeps the ones it can't place.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BoardState } from "./App.js";
import type { WorkspaceDoc } from "./canvasModel.js";
import { useCritDeck } from "./CritDeckHost.js";
import { critCommentsMarkdown } from "./critDeckModel.js";
import { createScreenSrcsStore, ScreenSrcsScope, type ScreenSrcsStore } from "./stores/screenSrcs.js";
import type { DesignerNoteInfo, NoteRequest } from "./api/notes.js";
import type { ExportImageRequest } from "./api/images.js";

afterEach(cleanup);

const DOC: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, label: "Invoices" },
    { id: "s2", route: "/dashboard", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800, label: "Dashboard" },
    { id: "s3", route: "/customers", viewport: "desktop", x: 2800, y: 0, w: 1280, h: 800, label: "Customers" },
  ],
};
const BOARDS: Record<string, BoardState> = {
  s1: {
    kind: "ready",
    prompt: "make late invoices obvious",
    highlight: null,
    variants: ["a", "b", "c"].map((l) => ({
      id: `late-${l}`,
      letter: l,
      branch: `inspa/late-${l}`,
      url: `http://localhost:5200/${l}`,
      diffs: [],
      changedFiles: [],
    })),
  } as unknown as BoardState,
};
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

function Host({
  api,
  fetchImpl,
  open,
}: {
  api: Parameters<typeof useCritDeck>[0]["api"];
  fetchImpl: (u: string) => Promise<Response>;
  open: { ids: string[] };
}) {
  const crit = useCritDeck({ api, doc: DOC, boards: BOARDS, fetchImpl });
  // A stand-in for the ⌘K palette: its field has focus when the command runs, and on close it hands focus back to
  // where it came from (the canvas), as CommandPalette does.
  const [palette, setPalette] = useState(false);
  return (
    <>
      <button type="button" onClick={() => void crit.open(open.ids)}>
        open
      </button>
      <div tabIndex={0} data-testid="canvas-space" />
      <button type="button" onClick={() => setPalette(true)}>
        palette
      </button>
      {palette && (
        <section data-testid="command-palette" role="dialog" aria-modal="true">
          <input
            aria-label="palette field"
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              void crit.open(open.ids);
              setPalette(false);
              document.querySelector<HTMLElement>("[data-testid=canvas-space]")?.focus();
            }}
          />
        </section>
      )}
      {crit.sheet}
    </>
  );
}

function setup({ srcs = {} as Record<string, string[]>, addNote = vi.fn(async (_r: NoteRequest) => [] as DesignerNoteInfo[]) } = {}) {
  const store: ScreenSrcsStore = createScreenSrcsStore();
  store.getState().setScreens([
    { id: "s1", title: "Invoices", shot: "/api/canvas/shot?route=%2Finvoices" },
    { id: "s2", title: "Dashboard", shot: null },
    { id: "s3", title: "Customers", shot: "/api/canvas/shot?route=%2Fcustomers" },
  ]);
  for (const [id, list] of Object.entries(srcs)) store.getState().setSrcs(id, list);
  const exportImage = vi.fn(async (_r: ExportImageRequest) => new Blob([PNG_BYTES], { type: "image/png" }));
  const listNotes = vi.fn(async () => [{ id: "n1", n: 1, src: "src/Table.tsx:4:5", route: "/invoices", text: "kept 16px" }] as DesignerNoteInfo[]);
  // The shot of /customers fails (no browser for it): that slide falls back to a fresh export.
  const fetchImpl = vi.fn(async (u: string) =>
    u.includes("customers") ? new Response("", { status: 503 }) : new Response(new Blob([PNG_BYTES]), { status: 200 }),
  );
  const api = { listNotes, addNote, exportImage };
  render(
    <ScreenSrcsScope store={store}>
      <Host api={api} fetchImpl={fetchImpl} open={{ ids: ["s1", "s2", "s3"] }} />
    </ScreenSrcsScope>,
  );
  return { store, api, fetchImpl };
}

describe("useCritDeck (P1-6)", () => {
  it("opens the sheet with a slide per screen and the options slide, with the designer's notes", async () => {
    setup();
    fireEvent.click(screen.getByText("open"));
    await screen.findByTestId("crit-deck");
    const rows = Array.from(screen.getByTestId("crit-slides").querySelectorAll("li")).map((li) => li.getAttribute("data-testid"));
    expect(rows).toEqual(["crit-slide-s1", "crit-slide-s1:options", "crit-slide-s2", "crit-slide-s3"]);
    expect(screen.getByTestId("crit-slide-s1:options").textContent).toContain("original + 3 options");
  });

  it("downloads a page with every screen's shot inlined: the canvas shot, else a fresh export", async () => {
    const { api, fetchImpl } = setup();
    const created: Blob[] = [];
    const origCreate = URL.createObjectURL;
    URL.createObjectURL = ((b: Blob) => {
      created.push(b);
      return "blob:crit";
    }) as typeof URL.createObjectURL;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      fireEvent.click(screen.getByText("open"));
      await screen.findByTestId("crit-deck");
      fireEvent.click(screen.getByTestId("crit-download"));
      await waitFor(() => expect(created).toHaveLength(1));
      expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual(["/api/canvas/shot?route=%2Finvoices", "/api/canvas/shot?route=%2Fcustomers"]);
      // Dashboard has no canvas shot, Customers' failed: both exported fresh, at the screen's size.
      expect(api.exportImage.mock.calls.map((c) => c[0])).toEqual([
        { scale: 1, route: "/dashboard", width: 1280, height: 800 },
        { scale: 1, route: "/customers", width: 1280, height: 800 },
      ]);
      // jsdom's Blob has no text(): read it as a browser would.
      const html = await new Promise<string>((ok) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result));
        r.readAsText(created[0]!);
      });
      expect(created[0]!.type).toBe("text/html");
      for (const t of ["Invoices", "Invoices · options", "Dashboard", "Customers"]) expect(html).toContain(`<h2>${t}</h2>`);
      // Served with no type, the canvas shot is still inlined as a PNG.
      expect(html.match(/<img src="data:image\/png;base64,/g)?.length).toBe(4); // 3 screens + the original on the options slide
      expect(html).toContain("No screenshot of option A yet");
      expect(html).toContain("kept 16px");
      expect(click).toHaveBeenCalled();
    } finally {
      URL.createObjectURL = origCreate;
      click.mockRestore();
    }
  });

  it("from ⌘K, Esc gives focus back to where the palette came from, not to its field that is gone", async () => {
    setup();
    fireEvent.click(screen.getByText("palette"));
    const field = screen.getByLabelText("palette field");
    field.focus();
    await act(async () => void fireEvent.keyDown(field, { key: "Enter" }));
    await screen.findByTestId("crit-deck");
    expect(screen.queryByTestId("command-palette")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("crit-title"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("crit-deck")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("canvas-space"));
  });

  it("pastes comments back as notes on an element of each screen's own page; keeps the ones with no page yet", async () => {
    const layout = ["src/App.tsx:10:3"];
    const addNote = vi.fn(async (_r: NoteRequest) => [] as DesignerNoteInfo[]);
    setup({ srcs: { s1: [...layout, "src/InvoicesPage.tsx:8:5"], s2: [...layout, "src/Dashboard.tsx:5:5"] }, addNote });
    fireEvent.click(screen.getByText("open"));
    await screen.findByTestId("crit-deck");
    const title = (screen.getByTestId("crit-title") as HTMLInputElement).value;
    const md = critCommentsMarkdown(title, [
      { title: "Invoices · options", text: "B, but calmer." },
      { title: "Dashboard", text: "Totals first." },
      { title: "Customers", text: "Fine as is." },
    ]);
    fireEvent.change(screen.getByTestId("crit-paste"), { target: { value: md } });
    await act(async () => void fireEvent.click(screen.getByTestId("crit-paste-add")));
    await waitFor(() => expect(addNote).toHaveBeenCalledTimes(2));
    expect(addNote.mock.calls.map((c) => c[0])).toEqual([
      { src: "src/InvoicesPage.tsx:8:5", text: "B, but calmer.", route: "/invoices" },
      { src: "src/Dashboard.tsx:5:5", text: "Totals first.", route: "/dashboard" },
    ]);
    expect(screen.getByTestId("crit-paste-result").textContent).toBe(
      "Added 2 notes; 1 couldn't be placed (their screen hasn't loaded on the canvas yet) and is still below.",
    );
    // Only the one left is still in the box: adding again never adds the others twice.
    const left = (screen.getByTestId("crit-paste") as HTMLTextAreaElement).value;
    expect(left).toContain("## Customers");
    expect(left).not.toContain("## Dashboard");
  });
});
