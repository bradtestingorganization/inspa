// Home's page: the projects as they are on disk, opening one (its steps, then its canvas), and the ways forward when it stops.
import { act, cleanup, fireEvent, render, screen as page, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { toasts } from "@inspa/editor";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLauncherApi, LauncherApiError, NO_ANSWER, type LauncherApi } from "./api.js";
import { folderName, useLauncher } from "./context.js";
import { Launcher, type LauncherProps } from "./Launcher.js";
import { canvasUrl, designLine, type HomeDesign, type HomeProject } from "./projects.js";
import { collect } from "./registry.js";
import { addressOf, failureLines } from "./Stopped.js";
import type { LauncherStep } from "./steps/index.js";
import { withHome } from "./test-home.js";

afterEach(() => {
  cleanup();
  // The next file in this worker shares the queue.
  for (const t of toasts.list()) toasts.dismiss(t.id);
  window.history.replaceState(null, "", "/");
});

const EDITOR = "http://127.0.0.1:4555/";
const NOT_A_PROJECT = "/tmp/notes doesn't look like an app Inspa can open.";
const design = (over: Partial<HomeDesign>): HomeDesign => ({
  slug: "calmer",
  name: "Calmer header",
  changes: 0,
  prototypes: 0,
  status: "draft",
  picture: null,
  lastUsed: "2026-12-01T10:00:00Z",
  ...over,
});
const project = (over: Partial<HomeProject>): HomeProject => ({
  path: "/work/shop",
  name: "Shop",
  missing: false,
  running: false,
  branch: "main",
  picture: null,
  designs: [],
  ...over,
});

function draw({
  projects = [],
  open = async () => ({ editorUrl: EDITOR }),
  post = vi.fn(async () => ({}) as never),
  ...props
}: Partial<LauncherProps> & { projects?: HomeProject[]; open?: LauncherApi["open"]; post?: LauncherApi["post"] } = {}) {
  const navigate = vi.fn();
  const api: LauncherApi = { get: vi.fn(), post, open: vi.fn(open) };
  render(<Launcher steps={[]} navigate={navigate} pickFolder={async () => "/work/shop"} api={withHome(api, { projects })} {...props} />);
  return { navigate, open: api.open, post };
}
const openShop = () => fireEvent.click(page.getByRole("button", { name: "Open a project" }));

describe("Home", () => {
  it("shows each project's designs with how they stand, and opens the one that is clicked", async () => {
    const { navigate, post } = draw({
      projects: [project({ running: true, designs: [design({ changes: 3 })] }), project({ path: "/work/gone", name: "Gone", missing: true })],
    });
    const shop = within(await page.findByRole("region", { name: "Shop" }));
    expect(shop.getByText("Running")).toBeTruthy();
    expect(shop.getByText("As it is on main")).toBeTruthy();
    const gone = within(page.getByRole("region", { name: "Gone" }));
    expect(gone.getByText("This folder was moved or deleted. If you moved it, open it from where it is now.")).toBeTruthy();
    expect(gone.queryByRole("button", { name: "New design" })).toBeNull();
    fireEvent.click(shop.getByRole("button", { name: /Calmer header.*3 changes, not sent/ }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(EDITOR));
    // It goes to the top of the list.
    expect(post).toHaveBeenCalledWith("/api/launcher/recents", { path: "/work/shop" });
    expect(post).toHaveBeenCalledWith("/api/launcher/home/design", { path: "/work/shop", slug: "calmer", tab: expect.any(String) });
  });

  it("takes a project off Home with an Undo, and asks before it deletes its folder or a design", async () => {
    const post = vi.fn(async (path: string) => {
      if (path.endsWith("design/delete") && post.mock.calls.filter(([p]) => p === path).length === 1) throw new LauncherApiError(409, "busy");
      return { removed: { lastOpened: "2026-12-01T10:00:00Z" } } as never;
    }) as ReturnType<typeof vi.fn> & LauncherApi["post"];
    draw({ post, projects: [project({ running: true, designs: [design({ changes: 3, pr: { number: 47 } })] })] });
    const choose = async (more: string, item: string) => {
      fireEvent.click(await page.findByRole("button", { name: more }));
      fireEvent.click(page.getByRole("menuitem", { name: item }));
    };
    await choose("More for Shop", "Remove from Home");
    fireEvent.click(await page.findByRole("button", { name: "Undo" }));
    expect(post).toHaveBeenCalledWith("/api/launcher/recents", { path: "/work/shop", lastOpened: "2026-12-01T10:00:00Z" });

    await choose("More for Shop", "Delete the folder…");
    const ask = () => within(page.getByRole("alertdialog"));
    expect(ask().getByText(/^\/work\/shop moves to the Trash.*stops first/)).toBeTruthy();
    fireEvent.click(ask().getByRole("button", { name: "Cancel" }));
    expect(post).not.toHaveBeenCalledWith("/api/launcher/home/trash", expect.anything());

    await choose("More for Calmer header", "Delete design");
    expect(ask().getByText(/3 changes.*Pull request 47 stays on GitHub/)).toBeTruthy();
    fireEvent.click(ask().getByRole("button", { name: "Delete design" }));
    fireEvent.click(await page.findByRole("button", { name: "Stop and delete" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith("/api/launcher/home/design/delete", { path: "/work/shop", slug: "calmer", stop: true }));
  });

  it("closes a running project, and asks first while Claude works in it", async () => {
    const shop = project({ running: true });
    const post = vi.fn(async (_path: string, body?: unknown) => {
      if (!(body as { stop?: boolean }).stop) throw new LauncherApiError(409, "busy");
      shop.running = false;
      return { ok: true } as never;
    }) as ReturnType<typeof vi.fn> & LauncherApi["post"];
    draw({ post, projects: [shop, project({ path: "/work/idle", name: "Idle" })] });
    fireEvent.click(await page.findByRole("button", { name: "Close Shop" }));
    expect(page.queryByRole("button", { name: "Close Idle" })).toBeNull();
    expect(page.getByText("Closing…")).toBeTruthy();
    fireEvent.click(await page.findByRole("button", { name: "Cancel" }));
    expect(await page.findByText("Running")).toBeTruthy();
    expect(post).toHaveBeenCalledTimes(1);
    fireEvent.click(page.getByRole("button", { name: "Close Shop" }));
    fireEvent.click(await page.findByRole("button", { name: "Stop and close" }));
    expect(await page.findByText("Closed Shop")).toBeTruthy();
    await waitFor(() => expect(page.queryByRole("button", { name: "Close Shop" })).toBeNull());
    expect(post).toHaveBeenLastCalledWith("/api/launcher/home/close", { path: "/work/shop", stop: true });
  });

  it("shows only the ways to get a project when there is none, and Try again when the list can't be read", async () => {
    draw();
    expect(await page.findByText("No projects yet")).toBeTruthy();
    expect(page.queryByLabelText("Find a design or page")).toBeNull();
    expect(page.getByRole("button", { name: "Open a project" })).toBeTruthy();
    cleanup();
    const api: LauncherApi = {
      get: vi
        .fn()
        .mockRejectedValueOnce(new LauncherApiError(0, NO_ANSWER))
        .mockResolvedValue({ projects: [project({})] }),
      post: vi.fn(async () => ({}) as never),
      open: vi.fn(),
    };
    render(<Launcher steps={[]} api={api} />);
    expect(await page.findByRole("alert")).toHaveProperty("textContent", NO_ANSWER);
    fireEvent.click(page.getByRole("button", { name: "Try again" }));
    expect(await page.findByRole("region", { name: "Shop" })).toBeTruthy();
    expect(page.queryByRole("alert")).toBeNull();
  });

  it("says how a design stands", () => {
    expect(designLine(design({})).text).toBe("No changes yet");
    expect(designLine(design({ changes: 1 })).text).toBe("1 change, not sent");
    expect(designLine(design({ prototypes: 2 })).text).toBe("2 prototypes");
    expect(designLine(design({ status: "in-review", pr: { number: 47 } })).text).toBe("Pull request 47, open");
    // Nobody asked GitHub yet.
    expect(designLine(design({ status: "handed-off", pr: { number: 47 } })).text).toBe("Pull request 47");
  });

  it("opens one page alone, in the design that is chosen", async () => {
    const { navigate, post } = draw({ projects: [project({ designs: [design({})] })] });
    fireEvent.click(await page.findByRole("button", { name: "Open a page" }));
    fireEvent.change(page.getByRole("combobox", { name: "Find a page" }), { target: { value: "/invoices?status=paid" } });
    fireEvent.change(page.getByRole("combobox", { name: "In" }), { target: { value: "original" } });
    fireEvent.click(page.getByRole("button", { name: "Open just this page" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(canvasUrl(EDITOR, { page: "/invoices?status=paid", alone: true })));
    expect(post).toHaveBeenCalledWith("/api/launcher/home/design", { path: "/work/shop", slug: "original", tab: expect.any(String) });
  });

  it("makes a new project in the look that was chosen, and opens it", async () => {
    const post = vi.fn(async () => ({ path: "/work/portal" }) as never);
    const { navigate, open } = draw({ post });
    fireEvent.click(page.getByRole("button", { name: "New project" }));
    fireEvent.change(page.getByLabelText("Name"), { target: { value: "Client portal" } });
    fireEvent.change(page.getByLabelText("Folder"), { target: { value: "/work/portal" } });
    fireEvent.click(page.getByRole("button", { name: "Green" }));
    fireEvent.click(page.getByRole("button", { name: "Round" }));
    fireEvent.click(page.getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(post).toHaveBeenCalledWith(
      "/api/launcher/new",
      { name: "Client portal", folder: "/work/portal", look: { color: "green", corners: "round", lettering: "plain" } },
      expect.any(AbortSignal),
    );
    expect(open).toHaveBeenCalledWith("/work/portal", undefined, undefined);
  });

  it("opens nothing when New project is closed while it is being made", async () => {
    let made = (_: { path: string }) => {};
    let signal: AbortSignal | undefined;
    const post = vi.fn((path: string, _body?: unknown, s?: AbortSignal) => {
      if (path !== "/api/launcher/new") return Promise.resolve({} as never);
      signal = s;
      return new Promise<never>((ok) => (made = ok as unknown as typeof made));
    });
    const { open } = draw({ post });
    fireEvent.click(page.getByRole("button", { name: "New project" }));
    fireEvent.change(page.getByLabelText("Name"), { target: { value: "Client portal" } });
    fireEvent.change(page.getByLabelText("Folder"), { target: { value: "/work/portal" } });
    fireEvent.click(page.getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(signal).toBeDefined());
    fireEvent.click(page.getByRole("button", { name: "Cancel" }));
    expect(signal!.aborted).toBe(true);
    made({ path: "/work/portal" });
    await new Promise((r) => setTimeout(r, 20));
    expect(open).not.toHaveBeenCalled();
  });

  it("opens the folder an address names, once, and asks for one where there is no folder dialog", async () => {
    window.history.replaceState(null, "", "/?open=%2Fwork%2Fshop");
    const { open } = draw();
    await waitFor(() => expect(open).toHaveBeenCalledWith("/work/shop", undefined, undefined));
    expect(window.location.search).toBe("");
    cleanup();
    const typed = draw({ pickFolder: null });
    openShop();
    fireEvent.change(page.getByLabelText("Its folder"), { target: { value: " /work/other " } });
    fireEvent.click(page.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(typed.open).toHaveBeenCalledWith("/work/other", undefined, undefined));
  });

  it("says a typed folder isn't there where it was typed, and opens nothing", async () => {
    const post = vi.fn(async () => {
      throw new LauncherApiError(422, "There is no folder at /work/shpo.");
    });
    const { open } = draw({ pickFolder: null, post });
    openShop();
    fireEvent.change(page.getByLabelText("Its folder"), { target: { value: "/work/shpo" } });
    fireEvent.click(page.getByRole("button", { name: "Open" }));
    expect((await page.findByRole("alert")).textContent).toBe("There is no folder at /work/shpo. Check the path.");
    expect(page.queryByTestId("launcher-setup")).toBeNull();
    expect(open).not.toHaveBeenCalled();
    fireEvent.change(page.getByLabelText("Its folder"), { target: { value: "/work/shop" } });
    expect(page.queryByRole("alert")).toBeNull();
  });
});

describe("opening a project", () => {
  const stepOf = (id: string, extra: Partial<LauncherStep> = {}): LauncherStep => ({
    id,
    title: `Step ${id}`,
    Component: ({ onDone }) => (
      <button type="button" onClick={onDone}>
        finish {id}
      </button>
    ),
    ...extra,
  });

  it("runs the steps it needs, one at a time, then goes to its canvas", async () => {
    const { navigate, open } = draw({
      steps: [
        stepOf("one", { needed: () => true }),
        stepOf("skipped", { needed: async () => false }),
        stepOf("broken", { needed: () => Promise.reject(new Error("no such folder")) }),
        stepOf("two"),
      ],
    });
    openShop();
    await page.findByText("Step one");
    expect(open).not.toHaveBeenCalled();
    expect(page.queryByText(/Step (skipped|broken)/)).toBeNull();
    fireEvent.click(page.getByRole("button", { name: "finish one" }));
    fireEvent.click(await page.findByRole("button", { name: "finish two" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(EDITOR));
  });

  it("keeps going out of sight, and comes back when it needs you", async () => {
    let say!: (state: "needs-you") => void;
    const { navigate } = draw({
      steps: [
        stepOf("quiet", {
          Component: ({ report, onDone }) => {
            say = report!;
            return (
              <button type="button" onClick={onDone}>
                finish
              </button>
            );
          },
        }),
      ],
    });
    openShop();
    await page.findByText("Step quiet");
    const dialog = page.getByTestId("launcher-setup");
    fireEvent.click(page.getByRole("button", { name: "Keep going in the background" }));
    expect(dialog.hasAttribute("open")).toBe(false);
    act(() => say("needs-you"));
    expect(dialog.hasAttribute("open")).toBe(true);
    fireEvent.click(page.getByRole("button", { name: "finish" }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
  });

  it("Cancel returns to Home, a late answer is ignored, and another open waits for what a step still stops", async () => {
    let stopped!: () => void;
    const needed = vi.fn(async () => true);
    const { navigate, open } = draw({
      steps: [
        stepOf("starts", {
          needed,
          Component: function Starts() {
            const { settle } = useLauncher();
            useEffect(() => () => settle(new Promise<void>((ok) => (stopped = ok))), [settle]);
            return <p>running</p>;
          },
        }),
      ],
    });
    openShop();
    await page.findByText("running");
    fireEvent.click(page.getByRole("button", { name: "Cancel" }));
    expect(page.queryByTestId("launcher-setup")).toBeNull();
    openShop();
    await new Promise((r) => setTimeout(r, 20));
    expect(needed).toHaveBeenCalledTimes(1);
    await act(async () => stopped());
    await page.findByText("running");
    expect(needed).toHaveBeenCalledTimes(2);
    expect(open).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("says why it stopped, and opens on the address of an app that already runs, without starting one (#1423)", async () => {
    const ran: string[] = [];
    const runs = (id: string) =>
      stepOf(id, {
        Component: ({ onDone }) => {
          useEffect(() => {
            ran.push(id);
            onDone();
          }, [onDone]);
          return null;
        },
      });
    const { navigate, open } = draw({
      steps: [runs("install"), runs("devserver")],
      open: async (_path, url) => {
        if (!url) throw new LauncherApiError(422, NOT_A_PROJECT);
        if (url === "http://localhost:4001/") throw new LauncherApiError(500, "Nothing answers at http://localhost:4001/.");
        return { editorUrl: EDITOR };
      },
    });
    openShop();
    expect((await page.findByRole("alert")).textContent).toBe(NOT_A_PROJECT);
    // Nothing after the step it stopped at is ticked.
    expect(page.getAllByRole("img", { name: /Done|Stopped|Not started/ }).map((m) => m.getAttribute("aria-label"))).toContain("Stopped");
    const row = (title: string) => page.getByText(title).closest("li")!.dataset.state;
    expect([row("Reading the project"), row("Starting your app"), row("Finding its pages"), row("Opening the canvas")]).toEqual([
      "failed",
      "pending",
      "pending",
      "pending",
    ]);
    const field = () => page.getByLabelText<HTMLInputElement>("Or use an app that is already running");
    fireEvent.change(field(), { target: { value: "nope" } });
    fireEvent.click(page.getByRole("button", { name: "Use it" }));
    expect(page.getByText("Enter the full address, like http://localhost:3000.")).toBeTruthy();
    expect(open).toHaveBeenCalledTimes(1);

    fireEvent.change(field(), { target: { value: "localhost:4001" } });
    fireEvent.click(page.getByRole("button", { name: "Use it" }));
    await waitFor(() => expect(page.getByRole("alert").textContent).toBe("Nothing answers at http://localhost:4001/."));
    expect(field().value).toBe("http://localhost:4001/");

    fireEvent.change(field(), { target: { value: "http://localhost:4000" } });
    fireEvent.click(page.getByRole("button", { name: "Use it" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(EDITOR));
    expect(ran).toEqual(["install", "devserver", "install", "install"]);
  });
});

describe("launcher helpers", () => {
  it("the steps are what their folder holds, by `order` then id, helpers skipped, and one id is one step", () => {
    const mods = {
      "./b/index.tsx": { step: { id: "b" } },
      "./a/index.tsx": { step: { id: "a" } },
      "./z.tsx": { step: { id: "z", order: 1 } },
      "./helper.tsx": { useThing: () => 1 },
    };
    expect(collect(mods, "step").map((s) => s.id)).toEqual(["z", "a", "b"]);
    expect(() => collect({ ...mods, "./again.tsx": { step: { id: "a" } } }, "step")).toThrow(/"a" is defined twice/);
    expect(() => collect({ "./x.tsx": { step: {} } }, "step")).toThrow(/needs an id/);
  });

  it("reads an address the way a browser's address bar does (#1423)", () => {
    expect(addressOf("localhost:3000")).toBe("http://localhost:3000/");
    expect(addressOf(" http://127.0.0.1:5173/app ")).toBe("http://127.0.0.1:5173/app");
    expect(addressOf("https://staging.example.test")).toBe("https://staging.example.test/");
    expect(addressOf("")).toBeNull();
    expect(addressOf("not an address")).toBeNull();
    expect(addressOf("nope")).toBeNull();
    expect(addressOf("http://devbox")).toBe("http://devbox/");
    expect(addressOf("devbox:8080")).toBe("http://devbox:8080/");
    expect(addressOf("[::1]:3000")).toBe("http://[::1]:3000/");
    expect(addressOf("ftp://localhost:21")).toBeNull();
  });

  it("names a folder by the last part of its path", () => {
    expect(folderName("/Users/dana/projects/invoices/")).toBe("invoices");
    expect(folderName("C:\\work\\shop")).toBe("shop");
  });

  it("the API client posts JSON and turns a refusal into its sentence", async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const answers = [
      new Response(JSON.stringify({ editorUrl: "http://127.0.0.1:9/" })),
      new Response(JSON.stringify({ error: NOT_A_PROJECT }), { status: 422 }),
      new Response("oops", { status: 500 }),
    ];
    const api = createLauncherApi("", async (url, init) => {
      calls.push([String(url), init]);
      return answers.shift()!;
    });
    expect(await api.open("/p", "http://localhost:5173")).toEqual({ editorUrl: "http://127.0.0.1:9/" });
    expect(calls[0]![0]).toBe("/api/launcher/open");
    expect(calls[0]![1]).toMatchObject({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "/p", url: "http://localhost:5173" }),
    });
    await expect(api.open("/tmp/notes")).rejects.toMatchObject({ status: 422, message: NOT_A_PROJECT });
    await expect(api.get("/api/launcher/health")).rejects.toMatchObject({ status: 500, message: expect.stringContaining("500") });
    const down = createLauncherApi("", () => Promise.reject(new TypeError("fetch failed")));
    await expect(down.get("/api/launcher/health")).rejects.toMatchObject({ status: 0, message: NO_ANSWER });
  });
});

it("shows the app's own error, not npm's report of it", () => {
  const own = ["> vite", "Error: DATABASE_URL is not set", "  at src/server/db.ts:9"];
  expect(failureLines(["a", "b", ...own, "npm error code 1"], 8)).toEqual(own);
  expect(failureLines(["> vite", "npm error Missing script"], 8)).toEqual(["> vite", "npm error Missing script"]);
  expect(failureLines(["a", "b", "c"], 2)).toEqual(["b", "c"]);
});
