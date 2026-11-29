// The new editor's shell (#312, master doc › E00 and C03), mounted by its host on a fake API: the canvas and the two
// top islands. The project island shows the mark, the project, whether the app runs and the step counter, which opens
// History (newest first, undone steps marked); the mark opens the main menu with the way back to the classic editor.
// The people island shows who is here, Share and Send to dev with the number of changes ready. One popover at a time;
// Escape closes it and gives focus back to its button.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createDocStore, createSessionStore, createViewStore, Editor } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi, SessionInfo } from "../api.js";
import type { PresenceRoom, PresenceState } from "../app/usePresence.js";
import type { WorkspaceDoc } from "../canvasModel.js";
import { docOf, EditorHost, peopleOf, stepsOf } from "./EditorHost.js";
import { NEW_EDITOR_KEY } from "./flag.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const SESSION: SessionInfo = {
  id: "s1",
  name: "Overdue louder",
  cur: 2,
  steps: [
    { n: 0, kind: "start" },
    { n: 1, kind: "prompt", prompt: "Make overdue louder", route: "/invoices" },
    { n: 2, kind: "manual", summary: "Padding 12 → 16" },
    { n: 3, kind: "prompt", prompt: "Bigger header" },
  ],
} as SessionInfo;

function fakeApi(session: SessionInfo | null = SESSION): InspaApi {
  return {
    getConfig: vi.fn(async () => ({ appUrl: "http://localhost:5173", project: "Ledgerly" })),
    getSession: vi.fn(async () => session),
  } as unknown as InspaApi;
}

const EMPTY_PRESENCE: PresenceState = { peers: [], you: null, off: null, room: null, moved: new Map(), idleMs: 10_000 };

function fakeRoom(state: PresenceState = EMPTY_PRESENCE): PresenceRoom {
  return { subscribe: () => () => undefined, get: () => state, where: () => undefined, pointer: () => undefined } as unknown as PresenceRoom;
}

const PRESENCE: PresenceState = {
  ...EMPTY_PRESENCE,
  you: { id: "me", name: "Ana Lima", color: "#000" },
  peers: [
    { id: "p1", name: "Maya Chen", color: "#111", cursor: null },
    { id: "p2", name: "Ben Howard", color: "#222", cursor: null },
  ],
};

function mount(opts: { api?: InspaApi; room?: PresenceRoom; go?: (url: string) => void } = {}) {
  const store = createSessionStore();
  const go = opts.go ?? vi.fn();
  render(<EditorHost api={opts.api ?? fakeApi()} room={opts.room ?? fakeRoom()} go={go} store={store} search="?editor=2" />);
  return { store, go };
}

describe("new editor shell (#312)", () => {
  it("is the whole window: one canvas under two islands, and nothing of the classic shell", async () => {
    mount();
    const editor = screen.getByTestId("editor");
    expect(within(editor).getByRole("region", { name: "Canvas" })).toBeTruthy();
    const project = screen.getByRole("group", { name: "Project" });
    const people = screen.getByRole("group", { name: "People" });
    expect(project.className).toContain("e-isl");
    expect(project.className).toContain("e-tl");
    expect(people.className).toContain("e-isl");
    expect(people.className).toContain("e-tr");
    expect(document.querySelector(".ip-topbar, .ip-left, .ip-right, .ip-home")).toBeNull();
  });

  it("project island: mark, project name, running state and the step counter, from the API", async () => {
    mount();
    const island = screen.getByTestId("project-island");
    expect(within(island).getByRole("button", { name: "inspa menu" })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("editor-project").textContent).toBe("Ledgerly"));
    await waitFor(() => expect(screen.getByTestId("editor-app-state").textContent).toBe("Running"));
    await waitFor(() => expect(screen.getByTestId("editor-steps").getAttribute("aria-label")).toBe("History, 2 steps"));
    expect(screen.getByTestId("editor-app-state").getAttribute("data-state")).toBe("running");
  });

  it("no app: the running state says so", async () => {
    const api = { getConfig: vi.fn(async () => Promise.reject(new Error("no config"))), getSession: vi.fn(async () => null) } as unknown as InspaApi;
    mount({ api });
    await waitFor(() => expect(screen.getByTestId("editor-app-state").textContent).toBe("No app"));
    expect(screen.getByTestId("editor-steps").getAttribute("aria-label")).toBe("History, no steps");
    expect(screen.getByTestId("editor-project").textContent).toBe("This project");
  });

  it("the step counter opens History: newest first, the current step marked, undone steps after it", async () => {
    mount();
    const counter = await screen.findByRole("button", { name: "History, 2 steps" });
    fireEvent.click(counter);
    const history = screen.getByRole("dialog", { name: "History" });
    expect(counter.getAttribute("aria-expanded")).toBe("true");
    expect(within(history).getByTestId("editor-history-count").textContent).toBe("2 steps · 1 undone");
    const rows = within(history).getAllByTestId("editor-step");
    expect(rows.map((r) => r.querySelector(".ed-step-label")?.textContent)).toEqual(["Bigger header", "Padding 12 → 16", "Make overdue louder"]);
    expect(rows[0]!.hasAttribute("data-undone")).toBe(true);
    expect(rows[0]!.textContent).toContain("undone");
    expect(rows[1]!.getAttribute("aria-current")).toBe("step");
    expect(rows[2]!.hasAttribute("data-undone")).toBe(false);
    // Again closes it.
    fireEvent.click(counter);
    expect(screen.queryByRole("dialog", { name: "History" })).toBeNull();
  });

  it("History with no steps says what it will hold", async () => {
    mount({ api: fakeApi(null) });
    fireEvent.click(screen.getByTestId("editor-steps"));
    expect(screen.getByTestId("editor-history-empty").textContent).toMatch(/Every change/);
  });

  it("one popover at a time; Escape closes it and focus goes back to its button; a press on the canvas closes it", async () => {
    mount();
    fireEvent.click(screen.getByTestId("editor-mark"));
    expect(screen.getByRole("menu", { name: "inspa menu" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("editor-steps"));
    expect(screen.queryByRole("menu", { name: "inspa menu" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "History" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "History" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("editor-steps"));
    fireEvent.click(screen.getByTestId("editor-mark"));
    fireEvent.pointerDown(screen.getByTestId("editor-canvas"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("the main menu goes back to the classic editor: the setting is turned off and the page leaves ?editor=", async () => {
    const go = vi.fn();
    mount({ go });
    fireEvent.click(screen.getByTestId("editor-mark"));
    const classic = screen.getByRole("menuitem", { name: "Use the classic editor" });
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: /^Home/ }));
    fireEvent.click(classic);
    expect(localStorage.getItem(NEW_EDITOR_KEY)).toBe("1");
    expect(go).toHaveBeenCalledTimes(1);
    expect(String(go.mock.calls[0]![0])).not.toContain("editor=");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("people island: you and everyone here, Share, and Send to dev with the changes ready", async () => {
    mount({ room: fakeRoom(PRESENCE) });
    const island = screen.getByTestId("people-island");
    const avatars = within(island).getByRole("group", { name: "3 people here" });
    expect(
      within(avatars)
        .getAllByTestId("editor-avatar")
        .map((a) => a.textContent),
    ).toEqual(["AL", "MC", "BH"]);
    expect(within(avatars).getByRole("button", { name: "Ana Lima (you)" }).getAttribute("data-person")).toBe("1");
    expect(within(island).getByRole("button", { name: "Share" })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("editor-handoff").textContent).toBe("Send to dev2"));
  });

  it("alone and before any change: no avatars, Send to dev has no count", async () => {
    mount({ api: fakeApi(null) });
    expect(screen.queryByTestId("editor-people")).toBeNull();
    expect(screen.getByTestId("editor-handoff").textContent).toBe("Send to dev");
    expect(screen.getByTestId("editor-handoff").getAttribute("aria-disabled")).toBe("true");
  });

  it("reads the session again on a timer, so a new step shows without a reload", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let session: SessionInfo = { ...SESSION, cur: 1, steps: SESSION.steps.slice(0, 2) };
      const api = { getConfig: vi.fn(async () => ({ appUrl: "http://localhost:5173" })), getSession: vi.fn(async () => session) } as unknown as InspaApi;
      mount({ api });
      await waitFor(() => expect(screen.getByTestId("editor-steps").getAttribute("aria-label")).toBe("History, 1 step"));
      session = SESSION;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3100);
      });
      await waitFor(() => expect(screen.getByTestId("editor-steps").getAttribute("aria-label")).toBe("History, 2 steps"));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("host mapping", () => {
  it("steps leave out the session's start and keep the route; Send to dev counts the steps the files are at", () => {
    const m = stepsOf(SESSION);
    expect(m.steps.map((s) => s.n)).toEqual([1, 2, 3]);
    expect(m.steps[0]).toEqual({ n: 1, label: "Make overdue louder", route: "/invoices" });
    expect(m.cur).toBe(2);
    expect(m.session).toBe("Overdue louder");
    expect(m.handoff).toEqual({ ready: 2, available: true });
    expect(stepsOf(null)).toEqual({ steps: [], cur: 0, session: null, handoff: { ready: 0, available: false } });
  });

  it("people: you first, then the others", () => {
    expect(peopleOf(PRESENCE)).toEqual({
      you: { id: "me", name: "Ana Lima" },
      people: [
        { id: "p1", name: "Maya Chen" },
        { id: "p2", name: "Ben Howard" },
      ],
    });
    expect(peopleOf(EMPTY_PRESENCE)).toEqual({ you: null, people: [] });
  });
});

// #312, part 2: free frames on the infinite canvas, joined by flow arrows, and no screen groups.
const WORKSPACE: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800, label: "Dashboard" },
    { id: "s2", route: "/invoices", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800 },
    { id: "s3", route: "/customers", viewport: "desktop", x: 0, y: 1000, w: 1280, h: 800 },
    { id: "s4", route: "/invoices/1", viewport: "desktop", x: 2800, y: 0, w: 1280, h: 800 },
  ],
  sections: [{ id: "g1", name: "Billing flow", x: -80, y: -80, w: 4300, h: 1000, screens: ["s1", "s2", "s4"] }],
  flows: [{ id: "flow1", name: "Pay", screens: ["s2", "s4"] }],
  scratch: [{ id: "d1", kind: "draft", x: 1400, y: 1000, w: 600, h: 400, name: "Empty state idea", blocks: [] }],
};

function canvasApi(ws: WorkspaceDoc = WORKSPACE): InspaApi {
  return { ...fakeApi(), getWorkspace: vi.fn(async () => ({ workspace: ws })) } as unknown as InspaApi;
}

describe("canvas frames (#312, part 2)", () => {
  it("docOf: one free frame per screen in flow order, an arrow per flow step, drafts as frames, and no sections", () => {
    const { frames, arrows } = docOf(WORKSPACE, "http://localhost:5173/");
    expect(frames.map((f) => f.id)).toEqual(["s2", "s4", "s1", "s3", "d1"]);
    expect(frames[0]).toEqual({ id: "s2", name: "/invoices", route: "/invoices", x: 1400, y: 0, w: 1280, h: 800, src: "http://localhost:5173/invoices" });
    expect(frames.find((f) => f.id === "s1")!.name).toBe("Dashboard");
    expect(frames.at(-1)).toMatchObject({ id: "d1", name: "Empty state idea", draft: true, src: null, route: "" });
    expect(arrows).toEqual([{ from: "s2", to: "s4" }]);
    expect(JSON.stringify({ frames, arrows })).not.toContain("Billing flow");
    expect(docOf(WORKSPACE, null).frames.every((f) => f.src === null)).toBe(true);
  });

  it("draws each frame with its header (name and route), the flow arrows, and no section on the canvas", async () => {
    mount({ api: canvasApi() });
    await waitFor(() => expect(screen.getAllByTestId("editor-frame")).toHaveLength(5));
    const headers = screen.getAllByTestId("editor-frame-header").map((h) => h.textContent);
    // jsdom has no window size, so the canvas fits at its smallest zoom: under 15% the header shows the name only (FR-2).
    expect(headers).toEqual(["/invoices", "/invoices/1", "Dashboard", "/customers", "Empty state ideaDraft"]);
    const frame = screen.getByRole("group", { name: "Dashboard, /" });
    // jsdom's window is 0 × 0, so fit goes to the smallest zoom: every frame is a block with its name (SH-3; the live
    // frames are in EditorLod.test.tsx).
    expect(frame.querySelector("[data-testid=editor-frame-block]")?.textContent).toBe("Dashboard");
    expect(screen.getByRole("group", { name: "Empty state idea, draft" }).querySelector("iframe")).toBeNull();
    const flows = screen.getAllByTestId("editor-flow");
    expect(flows.map((a) => `${a.dataset.from}>${a.dataset.to}`)).toEqual(["s2>s4"]);
    expect(document.body.textContent).not.toContain("Billing flow");
  });

  it("fits the frames when they arrive, and the zoom island says the zoom", async () => {
    const view = createViewStore({ reducedMotion: false });
    const doc = createDocStore();
    render(<Editor session={createSessionStore()} doc={doc} view={view} />);
    expect(screen.getByTestId("editor-zoom-pct").textContent).toBe("100%");
    act(() => doc.getState().mirror({ loaded: true, frames: docOf(WORKSPACE, null).frames }));
    expect(view.getState().placed).toBe(true);
    // jsdom has no layout (a 0 × 0 window), so fit goes to the smallest zoom; what matters here is that it ran once.
    expect(screen.getByTestId("editor-zoom-pct").textContent).toBe(`${Math.round(view.getState().camera.zoom * 100)}%`);
  });

  it("a press on a frame selects it; a press on the empty canvas or Escape clears it", async () => {
    mount({ api: canvasApi() });
    const frame = await screen.findByRole("group", { name: "Dashboard, /" });
    fireEvent.pointerDown(frame, { button: 0, pointerId: 1 });
    expect(frame.hasAttribute("data-selected")).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(frame.hasAttribute("data-selected")).toBe(false);
    fireEvent.pointerDown(frame, { button: 0, pointerId: 1 });
    expect(frame.hasAttribute("data-selected")).toBe(true);
    const canvas = screen.getByTestId("editor-canvas");
    fireEvent.pointerDown(canvas, { button: 0, pointerId: 2, clientX: 5, clientY: 5 });
    fireEvent.pointerUp(canvas, { button: 0, pointerId: 2, clientX: 5, clientY: 5 });
    expect(frame.hasAttribute("data-selected")).toBe(false);
  });

  it("an empty layout says there are no screens yet", async () => {
    mount({ api: canvasApi({ schemaVersion: 2, screens: [] }) });
    await waitFor(() => expect(screen.getByTestId("editor-canvas-empty")).toBeTruthy());
  });
});

describe("inspector (#545)", () => {
  it("reads the project's breakpoints once for the scope chip; a refusal leaves the chip on its default screens", async () => {
    const getBreakpoints = vi.fn(async () => ({ breakpoints: [{ width: 900, query: "min-width" as const, file: "src/app.css" }], rule: null }));
    mount({ api: { ...canvasApi(), getBreakpoints } as unknown as InspaApi });
    await waitFor(() => expect(getBreakpoints).toHaveBeenCalledWith(""));
    expect(getBreakpoints).toHaveBeenCalledTimes(1);
    cleanup();
    const refused = vi.fn(async () => Promise.reject(new Error("409")));
    mount({ api: { ...canvasApi(), getBreakpoints: refused } as unknown as InspaApi });
    await waitFor(() => expect(refused).toHaveBeenCalled());
    // A press on a frame opens the inspector on the Frame (no scope chip there), with nothing thrown.
    const frame = await screen.findByRole("group", { name: "Dashboard, /" });
    fireEvent.pointerDown(frame, { button: 0, pointerId: 1 });
    expect(screen.getByTestId("editor-inspector").dataset.context).toBe("frame");
  });
});
