// Sessions view (#1378): GET /api/session/overview, POST /api/session/discard and /star, rename and
// fork by id, and the handoff record POST /api/session/handoff leaves on the session. Real git; `gh`
// is a mocked CommandRunner (the real one is never run).
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as core from "@inspa/core";
import type { CommandRunner } from "@inspa/core";
import { createVariantsApi, type VariantsApi } from "./api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const FIXTURE = fileURLToPath(new URL("../../core/test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

let dir: string;
let repo: string;
let server: Server;
let base: string;
let api: VariantsApi;
let state: SessionState;
/** What the mocked `gh pr view` answers; null = gh isn't there. */
let pr: { state: string; reviewDecision: string } | null;
let ghCalls: string[][];

/** Real git; `gh` opens PR #9 and reports `pr` for it, or is missing. */
const run: CommandRunner = async (cmd, args, o) => {
  if (cmd !== "gh") return core.defaultRunner(cmd, args, o);
  ghCalls.push(args);
  if (!pr) return { code: 127, stdout: "", stderr: "spawn gh ENOENT" };
  if (args[0] === "--version") return { code: 0, stdout: "gh version 2.0.0", stderr: "" };
  if (args[0] === "auth") return { code: 0, stdout: "", stderr: "Logged in" };
  if (args[0] === "pr" && args[1] === "view")
    return { code: 0, stdout: JSON.stringify({ number: 9, url: "https://github.com/acme/app/pull/9", ...pr }), stderr: "" };
  return { code: 0, stdout: "https://github.com/acme/app/pull/9\n", stderr: "" };
};

async function start() {
  state = createSessionState(repo, { resume: false, prReader: core.ghPrReader(run) });
  api = createVariantsApi({
    root: repo,
    session: state,
    basePreview: async () => undefined,
    sessionHandoff: (s, o) => core.handoffSession(s, { ...o, run, screenshot: async () => [], gh: pr !== null }),
  });
  server = createServer((req, res) => {
    void api.handle(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

type SessionBody = { id: string; name: string; cur: number; steps: Array<{ n: number; star?: string }> } | null;
type Body = { ok?: boolean; reason?: string; error?: string; files?: string[]; discarded?: string; session?: SessionBody };
const post = async (p: string, body: unknown) => {
  const res = await fetch(`${base}/api/session/${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Body };
};
interface Card {
  id: string;
  name: string;
  current: boolean;
  openable: boolean;
  changes: number;
  steps: number;
  screens: string[];
  starred: Array<{ n: number; title: string; reason: string }>;
  status: string;
  label: string;
  branch?: string;
  pr?: { number: number; url?: string };
  changedSinceHandoff: boolean;
  changesSinceHandoff: number;
  check?: { findings: number; contrast: number } | { error: string };
  forkedFrom?: { id: string; step: number };
}
const overview = async () => ((await (await fetch(`${base}/api/session/overview`)).json()) as { sessions: Card[] }).sessions;

async function step(file: string, text: string, prompt: string, route?: string) {
  const s = await state.ensure();
  await writeFile(path.join(repo, file), text);
  await core.checkpoint(s, { kind: "prompt", prompt, src: `${file}:1`, component: "App", ...(route ? { route } : {}) });
}
const read = (file: string) => readFile(path.join(repo, file), "utf8");

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-session-overview-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  // A bare `origin`, so a handoff can push and the mocked gh can "open" the PR.
  git(dir, "init", "-q", "--bare", "origin.git");
  git(repo, "remote", "add", "origin", path.join(dir, "origin.git"));
  git(repo, "push", "-q", "origin", "main");
  pr = null;
  ghCalls = [];
});

afterEach(async () => {
  await api?.close();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  await rm(dir, { recursive: true, force: true });
});

describe("GET /api/session/overview (#1378)", () => {
  it("is empty before the first edit, and 405 for anything but GET", async () => {
    await start();
    expect(await overview()).toEqual([]);
    expect((await fetch(`${base}/api/session/overview`, { method: "POST" })).status).toBe(405);
  });

  it("a card has the name, change count, screens touched, design check and a Draft status", async () => {
    await start();
    await step("src/App.tsx", 'export const App = () => <h1 style={{ color: "#ff0000" }}>One</h1>;\n', "make the title red", "/invoices?state=empty");
    await step("src/Button.tsx", "export const Button = () => <button>Two</button>;\n", "relabel the button", "/settings");
    const [card, ...rest] = await overview();
    expect(rest).toEqual([]);
    expect(card).toMatchObject({
      name: "Design session",
      current: true,
      openable: true,
      changes: 2,
      steps: 2,
      screens: ["/invoices", "/settings"],
      starred: [],
      status: "draft",
      label: "Draft",
      changedSinceHandoff: false,
    });
    expect(card).not.toHaveProperty("pr");
    // The raw hex is off system: the same check the handoff sheet shows.
    expect(card!.check).toMatchObject({ findings: 1 });
    expect(ghCalls).toEqual([]);
  });

  it("the status follows the handoff and the PR: In review → Approved → Shipped, and Changed since handoff", async () => {
    pr = { state: "OPEN", reviewDecision: "" };
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "make the title one", "/invoices");

    const res = await fetch(`${base}/api/session/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { handoff: { prUrl: string } }).handoff.prUrl).toBe("https://github.com/acme/app/pull/9");
    // The handoff is recorded on the session, on disk.
    expect((await core.loadSession(repo, state.current()!.id)).handoff).toMatchObject({
      branch: "inspa/design-session",
      prUrl: "https://github.com/acme/app/pull/9",
      prNumber: 9,
      step: 1,
    });

    let [card] = await overview();
    expect(card).toMatchObject({
      status: "in-review",
      label: "In review",
      branch: "inspa/design-session",
      pr: { number: 9, url: "https://github.com/acme/app/pull/9" },
      changedSinceHandoff: false,
    });
    expect(ghCalls.at(-1)?.slice(0, 4)).toEqual(["pr", "view", "https://github.com/acme/app/pull/9", "--json"]);

    pr = { state: "OPEN", reviewDecision: "APPROVED" };
    [card] = await overview();
    expect(card).toMatchObject({ status: "approved", label: "Approved" });

    await step("src/Button.tsx", "export const Button = () => <button>Two</button>;\n", "relabel the button", "/invoices");
    [card] = await overview();
    expect(card).toMatchObject({ status: "approved", changes: 2, changedSinceHandoff: true, changesSinceHandoff: 1 });

    pr = { state: "MERGED", reviewDecision: "APPROVED" };
    [card] = await overview();
    expect(card).toMatchObject({ status: "shipped", label: "Shipped", pr: { number: 9 } });
  });

  it("without gh nothing was sent, so the session stays a draft", async () => {
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "make the title one");
    const res = await fetch(`${base}/api/session/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(((await res.json()) as { handoff: { prUrl: string | null } }).handoff.prUrl).toBeNull();
    const [card] = await overview();
    expect(card).toMatchObject({ status: "draft", label: "Draft", changedSinceHandoff: false });
    expect(card).not.toHaveProperty("pr");
  });

  it("lists every session, the canvas's first; one from another commit can't be opened", async () => {
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "one");
    const first = state.current()!.id;
    expect((await post("new", { name: "Second idea" })).status).toBe(200);
    const second = state.current()!.id;
    // A session saved from an older commit (the designer pulled since).
    const old = await core.createSession(repo, { name: "Before the pull" });
    await writeFile(path.join(repo, "extra.txt"), "x\n");
    git(repo, "add", "extra.txt");
    git(repo, "commit", "-q", "-m", "pulled");
    const cards = await overview();
    expect(cards[0]).toMatchObject({ id: second, current: true, openable: true });
    expect(cards.map((c) => c.id).sort()).toEqual([first, second, old.id].sort());
    expect(cards.find((c) => c.id === old.id)).toMatchObject({ current: false, openable: false, status: "draft" });
  });
});

describe("POST /api/session/star (#1378)", () => {
  it("stars a step with a reason; the card and GET /api/session show it; null removes it", async () => {
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "make the title one");
    await step("src/Button.tsx", "export const Button = () => <button>Two</button>;\n", "relabel the button");
    const res = await post("star", { n: 2, reason: "The label the team agreed on" });
    expect(res.status).toBe(200);
    expect(res.body.session!.steps[2]).toMatchObject({ n: 2, star: "The label the team agreed on" });
    expect((await overview())[0]!.starred).toEqual([{ n: 2, title: "relabel the button", reason: "The label the team agreed on" }]);

    expect((await post("star", { n: 2, reason: "  " })).status).toBe(400);
    expect((await post("star", { n: 0, reason: "the start" })).status).toBe(400);
    expect((await post("star", { n: 2 })).status).toBe(400);

    const off = await post("star", { n: 2, reason: null });
    expect(off.body.session!.steps[2]).not.toHaveProperty("star");
    expect((await overview())[0]!.starred).toEqual([]);
  });
});

describe("rename and fork by id (#1378)", () => {
  it("renames another session without touching the canvas's", async () => {
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "one");
    const first = state.current()!.id;
    await post("new", { name: "Second idea" });
    const res = await post("rename", { id: first, name: "Invoice polish" });
    expect(res.status).toBe(200);
    expect(res.body.session).toMatchObject({ name: "Second idea" });
    expect((await overview()).find((c) => c.id === first)!.name).toBe("Invoice polish");
    expect((await post("rename", { id: "nope", name: "x" })).status).toBe(404);
  });

  it("forks another session at its current step and opens the fork", async () => {
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "one");
    const first = state.current()!.id;
    await post("new", { name: "Second idea" });
    await step("src/App.tsx", "export const App = () => <h1>Other</h1>;\n", "other");
    const res = await post("fork", { id: first });
    expect(res.status).toBe(200);
    expect(res.body.session).toMatchObject({ cur: 1 });
    expect(await read("src/App.tsx")).toContain("One");
    const cards = await overview();
    expect(cards[0]).toMatchObject({ current: true, forkedFrom: { id: first, step: 1 }, status: "draft" });
    expect(cards).toHaveLength(3);
  });
});

describe("POST /api/session/discard (#1378)", () => {
  it("discards another session: its data goes, the files and the canvas's session stay", async () => {
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "one");
    const first = state.current()!;
    await post("new", { name: "Second idea" });
    await step("src/App.tsx", "export const App = () => <h1>Other</h1>;\n", "other");
    const res = await post("discard", { id: first.id });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, discarded: first.id, files: [] });
    expect(res.body.session).toMatchObject({ name: "Second idea", cur: 1 });
    expect(await read("src/App.tsx")).toContain("Other");
    expect(existsSync(path.join(repo, ".inspa", "sessions", `${first.id}.json`))).toBe(false);
    expect(git(repo, "for-each-ref", first.ref)).toBe("");
    expect((await overview()).map((c) => c.name)).toEqual(["Second idea"]);
    expect((await post("discard", { id: first.id })).status).toBe(404);
    expect((await post("discard", {})).status).toBe(400);
  });

  it("discarding the only session puts the files back to its start; the next edit starts a new session", async () => {
    await start();
    const before = await read("src/App.tsx");
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "one");
    const s = state.current()!;
    const res = await post("discard", { id: s.id });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ discarded: s.id, files: ["src/App.tsx"], session: null });
    expect(await read("src/App.tsx")).toBe(before);
    expect(state.current()).toBeUndefined();
    expect(await overview()).toEqual([]);
    await step("src/App.tsx", "export const App = () => <h1>Again</h1>;\n", "again");
    expect(state.current()!.id).not.toBe(s.id);
  });

  it("discarding the canvas's session moves the canvas to the other session", async () => {
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "one");
    const first = state.current()!.id;
    await post("new", { name: "Second idea" });
    await step("src/App.tsx", "export const App = () => <h1>Other</h1>;\n", "other");
    const second = state.current()!.id;
    const res = await post("discard", { id: second });
    expect(res.status).toBe(200);
    expect(res.body.session).toMatchObject({ id: first, cur: 1 });
    expect(res.body.files).toEqual(["src/App.tsx"]);
    expect(await read("src/App.tsx")).toContain("One");
    expect(state.current()!.id).toBe(first);
  });

  it("refuses (and discards nothing) when leaving the session would overwrite hand edits", async () => {
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "one");
    const s = state.current()!;
    await writeFile(path.join(repo, "src/App.tsx"), "export const App = () => <h1>By hand</h1>;\n");
    const res = await post("discard", { id: s.id });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ ok: false, reason: "conflict", files: ["src/App.tsx"] });
    expect(await read("src/App.tsx")).toContain("By hand");
    expect(state.current()!.id).toBe(s.id);
    expect(existsSync(path.join(repo, ".inspa", "sessions", `${s.id}.json`))).toBe(true);
  });

  it("a handoff branch outlives its discarded session", async () => {
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "one");
    await fetch(`${base}/api/session/handoff`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const s = state.current()!;
    expect((await post("discard", { id: s.id })).status).toBe(200);
    expect(git(repo, "show", "inspa/design-session:src/App.tsx")).toContain("One");
  });
});
