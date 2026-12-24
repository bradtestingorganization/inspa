// POST /api/session/handoff (#221): the whole design session → one handoff branch, with
// real git and the real handoffSession(), a mocked `gh` and mocked screenshots/preview.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as core from "@inspa/core";
import type { CommandRunner, SessionHandoffOptions } from "@inspa/core";
import { HandoffStatusSchema } from "@inspa/protocol";
import { createGithubAccount } from "./github-account.js";
import { createHandoffStatus } from "./handoff-status.js";
import { createVariantsApi, type BasePreviewFn, type VariantsApi } from "./api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const FIXTURE = fileURLToPath(new URL("../../core/test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;
let server: Server;
let base: string;
let api: VariantsApi;
let state: SessionState;
let calls: SessionHandoffOptions[];
let previews: { started: number; stopped: number };
let gh: "missing" | "ok";

/** Real git; `gh` is missing (→ manual steps) or opens PR #9. */
const run: CommandRunner = async (cmd, args, o) => {
  if (cmd === "gh") {
    if (gh === "missing") return { code: 127, stdout: "", stderr: "spawn gh ENOENT" };
    if (args[0] === "--version") return { code: 0, stdout: "gh version 2.0.0", stderr: "" };
    if (args[0] === "auth") return { code: 0, stdout: "", stderr: "Logged in" };
    if (args[0] === "repo") return { code: 0, stdout: "WRITE\n", stderr: "" };
    return { code: 0, stdout: "https://github.com/acme/app/pull/9\n", stderr: "" };
  }
  return core.defaultRunner(cmd, args, o);
};

async function start(basePreview?: BasePreviewFn) {
  state = createSessionState(repo, { resume: false });
  api = createVariantsApi({
    root: repo,
    beforeUrl: "http://localhost:5173/",
    session: state,
    prReader: null,
    basePreview:
      basePreview ??
      (async () => {
        previews.started++;
        return { url: "http://localhost:6000/", stop: async () => void previews.stopped++ };
      }),
    sessionHandoff: (s, o) => {
      calls.push(o);
      return core.handoffSession(s, { ...o, run, screenshot: async () => undefined, gh: gh === "ok" });
    },
  });
  server = createServer((req, res) => {
    void api.handle(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const post = (p: string, body: unknown) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** Make step n: write `file` and checkpoint it as a prompt step. */
async function step(file: string, text: string, prompt: string) {
  const s = await state.ensure();
  await writeFile(path.join(repo, file), text);
  await core.checkpoint(s, { kind: "prompt", prompt, src: `${file}:1`, component: "App" });
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-session-handoff-api-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  calls = [];
  previews = { started: 0, stopped: 0 };
  gh = "missing";
});

afterEach(async () => {
  await api?.close();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  await rm(dir, { recursive: true, force: true });
});

describe("POST /api/session/handoff (#221)", () => {
  it("hands off both steps on one branch, with manual steps when gh is missing; files untouched", async () => {
    // Without a remote there is nowhere to send it, and no pictures are taken.
    const bare = path.join(dir, "remote.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
    git(repo, "remote", "add", "origin", bare);
    git(repo, "push", "-q", "origin", "main");
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "make the title one");
    await step("src/Button.tsx", "export const Button = () => <button>Two</button>;\n", "relabel the button");
    const status = git(repo, "status", "--porcelain");
    const head = git(repo, "rev-parse", "HEAD");

    const res = await post("/api/session/handoff", { notes: "Both read better" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { kept: string; handoff: Record<string, unknown> };
    expect(body.kept).toBe("inspa/design-session");
    expect(body.handoff).toMatchObject({ branch: "inspa/design-session", prUrl: null, excluded: [] });
    expect(typeof body.handoff["manualSteps"]).toBe("string");
    expect((body.handoff["steps"] as { n: number }[]).map((st) => st.n)).toEqual([1, 2]);

    expect(git(repo, "show", "inspa/design-session:src/App.tsx")).toContain("One");
    expect(git(repo, "show", "inspa/design-session:src/Button.tsx")).toContain("Two");
    expect(git(repo, "status", "--porcelain")).toBe(status);
    expect(git(repo, "rev-parse", "HEAD")).toBe(head);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      baseRef: "main",
      notes: "Both read better",
      exclude: [],
      afterUrl: "http://localhost:5173/",
    });
    expect(previews).toEqual({ started: 1, stopped: 1 });
  });

  it("Create PR rebuilds a design-system site built before (#1509)", async () => {
    await start();
    const ds = path.join(repo, ".inspa", "design-system");
    await mkdir(ds, { recursive: true });
    await writeFile(path.join(ds, "index.html"), "stale");
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "make the title one");

    const res = await post("/api/session/handoff", { notes: "Reads better" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { designSystem?: { dir: string; files: string[]; url: string | null } };
    expect(body.designSystem).toMatchObject({ dir: ".inspa/design-system" });
    expect(body.designSystem!.files).toContain("index.html");
    expect(await readFile(path.join(ds, "index.html"), "utf8")).not.toBe("stale");
    expect(calls[0]!.notes).toBe("Reads better");
  });

  it("Create PR leaves a design-system site that was never built alone (#1509)", async () => {
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "make the title one");
    const res = await post("/api/session/handoff", {});
    expect(res.status).toBe(200);
    expect(((await res.json()) as Record<string, unknown>).designSystem).toBeUndefined();
    expect(existsSync(path.join(repo, ".inspa", "design-system"))).toBe(false);
    expect(calls[0]!.notes).toBeUndefined();
  });

  it("passes the canvas's flow reports on for the PR body, and refuses anything that isn't one (#1379)", async () => {
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "make the title one");
    const report = {
      name: "Pay an invoice",
      summary: { steps: 2, branches: 1, deadEnds: 0 },
      rows: [
        { step: "/invoices", live: "shown", loading: "missing", empty: "shown", error: "shown", offSystem: 2, changed: "in this session" },
        { step: "/settings", live: "shown", loading: "not checked", empty: "n/a", error: "missing", offSystem: "lots", changed: 7, deadEnd: true },
      ],
    };
    const res = await post("/api/session/handoff", { flowReports: [report] });
    expect(res.status).toBe(200);
    expect(calls[0]!.flowReports).toEqual([
      {
        name: "Pay an invoice",
        summary: { steps: 2, branches: 1, deadEnds: 0 },
        rows: [
          { step: "/invoices", live: "shown", loading: "missing", empty: "shown", error: "shown", offSystem: 2, changed: "in this session" },
          { step: "/settings", live: "shown", loading: "not checked", empty: "n/a", error: "missing", offSystem: null, changed: "—", deadEnd: true },
        ],
      },
    ]);
    // A state cell must be one of the report's own words: nothing else reaches the PR body.
    const bad = await post("/api/session/handoff", { flowReports: [{ ...report, rows: [{ ...report.rows[0], live: "<img src=x>" }] }] });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toContain("flowReports");
    expect((await post("/api/session/handoff", { flowReports: "nope" })).status).toBe(400);
    expect(calls).toHaveLength(1);
  });

  it("leaves unticked steps out (exclude) and shows the PR link when gh works", async () => {
    gh = "ok";
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "make the title one");
    await step("src/Button.tsx", "export const Button = () => <button>Two</button>;\n", "relabel the button");
    const res = await post("/api/session/handoff", { exclude: [1], commitPerStep: true });
    // With gh the branch is pushed first; there's no remote here, so it fails into manual steps…
    const body = (await res.json()) as { handoff: Record<string, unknown> };
    expect(res.status).toBe(200);
    expect(body.handoff["excluded"]).toEqual([1]);
    expect(calls[0]).toMatchObject({ exclude: [1], commitPerStep: true });
    expect(git(repo, "show", "inspa/design-session:src/App.tsx")).not.toContain("One");
    expect(git(repo, "show", "inspa/design-session:src/Button.tsx")).toContain("Two");
    // …and the live session still has both steps.
    expect(state.current()!.cur).toBe(2);
    expect(await readFile(path.join(repo, "src/App.tsx"), "utf8")).toContain("One");
  });

  it("opens the draft PR when the push and gh work", async () => {
    gh = "ok";
    const bare = path.join(dir, "remote.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
    git(repo, "remote", "add", "origin", bare);
    git(repo, "push", "-q", "origin", "main");
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "make the title one");
    const res = await post("/api/session/handoff", {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ handoff: { prUrl: "https://github.com/acme/app/pull/9" } });
  });

  it("push: pushes the branch, opens no PR and remembers the branch for the session card (#1067)", async () => {
    gh = "ok";
    const bare = path.join(dir, "remote.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
    git(repo, "remote", "add", "origin", bare);
    git(repo, "push", "-q", "origin", "main");
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "make the title one");
    const res = await post("/api/session/handoff", { push: true });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { handoff: Record<string, unknown>; kept: string };
    expect(json.kept).toBe("inspa/design-session");
    expect(json.handoff).toMatchObject({ branch: "inspa/design-session", pushed: true, prUrl: null, prTitle: expect.any(String) });
    expect(json.handoff["prBody"]).toContain("## Steps");
    expect(calls[0]).toMatchObject({ push: true });
    expect(git(bare, "show", "inspa/design-session:src/App.tsx")).toContain("One");
    const status = await core.sessionStatus(state.current()!, null);
    expect(status).toMatchObject({ status: "handed-off", branch: "inspa/design-session", changesSinceHandoff: 0 });
    expect(status.pr).toBeUndefined();
  });

  it("push: a session handed off with a PR adds to that PR's branch, and the card has no changes left (#1067)", async () => {
    gh = "ok";
    const bare = path.join(dir, "remote.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
    git(repo, "remote", "add", "origin", bare);
    git(repo, "push", "-q", "origin", "main");
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "make the title one");
    expect((await post("/api/session/handoff", {})).status).toBe(200); // the draft PR, #9
    const first = git(bare, "rev-parse", "inspa/design-session");
    await step("src/Button.tsx", "export const Button = () => <button>Two</button>;\n", "second");
    expect((await core.sessionStatus(state.current()!, null)).changesSinceHandoff).toBe(1);
    const res = await post("/api/session/handoff", { push: true });
    expect(res.status).toBe(200);
    const { handoff } = (await res.json()) as { handoff: Record<string, unknown> };
    expect(handoff).toMatchObject({ pushed: true, prUrl: "https://github.com/acme/app/pull/9", addedToPr: "https://github.com/acme/app/pull/9" });
    expect(handoff["compareUrl"]).toBeUndefined();
    // A fast-forward of what the PR had: its history stays, the new step is on it.
    expect(git(bare, "rev-parse", "inspa/design-session^")).toBe(first);
    expect(git(bare, "show", "inspa/design-session:src/Button.tsx")).toContain("Two");
    const status = await core.sessionStatus(state.current()!, null);
    expect(status).toMatchObject({ changedSinceHandoff: false, changesSinceHandoff: 0, pr: { number: 9 } });
  });

  it("push: a failed push answers the manual steps and leaves the card as it was (#1067)", async () => {
    git(repo, "remote", "add", "origin", path.join(dir, "nowhere.git"));
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "first");
    const res = await post("/api/session/handoff", { push: true });
    expect(res.status).toBe(200);
    const { handoff } = (await res.json()) as { handoff: Record<string, unknown> };
    expect(handoff["pushed"]).toBeUndefined();
    expect(handoff["manualReason"]).toBe("Pushing the branch failed, so nothing was pushed.");
    expect(handoff["manualSteps"]).toContain("git push -u origin inspa/design-session");
    expect((await core.sessionStatus(state.current()!, null)).status).toBe("draft");
    expect((await post("/api/session/handoff", { push: "yes" })).status).toBe(400);
  });

  it("answers 409 conflict with the files when an unticked step is built on by a later one", async () => {
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "first");
    await step("src/App.tsx", "export const App = () => <h1>One and two</h1>;\n", "second");
    const res = await post("/api/session/handoff", { exclude: [1] });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { ok: boolean; reason: string; files: string[]; error: string };
    expect(body).toMatchObject({ ok: false, reason: "conflict", files: ["src/App.tsx"] });
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
    expect(previews.started).toBe(previews.stopped);
  });

  it("goes ahead without screenshots when the base preview can't start", async () => {
    await start(async () => {
      throw new Error("no dev server");
    });
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "first");
    const res = await post("/api/session/handoff", {});
    expect(res.status).toBe(200);
    expect(((await res.json()) as { handoff: Record<string, unknown> }).handoff["screenshotsSkipped"]).toBeTruthy();
  });

  it("rejects bad requests and empty sessions", async () => {
    await start();
    expect((await post("/api/session/handoff", {})).status).toBe(409); // no steps yet
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "first");
    expect((await post("/api/session/handoff", { exclude: "1" })).status).toBe(400);
    expect((await post("/api/session/handoff", { exclude: [3] })).status).toBe(400);
    const all = await post("/api/session/handoff", { exclude: [1] });
    expect(all.status).toBe(400);
    expect(((await all.json()) as { error: string }).error).toMatch(/tick at least one/);
  });

  it("the default base preview makes a detached worktree at the base and removes it on stop", async () => {
    writeFileSync(path.join(repo, ".git", "info", "exclude"), ".env.local\n.inspa/\n");
    writeFileSync(path.join(repo, ".env.local"), "SITE=here\n");
    const seen: string[] = [];
    const preview = (await import("./api.js")).worktreePreview(async ({ cwd, port }) => {
      seen.push(cwd);
      return { url: `http://localhost:${port}/`, stop: async () => undefined };
    });
    const commit = git(repo, "rev-parse", "HEAD");
    const p = (await preview(repo, commit))!;
    expect(seen).toHaveLength(1);
    expect(git(seen[0]!, "rev-parse", "HEAD")).toBe(commit);
    expect(readFileSync(path.join(seen[0]!, ".env.local"), "utf8")).toBe("SITE=here\n");
    expect(git(repo, "branch", "--list")).toBe("* main");
    await p.stop();
    expect(existsSync(seen[0]!)).toBe(false);
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
  });
});

describe("designer notes API → session handoff (#290)", () => {
  it("adds, edits, syncs and deletes notes; ticked notes go to the handoff, unticked ones don't", async () => {
    await start();
    expect(await (await fetch(base + "/api/session/notes")).json()).toEqual({ notes: [], you: "T" }); // you: the git user (user.name "T")
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "make the title one");

    const a = (await (await post("/api/session/notes", { src: "src/App.tsx:1:22", component: "App", route: "/", text: "kept it short" })).json()) as {
      ok: boolean;
      note: { id: string; n: number };
    };
    expect(a).toMatchObject({ ok: true, note: { n: 1 } });
    const b = (await (await post("/api/session/notes", { src: "src/Button.tsx:1:1", text: "leave out" })).json()) as { note: { id: string } };
    expect((await post("/api/session/notes", { src: "src/App.tsx:1:1", text: "" })).status).toBe(400);

    const ed = await post("/api/session/notes/update", { id: a.note.id, text: "kept the title short on purpose" });
    expect(ed.status).toBe(200);
    expect((await post("/api/session/notes/update", { id: "nope", text: "x" })).status).toBe(404);

    const sync = (await (await post("/api/session/notes/sync", { present: ["src/Button.tsx:1:1"], route: "/" })).json()) as { notes: { detached?: boolean }[] };
    expect(sync.notes.map((x) => !!x.detached)).toEqual([true, false]);
    // Kept across a UI reload: GET reads them back from .inspa/.
    const listed = (await (await fetch(base + "/api/session/notes")).json()) as { notes: { text: string }[] };
    expect(listed.notes.map((x) => x.text)).toEqual(["kept the title short on purpose", "leave out"]);

    const res = await post("/api/session/handoff", { excludeNotes: [b.note.id] });
    expect(res.status).toBe(200);
    expect(calls[0]!.pinnedNotes!.map((x) => x.text)).toEqual(["kept the title short on purpose"]);
    expect((await post("/api/session/handoff", { excludeNotes: "x" })).status).toBe(400);

    const del = (await (await post("/api/session/notes/delete", { id: b.note.id })).json()) as { notes: unknown[] };
    expect(del.notes).toHaveLength(1);

    // A new session starts with no notes.
    await post("/api/session/new", { name: "Next" });
    expect(await (await fetch(base + "/api/session/notes")).json()).toEqual({ notes: [], you: "T" }); // you: the git user (user.name "T")
  });
});

describe("GET /api/session/handoff", () => {
  const status = async () => HandoffStatusSchema.parse(await (await fetch(base + "/api/session/handoff")).json());

  it("says where it goes, then what came of it; a change to the session starts afresh", async () => {
    gh = "ok";
    const bare = path.join(dir, "remote.git");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", bare]);
    git(repo, "remote", "add", "origin", bare);
    git(repo, "push", "-q", "origin", "main");
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "first");
    expect(await status()).toEqual({ into: "main", repo: null, hosted: true, progress: null, connect: null });
    expect((await post("/api/session/handoff", { title: "Calmer title", draft: false, pictures: false })).status).toBe(200);
    expect(calls[0]).toMatchObject({ title: "Calmer title", draft: false, pictures: false });
    const url = "https://github.com/acme/app/pull/9";
    const done = await status();
    expect(done).toMatchObject({
      pr: { number: 9, url, open: true, changed: false },
      progress: { state: "done", step: "open", draft: false, branch: "inspa/design-session", result: { prUrl: url, pushed: true } },
    });
    expect(done.progress!.lines).toBeGreaterThan(0);
    await step("src/Button.tsx", "export const Button = () => <button>Two</button>;\n", "second");
    expect(await status()).toMatchObject({ pr: { changed: true }, progress: null });
  });

  it("no remote: plain words with nothing git printed, and the changes to save", async () => {
    gh = "ok";
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "first");
    expect((await post("/api/session/handoff", {})).status).toBe(200);
    const { result } = (await status()).progress!;
    expect(result).toMatchObject({ pushed: false, problem: "no-remote" });
    expect(result!.reason).toMatch(/isn't on GitHub yet/);
    expect(result!.details).toBeUndefined();
    expect(result!.patch).toContain("App.tsx");
  });

  it("GitHub not connected: nothing is sent or recorded, and the changes come as a patch that applies", async () => {
    git(repo, "remote", "add", "origin", "https://github.com/acme/app.git");
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "first");
    // The test's runner has no gh; `gh: false` (its default here) is another refusal.
    const connected = calls;
    api = createVariantsApi({
      root: repo,
      beforeUrl: "http://localhost:5173/",
      session: state,
      prReader: null,
      basePreview: async () => ({ url: "http://localhost:6000/", stop: async () => undefined }),
      sessionHandoff: (s, o) => core.handoffSession(s, { ...o, run, screenshot: async () => [] }),
    });
    expect((await post("/api/session/handoff", {})).status).toBe(200);
    expect(connected).toEqual([]);
    const { repo: name, pr, progress } = await status();
    expect({ name, pr }).toEqual({ name: "acme/app", pr: undefined });
    expect(progress).toMatchObject({ state: "done", step: "push", result: { prUrl: null, pushed: false, needsGithub: "install" } });
    const file = path.join(dir, "changes.patch");
    await writeFile(file, progress!.result!.patch!);
    git(repo, "stash", "-q");
    git(repo, "apply", file);
    expect(await readFile(path.join(repo, "src/App.tsx"), "utf8")).toContain("One");
    expect(state.current()!.handoff).toBeUndefined();
  });

  it("connect: the sign-in's code and address, then connected", async () => {
    let finish = (_: { code: number | null }) => {};
    const routes = createHandoffStatus({
      root: repo,
      session: () => undefined,
      into: async () => "main",
      prReader: null,
      github: createGithubAccount({
        login: (_cmd, onLine) => {
          onLine("! First copy your one-time code: AB12-CD34");
          onLine("Open this URL to continue in your web browser: https://github.com/login/device");
          return new Promise((r) => (finish = r));
        },
      }),
    });
    server = createServer((req, res) => void routes.handle(req, res, req.url!));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await post("/api/session/handoff/connect", {})).status).toBe(200);
    expect((await status()).connect).toEqual({ state: "waiting", code: "AB12-CD34", url: "https://github.com/login/device" });
    finish({ code: 0 });
    await expect.poll(async () => (await status()).connect).toEqual({ state: "connected" });
  });
});
