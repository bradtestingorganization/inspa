// Recent projects in the new editor (#1087, master doc › E07 SH-9, C02 Home): the host fills the project popover's
// Switch to from the launcher's recent projects (`GET /api/home/recents`), leaving out the open project and folders
// that are gone. Picking one sends this tab to the launcher with `?open=<its folder>`, which opens it fresh; Open a
// folder with no desktop dialog lands on the launcher's folder field. A daemon without the route lists none.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createSessionStore } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi } from "../api.js";
import type { PresenceRoom, PresenceState } from "../app/usePresence.js";
import { EditorHost } from "./EditorHost.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const EMPTY_PRESENCE: PresenceState = { peers: [], you: null, off: null, room: null, moved: new Map(), idleMs: 10_000 };
const room = { subscribe: () => () => undefined, get: () => EMPTY_PRESENCE, where: () => undefined, pointer: () => undefined } as unknown as PresenceRoom;
const LAUNCHER = "http://127.0.0.1:4100/";

const api = {
  getConfig: vi.fn(async () => ({ appUrl: "http://localhost:5173", project: "Ledgerly", root: "/work/ledgerly" })),
  getSession: vi.fn(async () => null),
} as unknown as InspaApi;

/** The daemon: `/api/home/recents` answers `recents` (or 404 when null), `/api/launcher` the launcher's address. */
function stubDaemon(recents: object[] | null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/home/recents") return recents ? Response.json({ projects: recents }) : Response.json({ error: "not found" }, { status: 404 });
      if (path === "/api/launcher") return Response.json({ url: LAUNCHER });
      return Response.json({}, { status: 404 });
    }),
  );
}

function mount() {
  const go = vi.fn();
  const store = createSessionStore();
  render(<EditorHost api={api} room={room} go={go} store={store} search="?editor=2" />);
  return { go, store };
}

async function openProject() {
  await waitFor(() => expect(screen.getByTestId("editor-project").textContent).toContain("Ledgerly"));
  fireEvent.click(screen.getByTestId("editor-project"));
  fireEvent.click(screen.getByTestId("project-menu-open"));
  return screen.getByTestId("editor-project-pop");
}

const RECENTS = [
  { path: "/work/ledgerly", name: "ledgerly", framework: "vite", lastOpened: "2026-12-11T05:00:00Z", missing: false },
  { path: "/work/acme console", name: "acme console", framework: "next", lastOpened: "2026-12-10T05:00:00Z", missing: false },
  { path: "/work/gone", name: "gone", framework: "vite", lastOpened: "2026-12-09T05:00:00Z", missing: true },
];

describe("recent projects in the project popover (#1087)", () => {
  it("lists the launcher's recent projects, without the open one or folders that are gone", async () => {
    stubDaemon(RECENTS);
    const { store } = mount();
    await waitFor(() => expect(store.getState().recent).toEqual([{ id: "/work/acme console", name: "acme console", kind: "Next.js" }]));
    const pop = await openProject();
    expect(within(pop).getByRole("button", { name: /acme console/ })).toBeTruthy();
    expect(within(pop).queryByText("gone")).toBeNull();
    expect(within(pop).queryByText("No other projects yet.")).toBeNull();
  });

  it("picking one opens its folder through the launcher (?open=)", async () => {
    stubDaemon(RECENTS);
    const { go, store } = mount();
    await waitFor(() => expect(store.getState().recent.length).toBe(1));
    const pop = await openProject();
    fireEvent.click(within(pop).getByRole("button", { name: /acme console/ }));
    await waitFor(() => expect(go).toHaveBeenCalledTimes(1));
    const to = new URL(go.mock.calls[0]![0] as string);
    expect(to.origin + to.pathname).toBe(LAUNCHER);
    expect(to.searchParams.get("open")).toBe("/work/acme console");
  });

  it("Open a folder in a browser (no desktop dialog) lands on the launcher's folder field", async () => {
    stubDaemon(RECENTS);
    const { go } = mount();
    const pop = await openProject();
    fireEvent.click(within(pop).getByRole("button", { name: "Open a folder" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith(`${LAUNCHER}?focus=open`));
  });

  it("a daemon without the route: No other projects yet", async () => {
    stubDaemon(null);
    const { store } = mount();
    const pop = await openProject();
    await waitFor(() => expect(within(pop).getByText("No other projects yet.")).toBeTruthy());
    expect(store.getState().recent).toEqual([]);
  });
});
