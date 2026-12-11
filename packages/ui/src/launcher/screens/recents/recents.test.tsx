// Recent projects (#1483): the list, one-click reopen, Remove from list, a missing folder with Locate…,
// and recording every open the shell starts.
import { cleanup, fireEvent, render, screen as page, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LauncherApi } from "../../api.js";
import { Launcher } from "../../Launcher.js";
import { screen as openFolder } from "../open-folder/index.js";
import { screens } from "../index.js";
import { screen, timeAgo, type Recent } from "./index.js";

afterEach(cleanup);

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const DAY = 24 * 3600 * 1000;
const SHOP: Recent = { path: "/work/shop", name: "shop", repo: "acme/shop", lastOpened: ago(2 * DAY + 60_000), framework: "vite", missing: false };
const BLOG: Recent = { path: "/work/blog", name: "blog", lastOpened: ago(5 * 60_000), framework: "next", missing: false };
const GONE: Recent = { path: "/old/site", name: "site", lastOpened: ago(40 * DAY), framework: "vite", missing: true };

/** A launcher server that keeps a list the way the real one does (newest first is the server's job). */
function fakeApi(initial: Recent[]) {
  let projects = [...initial];
  const posts: Array<[string, unknown]> = [];
  const api: LauncherApi = {
    get: vi.fn(async () => ({ projects })) as LauncherApi["get"],
    post: vi.fn(async (path: string, body: unknown) => {
      posts.push([path, body]);
      const b = body as { path: string; replaces?: string };
      if (path.endsWith("/remove")) projects = projects.filter((p) => p.path !== b.path);
      else
        projects = [
          { path: b.path, name: b.path.split("/").pop()!, lastOpened: new Date().toISOString(), framework: "vite", missing: false },
          ...projects.filter((p) => p.path !== b.path && p.path !== b.replaces),
        ];
      return { projects };
    }) as LauncherApi["post"],
    open: vi.fn(async () => ({ editorUrl: "http://127.0.0.1:4555/" })),
  };
  return { api, posts };
}

const rows = () => page.getAllByTestId("launcher-recent");

describe("recent projects", () => {
  it("is found in screens/ and sits after the open-folder screen", () => {
    expect(screens.map((s) => s.id)).toContain("recents");
    expect(screens.findIndex((s) => s.id === "recents")).toBeGreaterThan(screens.findIndex((s) => s.id === "open-folder"));
  });

  it("says how long ago in words", () => {
    const now = Date.parse("2026-11-14T12:00:00Z");
    expect(timeAgo("2026-11-12T11:00:00Z", now)).toBe("2 days ago");
    expect(timeAgo("2026-11-13T11:00:00Z", now)).toBe("yesterday");
    expect(timeAgo("2026-11-14T11:59:40Z", now)).toBe("just now");
    expect(timeAgo("2026-11-14T09:00:00Z", now)).toBe("3 hours ago");
    expect(timeAgo("2026-11-14T13:00:00Z", now)).toBe("just now"); // a clock that moved back
  });

  it("draws nothing until a project has been opened", async () => {
    const { api } = fakeApi([]);
    const { container } = render(<Launcher screens={[screen]} steps={[]} api={api} pickFolder={null} />);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/api/launcher/recents"));
    expect(page.queryByRole("heading", { name: "Recent projects" })).toBeNull();
    expect(container.querySelector('[data-screen="recents"]')!.childElementCount).toBe(0);
  });

  it("lists name, repo and how long ago, in the server's order, and one click reopens", async () => {
    const { api } = fakeApi([BLOG, SHOP]);
    const navigate = vi.fn();
    render(<Launcher screens={[screen]} steps={[]} api={api} navigate={navigate} pickFolder={null} />);
    await page.findByRole("heading", { name: "Recent projects" });
    expect(rows().map((r) => within(r).getAllByRole("button")[0]!.textContent)).toEqual(["blog5 minutes ago", "shopacme/shop · 2 days ago"]);

    fireEvent.click(page.getByRole("button", { name: /^shop/ }));
    expect(page.getByRole("heading", { name: "Opening shop" })).toBeTruthy();
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("http://127.0.0.1:4555/"));
    expect(api.open).toHaveBeenCalledWith("/work/shop", undefined);
  });

  it("lists a project of any framework the launcher opens the same way (#1423)", async () => {
    const kinds = ["cra", "webpack", "html", "react-router", "remix", "astro"];
    const { api } = fakeApi(
      kinds.map((framework, i) => ({ path: `/work/${framework}-app`, name: `${framework}-app`, lastOpened: ago((i + 1) * 60_000), framework, missing: false })),
    );
    render(<Launcher screens={[screen]} steps={[]} api={api} navigate={vi.fn()} pickFolder={null} />);
    await page.findByRole("heading", { name: "Recent projects" });
    expect(rows().map((r) => within(r).getAllByRole("button")[0]!.textContent)).toEqual(
      kinds.map((k, i) => `${k}-app${i + 1 === 1 ? "1 minute ago" : `${i + 1} minutes ago`}`),
    );
    expect(page.queryByText(/Folder not found/)).toBeNull();
  });

  it("records every open the shell starts, whichever screen started it", async () => {
    const { api, posts } = fakeApi([SHOP]);
    render(<Launcher screens={[openFolder, screen]} steps={[]} api={api} navigate={vi.fn()} pickFolder={null} />);
    await page.findByRole("heading", { name: "Recent projects" });
    fireEvent.change(page.getByLabelText("Folder path"), { target: { value: "/work/new-app" } });
    fireEvent.click(page.getByRole("button", { name: "Open a folder" }));
    await waitFor(() => expect(posts).toContainEqual(["/api/launcher/recents", { path: "/work/new-app" }]));
    await waitFor(() => expect(rows()[0]!.textContent).toContain("new-app"));
  });

  it("Remove from list asks only for the entry to be forgotten, and keeps focus in the list", async () => {
    const { api, posts } = fakeApi([BLOG, SHOP]);
    render(<Launcher screens={[screen]} steps={[]} api={api} pickFolder={null} />);
    await page.findByRole("heading", { name: "Recent projects" });
    fireEvent.click(page.getByRole("button", { name: "Remove blog from list" }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(posts).toEqual([["/api/launcher/recents/remove", { path: "/work/blog" }]]);
    expect(api.open).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(page.getByRole("button", { name: /^shop/ }));

    fireEvent.click(page.getByRole("button", { name: "Remove shop from list" }));
    await waitFor(() => expect(page.queryByRole("heading", { name: "Recent projects" })).toBeNull());
  });

  it("a folder that is gone is marked, cannot be opened by a click, and Locate… opens where it went (browser)", async () => {
    const { api, posts } = fakeApi([SHOP, GONE]);
    const navigate = vi.fn();
    render(<Launcher screens={[screen]} steps={[]} api={api} navigate={navigate} pickFolder={null} />);
    await page.findByRole("heading", { name: "Recent projects" });
    const gone = rows()[1]!;
    expect(gone.getAttribute("data-missing")).toBe("true");
    expect(gone.textContent).toContain("Folder not found: /old/site");
    expect(within(gone).queryByRole("button", { name: /^site/ })).toBeNull();
    expect(within(gone).getByRole("button", { name: "Remove site from list" })).toBeTruthy();

    fireEvent.click(within(gone).getByRole("button", { name: "Locate site…" }));
    const field = page.getByLabelText("Where site is now");
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: "/new/site" } });
    fireEvent.submit(field.closest("form")!);
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(api.open).toHaveBeenCalledWith("/new/site", undefined);
    expect(posts).toContainEqual(["/api/launcher/recents", { path: "/new/site", replaces: "/old/site" }]);
  });

  it("Locate… uses the desktop app's folder dialog when there is one", async () => {
    const { api, posts } = fakeApi([GONE]);
    const pickFolder = vi.fn(async () => "/picked/site");
    render(<Launcher screens={[screen]} steps={[]} api={api} navigate={vi.fn()} pickFolder={pickFolder} />);
    fireEvent.click(await page.findByRole("button", { name: "Locate site…" }));
    await waitFor(() => expect(api.open).toHaveBeenCalledWith("/picked/site", undefined));
    await waitFor(() => expect(posts).toContainEqual(["/api/launcher/recents", { path: "/picked/site", replaces: "/old/site" }]));
  });

  it("a launcher whose list cannot be read still shows the rest of the home", async () => {
    const api: LauncherApi = { get: vi.fn(async () => Promise.reject(new Error("down"))), post: vi.fn(), open: vi.fn() };
    render(<Launcher screens={[openFolder, screen]} steps={[]} api={api} pickFolder={null} />);
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    expect(page.getByRole("button", { name: "Open a folder" })).toBeTruthy();
    expect(page.queryByRole("alert")).toBeNull();
  });
});
