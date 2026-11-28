// Open a repo (#1472): the not-set-up sentence, the device code and its three endings, the list with its search and
// keyboard, the download line with Cancel, and the sentences the routes send. The launcher's routes are a fake `fetch`.
import { act, cleanup, fireEvent, render, screen as page, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LauncherApi } from "../../api.js";
import { Launcher } from "../../Launcher.js";
import { screens } from "../index.js";
import { OpenRepo, screen } from "./index.js";
import type { Repo } from "./client.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const SIGNED_OUT = { signedIn: false, login: null, avatarUrl: null, pending: false };
const SIGNED_IN = { signedIn: true, login: "dana", avatarUrl: null, pending: false };
const CODE = { userCode: "WDJB-MJHT", verificationUri: "https://github.com/login/device", expiresIn: 900, interval: 5 };
const repo = (fullName: string, more: Partial<Repo> = {}): Repo & { private: boolean } => {
  const [owner, name] = fullName.split("/") as [string, string];
  return { fullName, owner, name, private: false, description: null, pushedAt: new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString(), cloned: false, path: `/home/dana/Inspa/${fullName}`, ...more };
};
const REPOS = [repo("dana/shop", { description: "The shop" }), repo("acme/billing", { private: true } as Partial<Repo>), repo("dana/blog", { cloned: true })];

type Handler = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>;

/** The launcher's routes as a `fetch`: `"METHOD /path"` to a handler. Every call is kept, as `METHOD /path?query`. */
function launcherRoutes(routes: Record<string, Handler>) {
  const calls: string[] = [];
  const bodies: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://127.0.0.1:1");
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url.pathname}${url.search}`);
      bodies.push(typeof init?.body === "string" ? JSON.parse(init.body) : undefined);
      const handler = routes[`${method} ${url.pathname}`];
      if (!handler) throw new TypeError("fetch failed");
      return handler(url, init);
    }),
  );
  return { calls, bodies };
}

const listRoute: Handler = (url) => {
  const q = url.searchParams.get("q") ?? "";
  return json({ repos: REPOS.filter((r) => r.fullName.includes(q)), page: 1, hasMore: false, root: "/home/dana/Inspa" });
};

/** A clone stream the test feeds line by line. */
function cloneRoute() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  const encoder = new TextEncoder();
  return {
    handler: (() => new Response(stream, { status: 200, headers: { "content-type": "application/x-ndjson" } })) as Handler,
    line: (step: object) => act(async () => controller.enqueue(encoder.encode(`${JSON.stringify(step)}\n`))),
    end: () => act(async () => controller.close()),
  };
}

function draw(open = vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4555/" }))) {
  const api: LauncherApi = { get: vi.fn(), post: vi.fn(), open };
  const Fast = () => <OpenRepo pollMs={5} searchDelayMs={5} />;
  render(<Launcher screens={[{ ...screen, Component: Fast }]} steps={[]} api={api} navigate={vi.fn()} pickFolder={null} />);
  return { open };
}

/**
 * Focus follows a change of content in an effect, which React runs in a task of its own after the
 * commit that drew the content. A `findBy` resolves on the commit, so the effect may or may not
 * have run by the next line: the test waits for focus to arrive instead of racing that task.
 */
const focused = (element: () => Element) => waitFor(() => expect(element()).toBe(document.activeElement));
const options = () => page.queryAllByRole("option");
const searchField = () => page.getByRole("combobox", { name: "Search your projects on GitHub" });

describe("open a repo", () => {
  it("is found in screens/, between open a folder and the recent projects", () => {
    const at = (id: string) => screens.findIndex((s) => s.id === id);
    expect(at("open-repo")).toBeGreaterThan(at("open-folder"));
    expect(at("open-repo")).toBeLessThan(at("recents"));
  });

  it("says plainly that GitHub sign-in is not set up, and offers no sign-in", async () => {
    launcherRoutes({ "GET /api/launcher/github/login": () => json({ error: "not-configured", message: "GitHub sign-in is not set up in this build of Inspa." }, 503) });
    draw();
    const line = await page.findByTestId("open-repo-unavailable");
    expect(line.textContent).toContain("GitHub sign-in is not set up in this build of Inspa.");
    expect(line.textContent).toContain("open a folder");
    expect(line.textContent).not.toContain("not-configured");
    expect(page.queryByRole("button", { name: "Open a repo" })).toBeNull();
    expect(page.queryByRole("alert")).toBeNull();
  });

  it("when the launcher does not answer, says so without an alert and can try again", async () => {
    const { calls } = launcherRoutes({});
    draw();
    expect((await page.findByRole("status")).textContent).toMatch(/isn't answering/);
    expect(page.queryByRole("alert")).toBeNull();
    fireEvent.click(page.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(calls.filter((c) => c === "GET /api/launcher/github/login").length).toBe(2));
  });

  it("shows the code with Copy and Open GitHub, waits, and shows the list once signed in; the code is gone", async () => {
    let status: object = { ...SIGNED_OUT, pending: true };
    const { calls } = launcherRoutes({
      "GET /api/launcher/github/login": () => json(calls.filter((c) => c.startsWith("POST")).length ? status : SIGNED_OUT),
      "POST /api/launcher/github/login": () => json(CODE),
      "GET /api/launcher/repos": listRoute,
    });
    const copied = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: copied } });
    draw();
    fireEvent.click(await page.findByRole("button", { name: "Open a repo" }));

    expect((await page.findByTestId("open-repo-code")).textContent).toBe("WDJB-MJHT");
    await focused(() => page.getByRole("heading", { name: "Enter this code on GitHub" }));
    const link = page.getByRole("link", { name: "Open GitHub" });
    expect(link.getAttribute("href")).toBe(CODE.verificationUri);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(page.getByTestId("open-repo-link").textContent).toBe(CODE.verificationUri);
    fireEvent.click(page.getByRole("button", { name: "Copy code" }));
    await page.findByText("Copied.");
    expect(copied).toHaveBeenCalledWith("WDJB-MJHT");
    expect(page.getByTestId("open-repo-waiting").textContent).toMatch(/Waiting for you to enter the code/);

    // Still waiting, and GitHub is slow: the launcher's sentence replaces the waiting line.
    status = { ...SIGNED_OUT, pending: true, error: "offline", message: "Can't reach GitHub. Check your internet connection; Inspa will keep trying." };
    await waitFor(() => expect(page.getByTestId("open-repo-waiting").textContent).toMatch(/Can't reach GitHub/));

    status = SIGNED_IN;
    await waitFor(() => expect(options().length).toBeGreaterThan(0));
    expect(page.getByTestId("open-repo-account").textContent).toContain("dana");
    await focused(searchField);
    expect(document.body.textContent).not.toContain("WDJB-MJHT");
  });

  it.each([
    ["expired", "The code ran out of time before it was entered. Start sign-in again to get a new code."],
    ["denied", "Sign-in was cancelled on GitHub. Start again when you are ready."],
  ])("a sign-in that ends as %s says so in the launcher's words and can start again", async (error, message) => {
    let started = false;
    launcherRoutes({
      "GET /api/launcher/github/login": () => json(started ? { ...SIGNED_OUT, error, message } : SIGNED_OUT),
      "POST /api/launcher/github/login": () => ((started = true), json(CODE)),
    });
    draw();
    fireEvent.click(await page.findByRole("button", { name: "Open a repo" }));
    await page.findByTestId("open-repo-code");
    expect((await page.findByRole("alert")).textContent).toBe(message);
    expect(document.body.textContent).not.toContain("WDJB-MJHT");
    await focused(() => page.getByRole("button", { name: "Open a repo" }));
  });

  it("Cancel stops waiting, tells the launcher, and drops the code", async () => {
    const { calls } = launcherRoutes({
      "GET /api/launcher/github/login": () => json(SIGNED_OUT),
      "POST /api/launcher/github/login": () => json(CODE),
      "DELETE /api/launcher/github/login": () => json(SIGNED_OUT),
    });
    draw();
    fireEvent.click(await page.findByRole("button", { name: "Open a repo" }));
    await page.findByTestId("open-repo-code");
    fireEvent.click(page.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(calls).toContain("DELETE /api/launcher/github/login"));
    expect(page.getByTestId("open-repo-note").textContent).toMatch(/Sign-in was stopped/);
    expect(page.queryByRole("alert")).toBeNull();
    expect(document.body.textContent).not.toContain("WDJB-MJHT");
  });

  it("a sign-in GitHub cannot start shows the route's sentence, never its code", async () => {
    launcherRoutes({
      "GET /api/launcher/github/login": () => json(SIGNED_OUT),
      "POST /api/launcher/github/login": () => json({ error: "offline", message: "Can't reach GitHub. Check your internet connection and try again." }, 502),
    });
    draw();
    fireEvent.click(await page.findByRole("button", { name: "Open a repo" }));
    expect((await page.findByRole("alert")).textContent).toBe("Can't reach GitHub. Check your internet connection and try again.");
  });

  it("signed in already: the list at once; a private or organisation repo looks like any other", async () => {
    launcherRoutes({ "GET /api/launcher/github/login": () => json(SIGNED_IN), "GET /api/launcher/repos": listRoute });
    draw();
    await waitFor(() => expect(options().length).toBe(REPOS.length));
    expect(page.queryByRole("button", { name: "Open a repo" })).toBeNull();
    const [shop, billing, blog] = options() as [HTMLElement, HTMLElement, HTMLElement];
    expect(shop.textContent).toContain("dana/shop");
    expect(shop.textContent).toContain("The shop");
    expect(shop.textContent).toContain("3 days ago");
    expect(billing.textContent).toContain("acme/billing");
    expect(billing.textContent).not.toMatch(/private|organi[sz]ation/i);
    expect(billing.className).toBe(shop.className);
    expect(blog.textContent).toContain("On this computer");
    // Focus is not taken from the open-folder field on the first draw.
    expect(searchField()).not.toBe(document.activeElement);
  });

  it("search waits for typing to pause, and the keyboard moves through the list and picks", async () => {
    const clone = cloneRoute();
    const { calls, bodies } = launcherRoutes({ "GET /api/launcher/github/login": () => json(SIGNED_IN), "GET /api/launcher/repos": listRoute, "POST /api/launcher/clone": clone.handler });
    const { open } = draw();
    await waitFor(() => expect(options().length).toBe(REPOS.length));
    const field = searchField();
    for (const typed of ["d", "da", "dan", "dana"]) fireEvent.change(field, { target: { value: typed } });
    await waitFor(() => expect(options().length).toBe(2));
    const searches = calls.filter((c) => c.startsWith("GET /api/launcher/repos"));
    expect(searches).toEqual(["GET /api/launcher/repos?q=&page=1", "GET /api/launcher/repos?q=dana&page=1"]);

    expect(field.getAttribute("aria-activedescendant")).toBe(options()[0]!.id);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(options()[1]!.getAttribute("aria-selected")).toBe("true");
    expect(field.getAttribute("aria-activedescendant")).toBe(options()[1]!.id);
    fireEvent.keyDown(field, { key: "ArrowDown" }); // the last one: stays
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(options()[0]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(field, { key: "Enter" });

    expect((await page.findByTestId("open-repo-progress")).textContent).toBe("Getting ready");
    expect(bodies[calls.indexOf("POST /api/launcher/clone")]).toEqual({ fullName: "dana/shop" });
    await clone.line({ phase: "receiving", text: "Downloading 42%", percent: 42 });
    expect(page.getByTestId("open-repo-progress").textContent).toBe("Downloading 42%");
    expect(page.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");
    await clone.line({ phase: "done", text: "Done", path: "/home/dana/Inspa/dana/shop", existing: false });
    await clone.end();
    await waitFor(() => expect(open).toHaveBeenCalledWith("/home/dana/Inspa/dana/shop", undefined));
  });

  it("Cancel mid-download asks the launcher to stop and returns to the list", async () => {
    const clone = cloneRoute();
    const { calls, bodies } = launcherRoutes({
      "GET /api/launcher/github/login": () => json(SIGNED_IN),
      "GET /api/launcher/repos": listRoute,
      "POST /api/launcher/clone": clone.handler,
      "DELETE /api/launcher/clone": () => json({ cancelled: true }),
    });
    const { open } = draw();
    await waitFor(() => expect(options().length).toBe(REPOS.length));
    fireEvent.click(options()[0]!);
    await clone.line({ phase: "receiving", text: "Downloading 10%", percent: 10 });
    fireEvent.click(page.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(calls).toContain("DELETE /api/launcher/clone"));
    expect(bodies[calls.indexOf("DELETE /api/launcher/clone")]).toEqual({ fullName: "dana/shop" });
    await clone.line({ phase: "failed", text: "The download was stopped. Nothing was kept.", error: "cancelled", message: "The download was stopped. Nothing was kept." });
    await clone.end();
    await waitFor(() => expect(options().length).toBe(REPOS.length));
    expect(page.getByTestId("open-repo-note").textContent).toBe("The download was stopped. Nothing was kept.");
    expect(page.queryByRole("alert")).toBeNull();
    await focused(searchField);
    expect(open).not.toHaveBeenCalled();
  });

  it("a download that fails, or is refused, shows the sentence it carries and the list again", async () => {
    const clone = cloneRoute();
    let refuse = false;
    launcherRoutes({
      "GET /api/launcher/github/login": () => json(SIGNED_IN),
      "GET /api/launcher/repos": listRoute,
      "POST /api/launcher/clone": (url, init) => (refuse ? json({ error: "folder-taken", message: "There is already a folder with that name and something else is in it. Move or rename it, then try again." }, 409) : clone.handler(url, init)),
    });
    draw();
    await waitFor(() => expect(options().length).toBe(REPOS.length));
    fireEvent.click(options()[0]!);
    await clone.line({ phase: "failed", text: "x", error: "disk-full", message: "There is not enough free space on this computer for the project. Free up some space and try again." });
    await clone.end();
    expect((await page.findByRole("alert")).textContent).toBe("There is not enough free space on this computer for the project. Free up some space and try again.");
    await waitFor(() => expect(options().length).toBe(REPOS.length));

    refuse = true;
    fireEvent.click(options()[1]!);
    await waitFor(() => expect(page.getByRole("alert").textContent).toMatch(/^There is already a folder with that name/));
    expect(document.body.textContent).not.toContain("folder-taken");
  });

  it("a sign-in GitHub no longer accepts goes back to signing in, with the route's sentence", async () => {
    launcherRoutes({
      "GET /api/launcher/github/login": () => json(SIGNED_IN),
      "GET /api/launcher/repos": () => json({ error: "signed-out", message: "Sign in with GitHub first. If you were signed in, GitHub no longer accepts that sign-in: sign in again." }, 401),
    });
    draw();
    expect((await page.findByRole("alert")).textContent).toMatch(/^Sign in with GitHub first/);
    expect(page.getByRole("button", { name: "Open a repo" })).toBeTruthy();
  });

  it("says when nothing matches, and Sign out returns to signing in", async () => {
    const { calls } = launcherRoutes({
      "GET /api/launcher/github/login": () => json(SIGNED_IN),
      "GET /api/launcher/repos": listRoute,
      "POST /api/launcher/github/logout": () => json(SIGNED_OUT),
    });
    draw();
    await waitFor(() => expect(options().length).toBe(REPOS.length));
    fireEvent.change(searchField(), { target: { value: "zzz" } });
    expect((await page.findByTestId("open-repo-empty")).textContent).toBe('No project of yours on GitHub matches "zzz".');
    fireEvent.click(page.getByRole("button", { name: "Sign out" }));
    await page.findByRole("button", { name: "Open a repo" });
    expect(calls).toContain("POST /api/launcher/github/logout");
  });
});
