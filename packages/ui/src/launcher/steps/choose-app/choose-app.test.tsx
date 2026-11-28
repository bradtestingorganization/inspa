// The launcher's "Choose an app" step (#1608): a folder with several apps shows the list (the app chosen last first
// and marked), a choice starts the open again for the app's folder with the app named, any other folder never sees it.
import { StrictMode, useEffect } from "react";
import { cleanup, fireEvent, render, screen as page, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChooseAppError, createLauncherApi, type AppChoice, type LauncherApi } from "../../api.js";
import { useLauncher } from "../../context.js";
import { Launcher } from "../../Launcher.js";
import type { LauncherScreen } from "../../screens/index.js";
import { steps, type LauncherStep } from "../index.js";
import { appPlace, askAgain, forgetChoices, frameworkName, orderApps, step } from "./index.js";

afterEach(() => {
  cleanup();
  forgetChoices();
});

const ROOT = "/work/shop";
const choice = (over: Partial<AppChoice> = {}): AppChoice => ({
  workspace: ROOT,
  apps: [
    { name: "@acme/admin", path: "apps/admin", dir: `${ROOT}/apps/admin`, framework: "next" },
    { name: "@acme/web", path: "apps/web", dir: `${ROOT}/apps/web`, framework: "vite" },
    { name: "shop", path: ".", dir: ROOT, framework: "unknown" },
  ],
  remembered: null,
  ...over,
});

/** A launcher server that asks for a choice at ROOT and nowhere else. */
function fakeServer(answer: AppChoice | null = choice(), root: string | null = null) {
  const asked: string[] = [];
  const api: LauncherApi = {
    get: vi.fn(async () => ({}) as never),
    post: vi.fn(async (route: string, body?: unknown) => {
      const folder = (body as { path: string }).path;
      asked.push(`${route} ${folder}`);
      return (folder === ROOT ? { chooseApp: answer, root } : { chooseApp: null, root: null }) as never;
    }),
    open: vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4600/" })),
  };
  return { api, asked };
}

function Opener() {
  const { open } = useLauncher();
  return (
    <button type="button" onClick={() => open(ROOT)}>
      Open shop
    </button>
  );
}
const home: LauncherScreen = { id: "opener", title: "Projects", Component: Opener };

/** A later step that is always needed: it records the folder it was run for, and finishes at once. */
function recorder() {
  const folders: string[] = [];
  const later: LauncherStep = {
    id: "later",
    title: "Later",
    order: 50,
    Component: ({ path, onDone }) => {
      useEffect(() => {
        folders.push(path);
        onDone();
        // once, when it is shown
      }, []);
      return null;
    },
  };
  return { later, folders: () => [...new Set(folders)] };
}

function start(server: ReturnType<typeof fakeServer>, extra: LauncherStep[] = [], navigate = vi.fn()) {
  render(
    <StrictMode>
      <Launcher screens={[home]} steps={[step, ...extra]} api={server.api} navigate={navigate} pickFolder={null} />
    </StrictMode>,
  );
  fireEvent.click(page.getByRole("button", { name: "Open shop" }));
  return navigate;
}

const rows = () => page.getAllByTestId("launcher-app");

describe("the Choose an app step (#1608)", () => {
  it("is found in the folder and runs before every other step", () => {
    expect(steps.map((s) => s.id)).toContain("choose-app");
    expect(steps[0]!.id).toBe("choose-app");
  });

  it("lists the apps with name, place and framework, says why, and opens nothing by itself", async () => {
    const server = fakeServer();
    const navigate = start(server);
    expect(await page.findByRole("heading", { name: "Choose an app" })).toBeTruthy();
    expect(page.getByText(/This folder holds 3 apps\./)).toBeTruthy();
    const list = page.getByRole("list", { name: "Apps in this folder" });
    expect(within(list).getAllByRole("button")).toHaveLength(3);
    expect(rows()[0]!.textContent).toContain("@acme/admin");
    expect(rows()[0]!.textContent).toContain("apps/admin");
    expect(rows()[0]!.textContent).toContain("Next.js");
    expect(rows()[1]!.textContent).toContain("Vite");
    // A workspace root that is an app itself is one more row, in words, with no framework it does not have.
    expect(rows()[2]!.textContent).toContain("shop");
    expect(rows()[2]!.textContent).toContain("the folder itself");
    expect(page.queryByText("Last used")).toBeNull();
    expect(server.api.open).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("puts the app chosen last time first and marks it", async () => {
    start(fakeServer(choice({ remembered: "apps/web" })));
    await page.findByRole("heading", { name: "Choose an app" });
    expect(rows()[0]!.textContent).toContain("@acme/web");
    expect(rows()[0]!.textContent).toContain("Last used");
    expect(rows()[0]!.getAttribute("data-last")).toBe("true");
    expect(page.getAllByText("Last used")).toHaveLength(1);
    expect(rows().map((r) => r.getAttribute("data-app"))).toEqual(["apps/web", "apps/admin", "."]);
  });

  it("a choice opens the app's own folder with the app named, and the later steps run for that folder", async () => {
    const server = fakeServer();
    const { later, folders } = recorder();
    const navigate = start(server, [later]);
    await page.findByRole("heading", { name: "Choose an app" });
    expect(folders()).toEqual([]); // nothing ran for the workspace's folder
    fireEvent.click(within(rows()[1]!).getByRole("button"));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4600/"));
    expect(server.api.open).toHaveBeenCalledTimes(1);
    expect(server.api.open).toHaveBeenCalledWith(`${ROOT}/apps/web`, undefined, `${ROOT}/apps/web`);
    expect(folders()).toEqual([`${ROOT}/apps/web`]);
  });

  it("a workspace root that is an app opens with the app named and is not asked about twice", async () => {
    const server = fakeServer();
    const navigate = start(server);
    await page.findByRole("heading", { name: "Choose an app" });
    fireEvent.click(within(rows()[2]!).getByRole("button"));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(server.api.open).toHaveBeenCalledWith(ROOT, undefined, ROOT);
    // An open of that folder that starts over on this page (a later step's "Fill in the settings") is still that choice.
    fireEvent.click(page.getByRole("button", { name: "Open shop", hidden: true }));
    await waitFor(() => expect(server.api.open).toHaveBeenCalledTimes(2));
    expect(server.api.open).toHaveBeenLastCalledWith(ROOT, undefined, ROOT);
    expect(page.queryByTestId("launcher-app")).toBeNull();
  });

  it("the arrow keys, Home and End move between the rows, from the heading too", async () => {
    start(fakeServer());
    const heading = await page.findByRole("heading", { name: "Choose an app" });
    const buttons = within(page.getByRole("list", { name: "Apps in this folder" })).getAllByRole("button");
    await waitFor(() => expect(document.activeElement).toBe(heading));
    fireEvent.keyDown(heading, { key: "ArrowDown" });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(buttons[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(buttons[1]);
    fireEvent.keyDown(buttons[1]!, { key: "End" });
    expect(document.activeElement).toBe(buttons[2]);
    fireEvent.keyDown(buttons[2]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(buttons[2]);
    fireEvent.keyDown(buttons[2]!, { key: "Home" });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(buttons[0]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(buttons[0]);
    // Every row is a button of its own: Tab reaches each, Enter and Space press it.
    expect(buttons.every((b) => b.tabIndex === 0 && b.getAttribute("type") === "button")).toBe(true);
  });

  it("Cancel returns to the home with nothing opened", async () => {
    const server = fakeServer();
    start(server);
    await page.findByRole("heading", { name: "Choose an app" });
    fireEvent.click(page.getByRole("button", { name: "Cancel" }));
    expect(page.queryByRole("heading", { name: "Choose an app" })).toBeNull();
    expect(page.getByRole("button", { name: "Open shop" })).toBeTruthy();
    expect(server.api.open).not.toHaveBeenCalled();
  });

  it("is never drawn for a folder with one app, and a server that cannot say does not stop the open", async () => {
    const one = fakeServer(null);
    const navigate = start(one);
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(one.api.open).toHaveBeenCalledWith(ROOT, undefined);
    expect(page.queryByRole("heading", { name: "Choose an app" })).toBeNull();
    cleanup();

    const broken = fakeServer();
    broken.api.post = vi.fn(async () => {
      throw new Error("no such route");
    });
    const again = start(broken);
    await waitFor(() => expect(again).toHaveBeenCalled());
  });

  it("a folder that opens another folder without asking is opened there, with no list", async () => {
    const server = fakeServer(null, `${ROOT}/apps/web`);
    const { later, folders } = recorder();
    const headings: string[] = [];
    const observer = new MutationObserver(() => {
      const h = document.querySelector("#ipl-setup-title")?.textContent;
      if (h) headings.push(h);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    const navigate = start(server, [later]);
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    observer.disconnect();
    expect(server.api.open).toHaveBeenCalledTimes(1);
    expect(server.api.open).toHaveBeenCalledWith(`${ROOT}/apps/web`, undefined);
    expect(folders()).toEqual([`${ROOT}/apps/web`]);
    expect(page.queryByTestId("launcher-app")).toBeNull();
    expect(headings.filter((h) => h === "Choose an app")).toEqual([]);
  });

  it("a workspace's own folder that was chosen last time opens with no list; askAgain shows the list once", async () => {
    const server = fakeServer(choice({ remembered: "." }));
    const navigate = start(server);
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(server.api.open).toHaveBeenCalledTimes(1);
    expect(server.api.open).toHaveBeenCalledWith(ROOT, undefined, ROOT);
    expect(page.queryByTestId("launcher-app")).toBeNull();
    // "Change app": the list, with the folder itself first and marked.
    askAgain(ROOT);
    fireEvent.click(page.getByRole("button", { name: "Open shop", hidden: true }));
    await page.findByRole("heading", { name: "Choose an app" });
    expect(rows()[0]!.textContent).toContain("the folder itself");
    expect(rows()[0]!.textContent).toContain("Last used");
    // Only for that one open.
    fireEvent.click(page.getByRole("button", { name: "Cancel" }));
    fireEvent.click(page.getByRole("button", { name: "Open shop" }));
    await waitFor(() => expect(server.api.open).toHaveBeenCalledTimes(2));
    expect(page.queryByTestId("launcher-app")).toBeNull();
  });

  it("names and orders", () => {
    expect(frameworkName("next")).toBe("Next.js");
    expect(frameworkName("unknown")).toBe("");
    expect(appPlace({ path: "." })).toBe("the folder itself");
    expect(appPlace({ path: "apps/web" })).toBe("apps/web");
    expect(orderApps(choice({ remembered: "gone" })).map((a) => a.path)).toEqual(["apps/admin", "apps/web", "."]);
  });
});

describe("api.open and a folder with several apps (#1608)", () => {
  const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

  it("a 300 with the list is a ChooseAppError that carries it, and still reads as the server's sentence", async () => {
    const fetchImpl = reply(300, { error: "/work/shop has 2 apps. Choose one: a, b.", chooseApp: choice({ remembered: "apps/web" }) });
    const api = createLauncherApi("", fetchImpl as unknown as typeof fetch);
    const error = await api.open(ROOT).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ChooseAppError);
    expect((error as ChooseAppError).status).toBe(300);
    expect((error as ChooseAppError).message).toBe("/work/shop has 2 apps. Choose one: a, b.");
    expect((error as ChooseAppError).chooseApp.remembered).toBe("apps/web");
    expect((error as ChooseAppError).chooseApp.apps.map((a) => a.name)).toContain("@acme/web");
  });

  it("sends `app` only when one is named", async () => {
    const fetchImpl = reply(200, { editorUrl: "http://127.0.0.1:9/", root: `${ROOT}/apps/web` });
    const api = createLauncherApi("", fetchImpl as unknown as typeof fetch);
    expect(await api.open(ROOT, undefined, "apps/web")).toMatchObject({ root: `${ROOT}/apps/web` });
    await api.open(ROOT);
    const bodies = fetchImpl.mock.calls.map((c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string) as Record<string, unknown>);
    expect(bodies[0]).toEqual({ path: ROOT, app: "apps/web" });
    expect(bodies[1]).toEqual({ path: ROOT });
  });
});
