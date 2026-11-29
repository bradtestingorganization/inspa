// The top islands to E07 (#404, master doc › E07 Islands, SH-7 to SH-17), mounted in the editor with a session store:
// the mark winds while an agent works (fed through the host's `inspa:agent` bridge), ⌘\ hides both islands, ⇧H,
// ⌘⇧M and ⌘⇧↵ fire only when no text field has focus, the depth is remembered per project and Simple hides the
// session chip and the step count and says "Make it real", and each popover opens from its button.
import { Editor, createSessionStore, createViewStore, type EditorCommands, type SessionData } from "@inspa/editor";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import type { PresenceRoom, PresenceState } from "../app/usePresence.js";
import { AGENT_EVENT, EditorHost, hostOf } from "./EditorHost.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function mount(data: Partial<SessionData> = {}, commands: EditorCommands = {}) {
  const session = createSessionStore({ project: "Ledgerly", app: { state: "running", url: "http://localhost:5173" }, ...data });
  const view = createViewStore({ reducedMotion: false });
  render(<Editor session={session} view={view} commands={commands} />);
  return { session, view };
}

const key = (code: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
  act(() => {
    fireEvent.keyDown(target, { code, key: code, bubbles: true, ...init });
  });

describe("top islands (E07)", () => {
  it("the mark is ink at rest and winds while an agent works, through the host's inspa:agent bridge", async () => {
    const store = createSessionStore();
    const api = {
      getConfig: vi.fn(async () => ({ appUrl: "http://localhost:5173", project: "Ledgerly" })),
      getSession: vi.fn(async () => null),
    } as unknown as InspaApi;
    const empty: PresenceState = { peers: [], you: null, off: null, room: null, moved: new Map(), idleMs: 10_000 };
    const room = { subscribe: () => () => undefined, get: () => empty, where: () => undefined, pointer: () => undefined } as unknown as PresenceRoom;
    render(<EditorHost api={api} room={room} store={store} go={vi.fn()} search="?editor=2" />);
    const svg = () => screen.getByTestId("editor-mark").querySelector("svg")!;
    expect(svg().hasAttribute("data-working")).toBe(false);
    act(() => void window.dispatchEvent(new CustomEvent(AGENT_EVENT, { detail: "working" })));
    expect(svg().hasAttribute("data-working")).toBe(true);
    expect(screen.getByTestId("editor-mark").getAttribute("aria-label")).toBe("inspa menu: an agent is working");
    act(() => void window.dispatchEvent(new CustomEvent(AGENT_EVENT, { detail: "idle" })));
    expect(svg().hasAttribute("data-working")).toBe(false);
  });

  it("project island order: mark, name, status, divider, session, History", () => {
    mount({ session: "invoices-polish", cur: 12 });
    const island = screen.getByTestId("project-island");
    const ids = [...island.children].map((c) => c.getAttribute("data-testid") ?? c.className);
    expect(ids).toEqual(["editor-mark", "editor-project", "editor-app-state", "ed-div", "editor-session", "editor-steps"]);
    expect(screen.getByTestId("editor-steps-count").textContent).toBe("12");
    expect(screen.getByTestId("editor-session").textContent).toBe("invoices-polish");
  });

  it("⌘\\ hides both islands and brings them back", () => {
    const { view } = mount();
    key("Backslash", { ctrlKey: true });
    expect(view.getState().chromeHidden).toBe(true);
    expect(screen.getByTestId("project-island").hasAttribute("data-hidden")).toBe(true);
    expect(screen.getByTestId("people-island").hasAttribute("data-hidden")).toBe(true);
    key("Backslash", { metaKey: true });
    expect(screen.getByTestId("project-island").hasAttribute("data-hidden")).toBe(false);
  });

  it("⌘\\ hides the navigator and the open minimap too (E03 SH-5), and they take no input while hidden", () => {
    mount();
    key("KeyM", { key: "m" });
    const hidden = (id: string) => {
      const el = screen.getByTestId(id);
      return el.hasAttribute("data-hidden") && el.hasAttribute("inert");
    };
    expect(hidden("editor-navigator")).toBe(false);
    expect(hidden("editor-minimap")).toBe(false);
    key("Backslash", { ctrlKey: true });
    expect(hidden("editor-navigator")).toBe(true);
    expect(hidden("editor-minimap")).toBe(true);
    key("Backslash", { ctrlKey: true });
    expect(hidden("editor-navigator")).toBe(false);
    expect(hidden("editor-minimap")).toBe(false);
  });

  it("⇧H toggles History, but not while a text field has focus", () => {
    const { view } = mount();
    key("KeyH", { shiftKey: true });
    expect(view.getState().popover).toBe("history");
    key("KeyH", { shiftKey: true });
    expect(view.getState().popover).toBeNull();
    fireEvent.click(screen.getByTestId("editor-share"));
    const email = screen.getByTestId("editor-share-email");
    key("KeyH", { shiftKey: true }, email);
    expect(view.getState().popover).toBe("share");
  });

  it("a space typed in the Share email stays there: the canvas's Space pan leaves text fields alone", () => {
    mount();
    fireEvent.click(screen.getByTestId("editor-share"));
    const email = screen.getByTestId("editor-share-email");
    let kept = false;
    act(() => {
      kept = fireEvent.keyDown(email, { key: " ", code: "Space", bubbles: true });
    });
    expect(kept).toBe(true);
    expect(screen.getByTestId("editor-canvas").hasAttribute("data-space")).toBe(false);
  });

  it("⌘⇧M switches Simple and Pro, remembered per project; Simple hides the session chip and the count", () => {
    const { view } = mount({ session: "invoices-polish", cur: 3, handoff: { ready: 3, available: true } });
    key("KeyM", { ctrlKey: true, shiftKey: true });
    expect(view.getState().depth).toBe("simple");
    expect(localStorage.getItem("inspa.editor.depth:Ledgerly")).toBe("simple");
    expect(screen.queryByTestId("editor-session")).toBeNull();
    expect(screen.queryByTestId("editor-steps-count")).toBeNull();
    expect(screen.getByTestId("editor-app-state").textContent).toBe("Ready");
    expect(screen.getByTestId("editor-handoff").textContent).toBe("Make it real3");
    fireEvent.click(screen.getByTestId("editor-depth-pro"));
    expect(localStorage.getItem("inspa.editor.depth:Ledgerly")).toBe("pro");
    cleanup();
    localStorage.setItem("inspa.editor.depth:Ledgerly", "simple");
    const again = mount();
    expect(again.view.getState().depth).toBe("simple");
  });

  it("⌘⇧↵ hands off when something is ready; with nothing ready Send to dev is disabled and says why", () => {
    const handOff = vi.fn();
    const { session } = mount({ handoff: { ready: 0, available: true } }, { handOff });
    const btn = screen.getByTestId("editor-handoff");
    expect(btn.getAttribute("aria-disabled")).toBe("true");
    expect(btn.title).toMatch(/Nothing to send yet/);
    key("Enter", { ctrlKey: true, shiftKey: true });
    expect(handOff).not.toHaveBeenCalled();
    act(() => session.getState().mirror({ handoff: { ready: 3, available: true, behaviour: true } }));
    expect(screen.getByTestId("editor-handoff-behaviour")).toBeTruthy();
    key("Enter", { ctrlKey: true, shiftKey: true });
    expect(handOff).toHaveBeenCalledTimes(1);
  });

  it("presence: three avatars then +n; a working agent is the spark avatar", () => {
    mount({
      you: { id: "me", name: "Ana Lima" },
      people: [
        { id: "a", name: "Claude Code", agent: true, working: true },
        { id: "b", name: "Maya Chen", role: "Editor" },
        { id: "c", name: "Dev Patel" },
        { id: "d", name: "Ben Howard" },
      ],
    });
    const avatars = screen.getAllByTestId("editor-avatar");
    expect(avatars).toHaveLength(3);
    expect(avatars[1]!.hasAttribute("data-agent")).toBe(true);
    expect(screen.getByTestId("editor-people-more").textContent).toBe("+2");
  });

  it("each popover opens from its button; facts the session doesn't have say not found", () => {
    mount({
      session: "invoices-polish",
      facts: { framework: "Vite + React", styling: null, tokens: null, agent: null, devServer: "localhost:5173", screens: null },
    });
    fireEvent.click(screen.getByTestId("editor-project"));
    expect(screen.getByTestId("editor-facts").textContent).toContain("Vite + React");
    expect(screen.getByTestId("editor-facts").textContent).toContain("not found");
    fireEvent.click(screen.getByTestId("editor-app-state"));
    expect(screen.getByTestId("editor-status-pop")).toBeTruthy();
    fireEvent.click(screen.getByTestId("editor-session"));
    expect(screen.getByTestId("editor-session-pop")).toBeTruthy();
    fireEvent.click(screen.getByTestId("editor-share"));
    expect(screen.getByTestId("editor-share-pop")).toBeTruthy();
    fireEvent.click(screen.getByTestId("editor-mark"));
    expect(screen.getByRole("menu", { name: "inspa menu" }).textContent).toContain("Keyboard shortcuts");
  });

  it("the dev server fact is the app's host", () => {
    expect(hostOf("http://localhost:5173/")).toBe("localhost:5173");
    expect(hostOf("not a url")).toBe("not a url");
  });
});
