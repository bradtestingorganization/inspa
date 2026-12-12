// The stack note on open (#1617, master doc › PM-Specs-ON: ON-2): the open answer's `note` is shown word for word,
// once per project, between the set-up steps and the editor; React 19.0's fix and the change inspa init makes sit
// behind "Show the change". A supported stack (no note) goes straight to the editor, as before.
import { cleanup, fireEvent, render, screen as page, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLauncherApi, openNoteOf, type LauncherApi, type OpenNote } from "./api.js";
import { Launcher } from "./Launcher.js";
import { noteSeen, rememberNote } from "./StackNote.js";

afterEach(cleanup);
beforeEach(() => window.localStorage.clear());

const EDITOR = "http://127.0.0.1:4555/";
const NEXT16: OpenNote = {
  text: "Next.js, App Router, Turbopack, React 19.3.1, without a build plugin: partly supported (#950): the frame does not show build errors.",
};
const INIT = "--- a/vite.config.ts\n+++ b/vite.config.ts\n@@ -1,3 +1,4 @@\n import react from \"@vitejs/plugin-react\";\n+import inspa from \"@inspa/vite-plugin\";\n";
const REACT190: OpenNote = {
  text: "Vite, React 19.0.0, without a build plugin: not supported: React 19.0 does not record where an element was written.",
  fix: "Update React to 19.1 or later, or add the Inspa build plugin with `inspa init`, which makes this change:",
  init: INIT,
};

function fakeApi(answer: Awaited<ReturnType<LauncherApi["open"]>>): LauncherApi {
  return { get: vi.fn(), post: vi.fn(), open: vi.fn(async () => answer) };
}

function openFolder(path: string) {
  fireEvent.change(page.getByLabelText("Folder path"), { target: { value: path } });
  fireEvent.click(page.getByRole("button", { name: "Open a folder" }));
}

describe("the stack note on open", () => {
  it("shows the open answer's sentence word for word, then opens the editor on Open the project", async () => {
    const navigate = vi.fn();
    render(<Launcher api={fakeApi({ editorUrl: EDITOR, note: NEXT16 })} steps={[]} navigate={navigate} pickFolder={null} />);
    openFolder("/work/next16-app");
    const text = await page.findByTestId("stack-note-text");
    expect(text.textContent).toBe(NEXT16.text);
    expect(page.getByRole("heading", { name: "Before you open next16-app" })).toBeTruthy();
    // No fix, no change: nothing behind a disclosure, and nothing doubled.
    expect(page.queryByTestId("stack-note-change")).toBeNull();
    expect(page.queryByTestId("stack-note-fix")).toBeNull();
    expect(page.getAllByText(NEXT16.text)).toHaveLength(1);
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(page.getByRole("button", { name: "Open the project" }));
    expect(navigate).toHaveBeenCalledWith(EDITOR);
  });

  it("is shown once per project: the next open of the same folder goes straight to the editor", async () => {
    const navigate = vi.fn();
    render(<Launcher api={fakeApi({ editorUrl: EDITOR, note: NEXT16 })} steps={[]} navigate={navigate} pickFolder={null} />);
    openFolder("/work/next16-app");
    fireEvent.click(await page.findByRole("button", { name: "Open the project" }));
    expect(navigate).toHaveBeenCalledTimes(1);
    cleanup();
    render(<Launcher api={fakeApi({ editorUrl: EDITOR, note: NEXT16 })} steps={[]} navigate={navigate} pickFolder={null} />);
    openFolder("/work/next16-app");
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(2));
    expect(page.queryByTestId("stack-note")).toBeNull();
  });

  it("says it again when what the matrix says changes, and for another project", () => {
    rememberNote("/work/a", NEXT16);
    expect(noteSeen("/work/a", NEXT16)).toBe(true);
    expect(noteSeen("/work/a", { text: "Next.js, App Router, Turbopack, React 19.4.0, without a build plugin: untested." })).toBe(false);
    expect(noteSeen("/work/b", NEXT16)).toBe(false);
    // Storage that throws counts as not shown, and remembering into it does not throw.
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(noteSeen("/work/a", NEXT16, broken)).toBe(false);
    expect(() => rememberNote("/work/a", NEXT16, broken)).not.toThrow();
  });

  it("React 19.0: the sentence, then Show the change with the fix and the change inspa init makes", async () => {
    const navigate = vi.fn();
    render(<Launcher api={fakeApi({ editorUrl: EDITOR, note: REACT190 })} steps={[]} navigate={navigate} pickFolder={null} />);
    openFolder("/work/vite-react190");
    expect((await page.findByTestId("stack-note-text")).textContent).toBe(REACT190.text);
    const change = page.getByTestId("stack-note-change") as HTMLDetailsElement;
    expect(change.open).toBe(false);
    expect(page.getByText("Show the change").tagName).toBe("SUMMARY");
    fireEvent.click(page.getByText("Show the change"));
    expect(change.open).toBe(true);
    // The fix's backticked command is code; its words are the answer's.
    const fix = page.getByTestId("stack-note-fix");
    expect(fix.textContent).toBe(REACT190.fix!.replaceAll("`", ""));
    expect(fix.querySelector("code")?.textContent).toBe("inspa init");
    const init = page.getByLabelText("The change inspa init makes").textContent;
    expect(init).toBe(INIT.trimEnd());
    // No git words outside "I ship code" (Terms): the change is never called a diff.
    expect(page.getByTestId("stack-note").textContent).not.toMatch(/\b(diff|commit|branch|PR)\b/i);
  });

  it("a fix with no change to show is a plain line under the sentence", async () => {
    const note = { text: REACT190.text, fix: "Update React to 19.1 or later, or add the Inspa build plugin with `inspa init`." };
    render(<Launcher api={fakeApi({ editorUrl: EDITOR, note })} steps={[]} navigate={vi.fn()} pickFolder={null} />);
    openFolder("/work/vite-react190");
    expect((await page.findByTestId("stack-note-fix")).textContent).toBe(note.fix.replaceAll("`", ""));
    expect(page.queryByTestId("stack-note-change")).toBeNull();
  });

  it("a supported stack (no note) goes straight to the editor", async () => {
    const navigate = vi.fn();
    render(<Launcher api={fakeApi({ editorUrl: EDITOR })} steps={[]} navigate={navigate} pickFolder={null} />);
    openFolder("/work/invoices");
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(EDITOR));
    expect(page.queryByTestId("stack-note")).toBeNull();
  });

  it("Cancel on the note returns to the home and opens nothing", async () => {
    const navigate = vi.fn();
    render(<Launcher api={fakeApi({ editorUrl: EDITOR, note: NEXT16 })} steps={[]} navigate={navigate} pickFolder={null} />);
    openFolder("/work/next16-app");
    await page.findByTestId("stack-note");
    fireEvent.click(page.getByRole("button", { name: "Cancel" }));
    expect(page.queryByTestId("stack-note")).toBeNull();
    expect(page.getByTestId("launcher-home").hidden).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("openNoteOf", () => {
  it("keeps a note with a sentence and drops empty parts", () => {
    expect(openNoteOf({ text: "A.", fix: "", init: "  " })).toEqual({ text: "A." });
    expect(openNoteOf(REACT190)).toEqual(REACT190);
    expect(openNoteOf({ text: "" })).toBeNull();
    expect(openNoteOf(null)).toBeNull();
    expect(openNoteOf("A.")).toBeNull();
  });

  it("the client passes the open answer's note through", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ editorUrl: EDITOR, note: REACT190 }), { status: 200 }));
    const api = createLauncherApi("", fetchImpl as unknown as typeof fetch);
    expect(await api.open("/work/vite-react190")).toEqual({ editorUrl: EDITOR, note: REACT190 });
  });
});
