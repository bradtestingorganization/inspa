// The dev server card, its set-up step and its home section (#1480), against a fake launcher API.
import { cleanup, fireEvent, render, screen as page, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LauncherApi } from "./api.js";
import { DevServerCard, statusLine, toolchainLine, type DevServerView } from "./DevServerCard.js";
import { Launcher } from "./Launcher.js";
import { screen as devScreen } from "./screens/devserver/index.js";
import { screens } from "./screens/index.js";
import { step as devStep } from "./steps/devserver.js";
import { steps } from "./steps/index.js";
import { fakeSecret } from "../../test-secrets.js";

afterEach(cleanup);

const PATH = "/work/invoices";
const SECRET = `API_TOKEN=${fakeSecret("stripe-live")}`;

/** A launcher server with one project's dev server, driven by the test. */
function fakeServer(initial: Partial<DevServerView> = {}) {
  const server = {
    view: { path: PATH, state: "stopped", url: null, reason: null, fix: null, editorUrl: null, ...initial } as DevServerView,
    lines: ["> vite --port 5199", SECRET],
    calls: [] as string[],
    api: null as unknown as LauncherApi,
  };
  server.api = {
    get: vi.fn(async (route: string) => {
      server.calls.push(`GET ${route.split("?")[0]}`);
      if (route.startsWith("/api/launcher/devserver/logs")) {
        const after = Number(new URL(route, "http://x").searchParams.get("after"));
        return { lines: server.lines.slice(after), next: server.lines.length };
      }
      return route.includes("?path=") ? server.view : { servers: [server.view] };
    }),
    post: vi.fn(async (route: string) => {
      server.calls.push(`POST ${route}`);
      const action = route.split("/").pop();
      if (action === "start" || action === "restart") server.view = { ...server.view, state: "running", url: "http://localhost:5199/", reason: null, fix: null };
      if (action === "stop") server.view = { ...server.view, state: "stopped" };
      if (action === "session") {
        server.view = { ...server.view, editorUrl: "http://127.0.0.1:4555/" };
        return { editorUrl: "http://127.0.0.1:4555/", server: server.view };
      }
      return server.view;
    }),
    open: vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4555/" })),
  } as unknown as LauncherApi;
  return server;
}

const card = (api: LauncherApi) => render(<Launcher api={api} pickFolder={null} steps={[]} screens={[{ id: "card", Component: () => <DevServerCard path={PATH} /> }]} />);

describe("the dev server card", () => {
  it("says one status line for each state", () => {
    const base: DevServerView = { path: PATH, state: "stopped", url: null, reason: null, fix: null, editorUrl: null };
    expect(statusLine({ ...base, state: "running" })).toBe("Your app is running");
    expect(statusLine({ ...base, state: "starting" })).toBe("Starting your app…");
    expect(statusLine({ ...base, state: "crashed", reason: "Port 5173 is already in use by another program." })).toBe("Port 5173 is already in use by another program.");
  });

  it("starts, shows the URL, restarts and stops", async () => {
    const server = fakeServer();
    card(server.api);
    await waitFor(() => expect(page.getByTestId("devserver-status").textContent).toBe("Your app is stopped"));
    fireEvent.click(page.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(page.getByTestId("devserver-status").textContent).toBe("Your app is running"));
    expect(page.getByTestId("devserver-url").textContent).toBe("http://localhost:5199/");
    fireEvent.click(page.getByRole("button", { name: "Restart" }));
    await waitFor(() => expect(server.calls).toContain("POST /api/launcher/devserver/restart"));
    await waitFor(() => expect((page.getByRole("button", { name: "Stop" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(page.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(page.getByTestId("devserver-status").textContent).toBe("Your app is stopped"));
  });

  it("keeps the output behind Details: not fetched, not in the page, until asked for; then Copy", async () => {
    const server = fakeServer({ state: "running", url: "http://localhost:5199/" });
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    card(server.api);
    await waitFor(() => expect(page.getByTestId("devserver-status").textContent).toBe("Your app is running"));
    const details = page.getByRole("button", { name: "Details" });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    expect(page.queryByTestId("devserver-log")).toBeNull();
    expect(server.calls).not.toContain("GET /api/launcher/devserver/logs");
    expect(document.body.textContent).not.toContain(SECRET);

    fireEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(page.getByTestId("devserver-log").textContent).toContain(SECRET));
    fireEvent.click(page.getByRole("button", { name: "Copy" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(server.lines.join("\n")));

    fireEvent.click(details);
    expect(page.queryByTestId("devserver-log")).toBeNull();
  });

  it("turns red on a crash, with the reason as an alert, what to do, and Restart", async () => {
    const server = fakeServer({ state: "crashed", url: "http://localhost:5199/", reason: "Port 5199 is already in use by another program.", fix: "Quit the other program, then press Restart." });
    card(server.api);
    await waitFor(() => expect(page.getByRole("alert").textContent).toBe("Port 5199 is already in use by another program."));
    expect(page.getByTestId("devserver-card").getAttribute("data-state")).toBe("crashed");
    expect(page.getByText("Quit the other program, then press Restart.")).toBeTruthy();
    fireEvent.click(page.getByRole("button", { name: "Restart" }));
    await waitFor(() => expect(page.getByTestId("devserver-status").textContent).toBe("Your app is running"));
    expect(page.getByTestId("devserver-card").getAttribute("data-state")).toBe("running");
  });
});

describe("the dev server step and home section", () => {
  it("are found in their folders", () => {
    expect(steps.map((s) => s.id)).toContain("devserver");
    expect(screens.map((s) => s.id)).toContain("devserver");
  });

  it("starts the app, opens the session on it, then lets the shell go to the editor", async () => {
    const server = fakeServer();
    const navigate = vi.fn();
    render(<Launcher api={server.api} navigate={navigate} pickFolder={null} steps={[devStep]} />);
    const field = page.getByLabelText("Folder path");
    fireEvent.change(field, { target: { value: PATH } });
    fireEvent.submit(field.closest("form")!);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4555/"));
    const posts = server.calls.filter((c) => c.startsWith("POST"));
    expect(posts.indexOf("POST /api/launcher/devserver/start")).toBeGreaterThanOrEqual(0);
    expect(posts.indexOf("POST /api/launcher/devserver/session")).toBeGreaterThan(posts.indexOf("POST /api/launcher/devserver/start"));
  });

  it("is needed after a crash, and skipped when the app runs with its editor open", async () => {
    expect(await devStep.needed!(PATH, fakeServer({ state: "crashed", reason: "The package \"vite\" is missing." }).api)).toBe(true);
    expect(await devStep.needed!(PATH, fakeServer({ state: "running", url: "http://localhost:5199/", editorUrl: "http://127.0.0.1:4555/" }).api)).toBe(false);
  });

  it("lists the running apps on the home, and nothing before a project was opened", async () => {
    const server = fakeServer({ state: "running", url: "http://localhost:5199/", editorUrl: "http://127.0.0.1:4555/" });
    render(<Launcher api={server.api} pickFolder={null} steps={[]} screens={[devScreen]} />);
    await waitFor(() => expect(page.getByTestId("devserver-status").textContent).toBe("Your app is running"));
    expect(page.getByRole("heading", { name: "invoices" })).toBeTruthy();
    expect((page.getByRole("link", { name: "Go to the editor" }) as HTMLAnchorElement).href).toBe("http://127.0.0.1:4555/");
    cleanup();
    const none = { ...server.api, get: vi.fn(async () => ({ servers: [] })) } as unknown as LauncherApi;
    render(<Launcher api={none} pickFolder={null} steps={[]} screens={[devScreen]} />);
    await waitFor(() => expect(none.get).toHaveBeenCalled());
    expect(page.queryByTestId("devserver-list")).toBeNull();
  });
});

describe("which Node.js and package manager run the app (#1469)", () => {
  it("names them in one line", () => {
    expect(toolchainLine({ node: "24.22.2", nodeSource: "inspa", manager: "npm", managerVersion: "11.19.1", note: null })).toBe("Node.js 24.22.2 (comes with Inspa) · npm 11.19.1");
    expect(toolchainLine({ node: "20.11.1", nodeSource: "yours", manager: "yarn", managerVersion: null, note: null })).toBe("Node.js 20.11.1 (on this computer) · Yarn");
    expect(toolchainLine(undefined)).toBeNull();
  });

  it("shows the line and the mismatch sentence on a running app", async () => {
    const note = "This project asks for Node.js 18 (.nvmrc), and no Node.js here matches it.";
    const server = fakeServer({ state: "running", url: "http://localhost:5199/", toolchain: { node: "24.22.2", nodeSource: "inspa", manager: "npm", managerVersion: "11.19.1", note } });
    card(server.api);
    await waitFor(() => expect(page.getByTestId("devserver-toolchain").textContent).toContain("Node.js 24.22.2 (comes with Inspa) · npm 11.19.1"));
    expect(page.getByTestId("devserver-toolchain-note").textContent).toContain(note);
  });
});
