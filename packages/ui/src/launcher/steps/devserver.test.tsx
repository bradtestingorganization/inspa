// Leaving the "Starting your app" step (#1570): the shell's Cancel stops a start the step asked for, and
// nothing else. Against a fake launcher API whose app never finishes starting.
import { cleanup, fireEvent, render, screen as page, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LauncherApi } from "../api.js";
import { useLauncher } from "../context.js";
import type { DevServerView } from "../DevServerCard.js";
import { Launcher } from "../Launcher.js";
import { screen as devScreen } from "../screens/devserver/index.js";
import { step as devStep } from "./devserver.js";

afterEach(cleanup);

const PATH = "/work/invoices";
const CANCEL = `POST /api/launcher/devserver/cancel ${JSON.stringify({ path: PATH })}`;

/** A launcher server with one project. A start stays "starting" unless `starts` says otherwise. */
function fakeServer(initial: Partial<DevServerView> = {}, opts: { starts?: DevServerView["state"]; session?: Promise<void> } = {}) {
  const server = {
    view: { path: PATH, state: "stopped", url: null, reason: null, fix: null, editorUrl: null, ...initial } as DevServerView,
    /** False once a cancel forgot the project: the home lists nothing for it. */
    known: initial.state !== undefined && initial.state !== "stopped",
    calls: [] as string[],
    api: null as unknown as LauncherApi,
  };
  server.api = {
    get: vi.fn(async (route: string) => (route.includes("?path=") ? server.view : { servers: server.known ? [server.view] : [] })),
    post: vi.fn(async (route: string, body: unknown) => {
      server.calls.push(`POST ${route} ${JSON.stringify(body)}`);
      const action = route.split("/").pop();
      if (action === "start" || action === "restart") {
        server.known = true;
        server.view = { ...server.view, state: opts.starts ?? "starting", url: "http://localhost:5199/", reason: null, fix: null };
      }
      if (action === "cancel" && !server.view.editorUrl) {
        server.known = false;
        server.view = { ...server.view, state: "stopped" };
      }
      if (action === "session") {
        await opts.session;
        server.view = { ...server.view, editorUrl: "http://127.0.0.1:4555/" };
        return { editorUrl: "http://127.0.0.1:4555/", server: server.view };
      }
      return server.view;
    }),
    open: vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4555/" })),
  } as unknown as LauncherApi;
  return server;
}

function openProject(api: LauncherApi, navigate = vi.fn()) {
  render(
    <StrictMode>
      <Launcher api={api} navigate={navigate} pickFolder={null} steps={[devStep]} screens={[{ id: "folder", Component: FolderField }, devScreen]} />
    </StrictMode>,
  );
  fireEvent.click(page.getByRole("button", { name: "Open the project" }));
  return navigate;
}

function FolderField() {
  const { open } = useLauncher();
  return (
    <button type="button" onClick={() => open(PATH)}>
      Open the project
    </button>
  );
}

const posted = (server: { calls: string[] }, action: string) => server.calls.filter((c) => c.startsWith(`POST /api/launcher/devserver/${action} `)).length;
const stepStatus = () => page.getByTestId("launcher-setup").querySelector('[data-testid="devserver-status"]')?.textContent;

describe("leaving the Starting your app step (#1570)", () => {
  it("Cancel while the app is starting stops it, and the home shows no card for it", async () => {
    const server = fakeServer();
    openProject(server.api);
    await waitFor(() => expect(stepStatus()).toBe("Starting your app…"));
    expect(posted(server, "start")).toBe(1);
    expect(posted(server, "cancel")).toBe(0); // strict mode's extra mount cancelled nothing

    fireEvent.click(page.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(server.calls).toContain(CANCEL));
    // The stop is sent after the start it undoes.
    expect(server.calls.indexOf(CANCEL)).toBeGreaterThan(server.calls.findIndex((c) => c.startsWith("POST /api/launcher/devserver/start ")));
    expect(page.queryByTestId("launcher-setup")).toBeNull();
    await waitFor(() => expect(page.queryByTestId("devserver-card")).toBeNull());
    expect(document.body.textContent).not.toContain("Starting your app…");
    expect(posted(server, "cancel")).toBe(1);
  });

  it("Cancel does not stop an app that was already starting or running when the step opened", async () => {
    for (const state of ["starting", "crashed"] as const) {
      const server = fakeServer({ state, url: "http://localhost:5199/", reason: state === "crashed" ? "Port 5199 is already in use by another program." : null });
      openProject(server.api);
      await waitFor(() => expect(page.getByTestId("launcher-setup").querySelector('[data-testid="devserver-card"]')?.getAttribute("data-state")).toBe(state));
      fireEvent.click(page.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(page.queryByTestId("launcher-setup")).toBeNull());
      await new Promise((r) => setTimeout(r, 20));
      expect(server.calls).toEqual([]);
      cleanup();
    }
  });

  it("Cancel after Restart on the step's card stops that start", async () => {
    const server = fakeServer({ state: "crashed", url: "http://localhost:5199/", reason: "Port 5199 is already in use by another program." });
    openProject(server.api);
    fireEvent.click(await page.findByRole("button", { name: "Restart" }));
    await waitFor(() => expect(stepStatus()).toBe("Starting your app…"));
    fireEvent.click(page.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(server.calls).toContain(CANCEL));
  });

  it("does not stop the app once its editor is open", async () => {
    const server = fakeServer({}, { starts: "running" });
    const navigate = openProject(server.api);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4555/"));
    await new Promise((r) => setTimeout(r, 20));
    expect(posted(server, "session")).toBe(1);
    expect(posted(server, "cancel")).toBe(0);
  });
});
