/** Pages (#264): the Pages tab, the top bar's route with back/forward, and steps that remember their route. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InspaApi, RouteList, SessionInfo } from "./api.js";
import { App } from "./App.js";
import { PROTOCOL_VERSION } from "./protocol.js";
import { openPanel } from "./test/panels.js";

afterEach(cleanup);

const APP = "http://localhost:5173";
const ROUTES: RouteList = {
  router: "links",
  routes: [
    { path: "/invoices", label: "Invoices", dynamic: false, source: "link", file: "src/layout/Sidebar.tsx", line: 10 },
    { path: "/invoices/:id", label: "Invoices / :id", dynamic: true, source: "router", file: "src/r.tsx", line: 4 },
    { path: "/settings", label: "Settings", dynamic: false, source: "link", file: "src/layout/Sidebar.tsx", line: 12 },
  ],
};

function fromApp(data: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { origin: APP, data: { version: PROTOCOL_VERSION, ...data } }));
  });
}

async function setup(extra: Partial<InspaApi> = {}) {
  const api = {
    getConfig: vi.fn(async () => ({ appUrl: APP })),
    edit: vi.fn(async () => ({ ok: true, files: [] })),
    getRoutes: vi.fn(async () => ROUTES),
    ...extra,
  } satisfies InspaApi;
  render(<App api={api} search="" />);
  const frame = (await screen.findByTitle("Your app")) as HTMLIFrameElement;
  const posted: Array<Record<string, unknown>> = [];
  vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation((m: unknown) => void posted.push(m as Record<string, unknown>));
  await act(async () => {});
  fromApp({ type: "inspa:ready", url: `${APP}/invoices` });
  const goes = () => posted.filter((m) => m.type === "inspa:route-go");
  return { api, posted, goes };
}

const openPages = () => openPanel("Pages");

describe("Pages tab (#264)", () => {
  it("lists the app's routes, marks the current one, and clicking one navigates the canvas", async () => {
    const { goes } = await setup();
    openPages();
    const panel = screen.getByTestId("pages-panel");
    expect(within(panel).getByText("From the links in your app")).toBeTruthy();
    expect(screen.getByTestId("page-/invoices").getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByTestId("page-/settings"));
    expect(goes()).toEqual([{ type: "inspa:route-go", version: PROTOCOL_VERSION, path: "/settings" }]);

    // The app reports where it went: top bar and list follow.
    fromApp({ type: "inspa:route", url: `${APP}/settings` });
    expect(screen.getByTestId("current-route").textContent).toBe("/settings");
    expect(screen.getByTestId("page-/settings").getAttribute("aria-current")).toBe("page");
  });

  it("a route with :params fills the Go to field instead of navigating", async () => {
    const { goes } = await setup();
    openPages();
    fireEvent.click(screen.getByTestId("page-/invoices/:id"));
    const input = screen.getByLabelText("Go to") as HTMLInputElement;
    expect(input.value).toBe("/invoices/:id");
    fireEvent.submit(input.form!);
    expect(screen.getByRole("alert").textContent).toContain("Fill in the :params first");
    fireEvent.change(input, { target: { value: "/invoices/42" } });
    fireEvent.submit(input.form!);
    expect(goes()).toEqual([{ type: "inspa:route-go", version: PROTOCOL_VERSION, path: "/invoices/42" }]);
  });

  it("no routes found: says so and lists the pages visited this session", async () => {
    await setup({ getRoutes: vi.fn(async () => ({ router: "none" as const, routes: [] })) });
    fromApp({ type: "inspa:route", url: `${APP}/about?x=1` });
    openPages();
    expect(screen.getByTestId("pages-none")).toBeTruthy();
    expect(screen.getByTestId("page-/invoices")).toBeTruthy();
    expect(screen.getByTestId("page-/about?x=1").getAttribute("aria-current")).toBe("page");
  });

  it("edits carry the route; History shows each step's route and offers to open it", async () => {
    const session: SessionInfo = {
      id: "s1",
      name: "Design session",
      cur: 2,
      steps: [
        { n: 0, kind: "manual", at: "" },
        { n: 1, kind: "text", prompt: 'Text: "Settings" → "Preferences"', route: "/settings", at: "" },
        { n: 2, kind: "prompt", prompt: "bigger title", route: "/invoices", at: "" },
      ],
    };
    const sessionAction = vi.fn(async () => ({ session: { ...session, cur: 1 }, files: ["src/a.tsx"] }));
    const { api, goes } = await setup({ getSession: vi.fn(async () => session), sessionAction });
    await act(async () => {});

    fromApp({
      type: "inspa:select",
      src: "src/App.tsx:3:5",
      source: { file: "src/App.tsx", line: 3, column: 5 },
      component: "App",
      tag: "h1",
      props: {},
      rect: { x: 0, y: 0, width: 1, height: 1 },
      label: "<App> src/App.tsx:3",
    });
    fireEvent.change(screen.getByLabelText("Describe the change"), { target: { value: "make it blue" } });
    fireEvent.submit(screen.getByLabelText("Describe the change").closest("form")!);
    await act(async () => {});
    expect(vi.mocked(api.edit).mock.calls[0]![0]).toMatchObject({ prompt: "make it blue", route: "/invoices" });

    openPanel("History");
    expect(screen.getByTestId("history-route-1").textContent).toBe("/settings");
    expect(screen.getByTestId("history-route-2").textContent).toBe("/invoices");
    // Step 1 was made on another page: open it from its row.
    fireEvent.click(screen.getByTestId("history-open-1"));
    expect(goes().at(-1)).toMatchObject({ path: "/settings" });

    // Jump to step 1: the current step now offers its page.
    fireEvent.click(within(screen.getByTestId("history-step-1")).getByTitle(/Jump to step 1/));
    await act(async () => {});
    const offer = screen.getByTestId("history-offer-1");
    expect(offer.textContent).toContain("Made on /settings");
    fireEvent.click(within(offer).getByRole("button", { name: "Open /settings" }));
    expect(goes().at(-1)).toMatchObject({ path: "/settings" });
  });
});

describe("Pages in the command palette (#270)", () => {
  it("goes to a route from ⌘K, and a dynamic one opens the Pages tab", async () => {
    const { goes } = await setup();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const pal = within(screen.getByTestId("command-palette"));
    const input = pal.getByRole("combobox", { name: "Ask, find or run a command" });
    fireEvent.change(input, { target: { value: "go to settings" } });
    expect(pal.getByRole("option", { selected: true }).textContent).toContain("Go to Settings (/settings)");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(goes()).toEqual([{ type: "inspa:route-go", version: PROTOCOL_VERSION, path: "/settings" }]);

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const pal2 = within(screen.getByTestId("command-palette"));
    fireEvent.change(pal2.getByRole("combobox"), { target: { value: "invoices :id" } });
    fireEvent.keyDown(pal2.getByRole("combobox"), { key: "Enter" });
    expect(screen.getByTestId("pages-panel")).toBeTruthy();
    expect(goes()).toHaveLength(1);
  });
});
