import { describe, expect, it } from "vitest";
import { findCommand, type HttpMethod } from "./index.js";

/** The answers below are shaped as cli `launcher/routes/devserver.ts`, `new-project.ts`, `repos.ts`, `pull.ts` and `routes/launcher.ts` send them. */
const cmd = (method: HttpMethod, path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

const folder = "/Users/dana/Inspa/acme/site";
const sha = "0123456789abcdef0123456789abcdef01234567";
const stopped = { path: folder, state: "stopped", url: null, reason: null, fix: null, editorUrl: null };

describe("launcher project commands", () => {
  it("are found by method and path", () => {
    expect(findCommand("GET", "/api/launcher/devserver")?.name).toBe("launcher.devServer");
    expect(findCommand("POST", "/api/launcher/devserver/session")?.name).toBe("launcher.devServerSession");
    expect(findCommand("POST", "/api/launcher/clone")?.name).toBe("launcher.clone");
    expect(findCommand("DELETE", "/api/launcher/clone")?.name).toBe("launcher.cancelClone");
    expect(findCommand("POST", "/api/launcher/pull/prepare")?.name).toBe("launcher.preparePull");
    expect(findCommand("POST", "/api/launcher")?.name).toBe("setup.openLauncher");
    expect(findCommand("GET", "/api/launcher")).toBeUndefined();
  });

  it("check the dev server's view, and the list without a folder", () => {
    const { request, response } = cmd("GET", "/api/launcher/devserver");
    expect(request.safeParse({}).success).toBe(true);
    expect(request.safeParse({ path: folder }).success).toBe(true);
    expect(request.safeParse({ path: "site" }).success).toBe(false);
    expect(response.safeParse(stopped).success).toBe(true);
    const crashed = {
      ...stopped,
      state: "crashed",
      url: "http://localhost:5173/",
      reason: "The app needs a setting that .env.local does not have yet.",
      fix: "Add STRIPE_KEY to .env.local in the project folder, then start again.",
      needsSettings: true,
      toolchain: { node: "22.11.0", nodeSource: "inspa", manager: "npm", managerVersion: null, note: null },
    };
    expect(response.safeParse(crashed).success).toBe(true);
    expect(response.safeParse({ servers: [stopped, crashed] }).success).toBe(true);
    expect(response.safeParse({ ...stopped, state: "stopping" }).success).toBe(false);
    expect(response.safeParse({ ...stopped, url: undefined }).success).toBe(false);

    const session = cmd("POST", "/api/launcher/devserver/session").response;
    expect(session.safeParse({ editorUrl: "http://127.0.0.1:4000/", server: { ...stopped, state: "running", url: "http://localhost:5173/", editorUrl: "http://127.0.0.1:4000/" } }).success).toBe(true);
    const cancel = cmd("POST", "/api/launcher/devserver/cancel").request;
    expect(cancel.safeParse({ path: folder, session: true, app: false }).success).toBe(true);
    expect(cancel.safeParse({ path: folder, session: "yes" }).success).toBe(false);
  });

  it("check the logs cursor", () => {
    const { request, response } = cmd("GET", "/api/launcher/devserver/logs");
    expect(request.safeParse({ path: folder, after: "12" }).success).toBe(true);
    expect(request.safeParse({ path: folder, after: "soon" }).success).toBe(false);
    expect(response.safeParse({ lines: ["VITE v6 ready"], next: 13 }).success).toBe(true);
    expect(response.safeParse({ lines: [], next: -1 }).success).toBe(false);
  });

  it("check a new project", () => {
    const { request, response } = cmd("POST", "/api/launcher/new");
    expect(request.safeParse({ prompt: "A habit tracker for small teams. Daily view.", kit: "blank" }).success).toBe(true);
    expect(request.safeParse({ name: "Landing", kit: "html" }).success).toBe(true);
    expect(request.safeParse({ prompt: "   " }).success, "nothing to name it from").toBe(false);
    expect(request.safeParse({ prompt: "A site", kit: "next" }).success).toBe(false);
    expect(response.safeParse({ path: "/Users/dana/Inspa/landing", name: "Landing", slug: "landing", prompt: "", kind: "html" }).success).toBe(true);
    expect(response.safeParse({ path: "/Users/dana/Inspa/habit", name: "Habit", slug: "habit", prompt: "Habit" }).success).toBe(true);
  });

  it("check repositories and a clone's stream, one line at a time", () => {
    const repos = cmd("GET", "/api/launcher/repos");
    expect(repos.request.safeParse({ q: "site", page: "2", perPage: "30" }).success).toBe(true);
    expect(repos.request.safeParse({ page: "two" }).success).toBe(false);
    const repo = { fullName: "acme/site", owner: "acme", name: "site", private: true, description: null, pushedAt: "2026-11-27T10:00:00Z", defaultBranch: "main", cloned: false, path: folder };
    expect(repos.response.safeParse({ repos: [repo], page: 1, hasMore: false, root: "/Users/dana/Inspa" }).success).toBe(true);

    const clone = cmd("POST", "/api/launcher/clone");
    expect(clone.request.safeParse({ fullName: "acme/site" }).success).toBe(true);
    expect(clone.request.safeParse({ fullName: "acme/site", dir: "/Users/dana/Work/site" }).success).toBe(true);
    for (const fullName of ["acme", "acme/site/x", "../site", "acme/.git", "acme/-x", "a b/site"]) {
      expect(clone.request.safeParse({ fullName }).success, fullName).toBe(false);
    }
    expect(clone.response.safeParse({ phase: "receiving", text: "Downloading 42%", percent: 42 }).success).toBe(true);
    expect(clone.response.safeParse({ phase: "done", text: "Already on this computer", path: folder, existing: true }).success).toBe(true);
    expect(clone.response.safeParse({ phase: "failed", text: "Stopped", error: "cancelled", message: "The download was stopped." }).success).toBe(true);
    expect(clone.response.safeParse({ phase: "unpacking", text: "Unpacking" }).success).toBe(false);
    expect(cmd("DELETE", "/api/launcher/clone").response.safeParse({ cancelled: false }).success).toBe(true);
  });

  it("check a pull request link field by field", () => {
    const { request } = cmd("POST", "/api/launcher/pull/describe");
    expect(request.safeParse({ host: "github.com", owner: "acme", repo: "site", pr: "12", branch: "feature/bolder", headSha: sha }).success).toBe(true);
    expect(request.safeParse({ owner: "acme", repo: "site", pr: 12, headRepo: "dana/site" }).success).toBe(true);
    expect(request.safeParse({ owner: "acme", repo: "site", branch: "main" }).success).toBe(true);
    expect(request.safeParse({ owner: "acme", repo: "site" }).success, "names a pull request or a branch").toBe(false);
    expect(request.safeParse({ host: "gitlab.com", owner: "acme", repo: "site", pr: 1 }).success).toBe(false);
    expect(request.safeParse({ owner: "acme", repo: "../x", pr: 1 }).success).toBe(false);
    expect(request.safeParse({ owner: "acme", repo: "site", pr: 0 }).success).toBe(false);
    for (const branch of ["-x", "a..b", "HEAD", "a/.hidden", "x.lock", "a//b", "a b"]) {
      expect(request.safeParse({ owner: "acme", repo: "site", branch }).success, branch).toBe(false);
    }
    expect(request.safeParse({ owner: "acme", repo: "site", pr: 1, headSha: "abc" }).success).toBe(false);

    const prepare = cmd("POST", "/api/launcher/pull/prepare").request;
    expect(prepare.safeParse({ host: "github.com", owner: "acme", repo: "site", pr: "12", confirmedSha: sha, mode: "worktree" }).success).toBe(true);
    expect(prepare.safeParse({ owner: "acme", repo: "site", pr: 12, mode: "elsewhere" }).success).toBe(false);

    const trust = cmd("POST", "/api/launcher/pull/trust");
    expect(trust.request.safeParse({ owner: "acme", repo: "site", trusted: true }).success).toBe(true);
    expect(trust.request.safeParse({ owner: "acme", repo: "site", trusted: "yes" }).success).toBe(false);
    expect(trust.response.safeParse({ trusted: true }).success).toBe(true);
  });

  it("check the confirmation and the prepare stream", () => {
    const description = {
      owner: "acme",
      repo: "site",
      fullName: "acme/site",
      pr: 12,
      url: "https://github.com/acme/site/pull/12",
      title: "Bolder buttons",
      author: "dana",
      fork: false,
      headRepo: "acme/site",
      branch: "feature/bolder",
      headSha: sha,
      baseBranch: "main",
      state: "open",
      moved: false,
      canPush: true,
      checked: true,
      local: { path: folder, dirty: false, from: "recents" },
      cloneTo: folder,
      worktree: "/Users/dana/.inspa/pull-requests/acme/site/pr-12",
      trusted: true,
      warning: "short",
    };
    const { response } = cmd("POST", "/api/launcher/pull/describe");
    expect(response.safeParse(description).success).toBe(true);
    const unchecked = { ...description, title: null, author: null, url: null, state: null, checked: false, notice: "Inspa could not ask GitHub.", local: null, warning: "full" };
    expect(response.safeParse(unchecked).success).toBe(true);
    expect(response.safeParse({ ...description, warning: "none" }).success).toBe(false);

    const step = cmd("POST", "/api/launcher/pull/prepare").response;
    expect(step.safeParse({ phase: "fetch", text: "Getting the pull request's commits", percent: 30 }).success).toBe(true);
    expect(step.safeParse({ phase: "done", text: "Ready", path: "/Users/dana/.inspa/pull-requests/acme/site/pr-12", sha, moved: true, notes: ["The pull request has new commits since the link."] }).success).toBe(true);
    expect(step.safeParse({ phase: "failed", text: "Could not open it", message: "Something else is in the pull request's folder." }).success).toBe(true);
    expect(step.safeParse({ phase: "install", text: "Installing" }).success).toBe(false);
  });

  it("check the editor's way back to the launcher", () => {
    const { request, response } = cmd("POST", "/api/launcher");
    expect(request.safeParse({}).success).toBe(true);
    expect(response.safeParse({ url: "http://127.0.0.1:47800/" }).success).toBe(true);
    expect(response.safeParse({}).success).toBe(false);
  });
});
