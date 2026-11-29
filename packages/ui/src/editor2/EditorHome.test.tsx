// Home in the new editor (#586, master doc › C02 Home, E12 SF-1): the mark menu's Home and ⌘⇧H open Home as a Full
// sheet; creating a folder and dropping a design on it files it, and the filing survives a reload (a fresh mount
// against the same host); folders never show a context count; a pasted link added as context on a project goes out
// through addContext and the project shows Context · 1; no git words; the people island says Send to dev.
// The host here is a fake with #595's /api/home/folders semantics: the daemon doesn't register that route yet (#314).
import { Editor, createSessionStore, createViewStore, type EditorCommands, type HomeFolderListing, type HomeInfo, type HomeItem } from "@inspa/editor";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const HOUR = 3_600_000;
const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR).toISOString();

/** A host that keeps Home's folders like home-folders.json does: one folder per item, counts from the items. */
function fakeHost() {
  const folders: Array<{ id: string; name: string; createdAt: string }> = [];
  const filed = new Map<string, { folder: string; item: HomeItem }>();
  const context: Record<string, number> = { ledgerly: 0 };
  const added: Array<{ project: string; input: unknown }> = [];
  const key = (i: HomeItem) => `${i.kind}:${i.project}:${i.kind === "design" ? i.design : i.draft}`;
  const listing = (): HomeFolderListing => {
    const items: HomeFolderListing["items"] = {};
    for (const { folder, item } of filed.values()) (items[folder] ??= []).push(item);
    return { folders: folders.map((f) => ({ ...f, count: items[f.id]?.length ?? 0 })), items };
  };
  const commands: EditorCommands = {
    loadHome: async (): Promise<HomeInfo> => ({
      ...listing(),
      projects: [
        {
          id: "ledgerly",
          name: "Ledgerly",
          detail: "localhost:5173 · Vite + React",
          context: context.ledgerly ?? 0,
          designs: [
            { id: "invoices-polish", name: "Invoices polish", detail: "12 steps", lastOpened: at(2) },
            { id: "overdue-states", name: "Overdue states explore", lastOpened: at(26) },
          ],
        },
      ],
      drafts: [{ project: "drafts", id: "payment-reminder", name: "Payment reminder email", detail: "1 frame", lastOpened: at(72) }],
    }),
    createFolder: async (name) => {
      folders.push({ id: `f${folders.length + 1}`, name, createdAt: new Date().toISOString() });
      return listing();
    },
    renameFolder: async (id, name) => {
      const f = folders.find((x) => x.id === id);
      if (f) f.name = name;
      return listing();
    },
    fileItem: async (item, folder) => {
      if (folder) filed.set(key(item), { folder, item });
      else filed.delete(key(item));
      return listing();
    },
    addContext: async (project, input) => {
      added.push({ project, input });
      context[project] = (context[project] ?? 0) + 1;
      return { count: context[project]! };
    },
  };
  return { commands, added };
}

function mount(commands: EditorCommands) {
  const session = createSessionStore({ project: "Ledgerly", app: { state: "running", url: "http://localhost:5173" } });
  const view = createViewStore({ reducedMotion: true });
  const r = render(<Editor session={session} view={view} commands={commands} />);
  return { view, unmount: r.unmount };
}

async function openHome() {
  fireEvent.click(screen.getByTestId("editor-mark"));
  fireEvent.click(screen.getByTestId("editor-menu-home"));
  const sheet = screen.getByTestId("editor-home");
  await screen.findByText("Invoices polish");
  return sheet;
}

/** jsdom has no DataTransfer: a minimal one, enough for the drag events. */
function dataTransfer() {
  const data = new Map<string, string>();
  return { setData: (t: string, v: string) => data.set(t, v), getData: (t: string) => data.get(t) ?? "", types: [] as string[], files: [] as File[] };
}

const GIT = /\b(PR|pull request|branch|branches|commit|push|pull|merge|rebase|diff)\b/i;

describe("Home sheet (C02, SF-1 Full)", () => {
  it("the mark menu's Home opens Home as a Full sheet; Esc closes it", async () => {
    const { commands } = fakeHost();
    mount(commands);
    const sheet = await openHome();
    expect(sheet.getAttribute("role")).toBe("dialog");
    expect(sheet.className).toContain("e-sheet--full");
    // Search comes first, so the sheet's focus lands on it.
    expect(document.activeElement).toBe(screen.getByTestId("editor-home-search"));
    // Recent, last opened first.
    const items = within(screen.getByTestId("editor-home-items")).getAllByRole("button");
    expect(items.map((b) => b.querySelector("b")?.textContent)).toEqual(["Invoices polish", "Overdue states explore", "Payment reminder email"]);
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: "Escape", code: "Escape", bubbles: true });
    });
    expect(screen.queryByTestId("editor-home")).toBeNull();
  });

  it("⌘⇧H opens Home", async () => {
    const { commands } = fakeHost();
    mount(commands);
    act(() => {
      fireEvent.keyDown(document.body, { code: "KeyH", key: "H", metaKey: true, shiftKey: true, bubbles: true });
    });
    expect(screen.getByTestId("editor-home")).toBeTruthy();
  });

  it("a new folder, a design dropped on it: filed, and still filed after a reload; folders never show context", async () => {
    const host = fakeHost();
    const first = mount(host.commands);
    await openHome();
    fireEvent.click(screen.getByTestId("editor-home-new-folder"));
    const name = screen.getByTestId("editor-home-folder-name");
    fireEvent.change(name, { target: { value: "Billing redesign" } });
    fireEvent.keyDown(name, { key: "Enter", code: "Enter" });
    const folder = await screen.findByTestId("editor-home-folder-f1");
    expect(folder.textContent).toContain("Billing redesign");
    expect(folder.textContent).toContain("0");

    // Back to Recent, then drag Invoices polish onto the folder.
    fireEvent.click(screen.getByText("Recent", { selector: ".ed-home-nav .ed-home-row-t" }));
    const card = screen.getByTestId("editor-home-item-design:ledgerly:invoices-polish");
    const dt = dataTransfer();
    fireEvent.dragStart(card, { dataTransfer: dt });
    fireEvent.dragOver(folder, { dataTransfer: dt });
    fireEvent.drop(folder, { dataTransfer: dt });
    await waitFor(() => expect(within(screen.getByTestId("editor-home-folder-f1")).getByText("1")).toBeTruthy());
    expect(within(screen.getByTestId("editor-home-folder-unfiled")).getByText("2")).toBeTruthy();

    // Reload: a fresh editor against the same host still has it in the folder.
    first.unmount();
    mount(host.commands);
    await openHome();
    const again = await screen.findByTestId("editor-home-folder-f1");
    await waitFor(() => expect(within(again).getByText("1")).toBeTruthy());
    fireEvent.click(within(again).getByText("Billing redesign"));
    const shown = within(screen.getByTestId("editor-home-items")).getAllByRole("button");
    expect(shown.map((b) => b.querySelector("b")?.textContent)).toEqual(["Invoices polish"]);
    // Folders only group things: no context count in any folder row, nor on a folder's page.
    expect(screen.getByTestId("editor-home-folders").textContent).not.toMatch(/Context/);
    expect(screen.queryByTestId("editor-home-context-count")).toBeNull();
  });

  it("renames a folder; Esc in the name field keeps the sheet open", async () => {
    const host = fakeHost();
    await host.commands.createFolder!("Onboarding");
    mount(host.commands);
    await openHome();
    fireEvent.click(await screen.findByTestId("editor-home-rename-f1"));
    const name = screen.getByTestId("editor-home-folder-name");
    act(() => {
      fireEvent.keyDown(name, { key: "Escape", code: "Escape", bubbles: true });
    });
    expect(screen.getByTestId("editor-home")).toBeTruthy();
    fireEvent.click(screen.getByTestId("editor-home-rename-f1"));
    fireEvent.change(screen.getByTestId("editor-home-folder-name"), { target: { value: "Signup" } });
    fireEvent.keyDown(screen.getByTestId("editor-home-folder-name"), { key: "Enter", code: "Enter" });
    await waitFor(() => expect(screen.getByTestId("editor-home-folder-f1").textContent).toContain("Signup"));
  });

  it("a pasted link added as context on a project: addContext gets it, and the project shows Context · 1", async () => {
    const host = fakeHost();
    mount(host.commands);
    await openHome();
    fireEvent.click(screen.getByTestId("editor-home-project-ledgerly"));
    expect(screen.getByTestId("editor-home-context-count").textContent).toBe("Context · 0");
    const add = screen.getByTestId("editor-home-add-context");
    expect(add.textContent).toContain("Saved to Ledgerly");
    fireEvent.click(screen.getByTestId("editor-home-context-link"));
    fireEvent.change(screen.getByTestId("editor-home-context-url"), { target: { value: "https://example.com/brief/q3" } });
    fireEvent.click(screen.getByTestId("editor-home-context-add"));
    await waitFor(() => expect(screen.getByTestId("editor-home-context-count").textContent).toBe("Context · 1"));
    expect(host.added).toEqual([{ project: "ledgerly", input: { kind: "link", name: "example.com-brief-q3", url: "https://example.com/brief/q3" } }]);
  });

  it("search narrows Recent; ⌘P focuses search", async () => {
    const { commands } = fakeHost();
    mount(commands);
    await openHome();
    fireEvent.click(screen.getByTestId("editor-home-start-blank"));
    act(() => {
      fireEvent.keyDown(document.body, { code: "KeyP", key: "p", metaKey: true, bubbles: true });
    });
    expect(document.activeElement).toBe(screen.getByTestId("editor-home-search"));
    fireEvent.change(screen.getByTestId("editor-home-search"), { target: { value: "payment" } });
    const shown = within(screen.getByTestId("editor-home-items")).getAllByRole("button");
    expect(shown.map((b) => b.querySelector("b")?.textContent)).toEqual(["Payment reminder email"]);
  });

  it("Start something new and opening an item go out as commands", async () => {
    const host = fakeHost();
    const startNew = vi.fn();
    const openItem = vi.fn();
    mount({ ...host.commands, startNew, openItem });
    await openHome();
    fireEvent.click(screen.getByTestId("editor-home-start-prompt"));
    expect(startNew).toHaveBeenCalledWith("prompt");
    fireEvent.click(screen.getByTestId("editor-home-item-draft:drafts:payment-reminder"));
    expect(openItem).toHaveBeenCalledWith({ kind: "draft", project: "drafts", draft: "payment-reminder" });
  });

  it("no git words in Home, and the people island says Send to dev", async () => {
    const { commands } = fakeHost();
    mount(commands);
    const sheet = await openHome();
    fireEvent.click(screen.getByTestId("editor-home-project-ledgerly"));
    expect(sheet.textContent).not.toMatch(GIT);
    expect(screen.getByTestId("editor-handoff").textContent).toContain("Send to dev");
    expect(document.body.textContent).not.toMatch(/Hand off/);
  });

  it("a folder change the host refuses shows the reason", async () => {
    const host = fakeHost();
    mount({ ...host.commands, createFolder: () => Promise.reject(new Error("Home folders aren't available in this version yet.")) });
    await openHome();
    fireEvent.click(screen.getByTestId("editor-home-new-folder"));
    fireEvent.change(screen.getByTestId("editor-home-folder-name"), { target: { value: "Billing" } });
    fireEvent.keyDown(screen.getByTestId("editor-home-folder-name"), { key: "Enter", code: "Enter" });
    expect((await screen.findByRole("alert")).textContent).toBe("Home folders aren't available in this version yet.");
  });

  it("without a host, Home still opens and says it isn't wired", () => {
    mount({});
    fireEvent.click(screen.getByTestId("editor-mark"));
    fireEvent.click(screen.getByTestId("editor-menu-home"));
    expect(screen.getByTestId("editor-home").textContent).toContain("Not wired in this editor yet");
  });
});
