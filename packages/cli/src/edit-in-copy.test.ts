// Several agents at once: `POST /api/edit { background: true }` works in its own copy of the app, and its change lands as
// one step beside what else is going.
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentAdapter, EditTask } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEditApi, MAX_COPIES } from "./edit-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const page = (name: string) =>
  `export function ${name}() {\n  return (\n    <main className="plain">\n      <p>1</p>\n      <p>2</p>\n      <p>3</p>\n      <h1>${name}</h1>\n    </main>\n  );\n}\n`;
const FILES = ["Home", "About", "Team", "Shop", "Blog"];
const rel = (name: string) => `src/${name}.tsx`;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;
let server: Server;
let base: string;
let session: SessionState;
let tasks: Array<{ prompt: string; cwd: string }>;
/** The run of each prompt, once it has started. */
const ids = new Map<string, string>();
/** What lets the agent with that prompt finish. */
let release: Map<string, () => void>;

/** "Home big": the class of Home's main becomes "big". It writes once it is released. */
const agent: AgentAdapter = {
  name: "scripted",
  async run(task: EditTask, opts) {
    const said = /(\w+) (\w+)/.exec(task.prompt)!;
    tasks.push({ prompt: task.prompt, cwd: opts.cwd });
    await new Promise<void>((go, stop) => {
      release.set(said[0], go);
      opts.signal?.addEventListener("abort", () => stop(new Error("stopped")));
    });
    const file = rel(said[1]!);
    const abs = path.join(opts.cwd, file);
    await opts.beforeWrite?.(file);
    await writeFile(abs, (await readFile(abs, "utf8")).replace(/className="[^"]*"/, `className="${said[2]}"`));
    await opts.afterWrite?.(file);
    opts.onEvent?.({ type: "file-changed", message: `Edited ${file}`, file });
    return { changedFiles: [file], summary: `Made ${said[1]} ${said[2]}`, announced: true };
  },
};

const post = (p: string, body: unknown) =>
  fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

type Line = { type: string; step?: number; jobId?: string; reason?: string; message?: string; event?: { message: string } };
/** Asks for a change; resolves with every line of its stream. */
async function ask(prompt: string, more: Record<string, unknown> = {}): Promise<Line[]> {
  const res = await fetch(`${base}/api/edit`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify({ selection: { src: `${rel(prompt.split(" ")[0]!)}:3:5`, tag: "main" }, prompt, ...more }),
  });
  if (!res.ok) return [{ type: "refused", ...((await res.json()) as object) }];
  let text = "";
  for await (const part of res.body!.pipeThrough(new TextDecoderStream())) {
    text += part;
    const id = /"started","jobId":"([^"]+)"/.exec(text)?.[1];
    if (id) ids.set(prompt, id);
  }
  return text
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Line);
}
async function until(ok: () => boolean) {
  const end = Date.now() + 10_000;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 15));
  }
}
/** Lets the agent asked `prompt` write, once it has started. */
async function go(prompt: string) {
  await until(() => release.has(prompt));
  release.get(prompt)!();
  release.delete(prompt);
}
const read = (name: string) => readFile(path.join(repo, rel(name)), "utf8");
/** Every copy is removed. */
const gone = () => until(() => readdirSync(path.join(repo, ".inspa", "worktrees")).length === 0);

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-in-copy-"));
  repo = path.join(dir, "repo");
  await mkdir(path.join(repo, "src"), { recursive: true });
  for (const f of FILES) await writeFile(path.join(repo, rel(f)), page(f));
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  tasks = [];
  release = new Map();
  session = createSessionState(repo, { resume: false });
  const handle = createEditApi({ root: repo, agent: () => agent, session });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!handle(req, res, url.pathname)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const [, end] of release) end();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe("POST /api/edit { background }", () => {
  it("two agents work at once, away from the app's files, and each lands as its own step", async () => {
    const home = ask("Home big", { background: true });
    const about = ask("About calm", { background: true });
    await until(() => tasks.length === 2);
    expect(new Set(tasks.map((t) => t.cwd)).size).toBe(2);
    expect(tasks.some((t) => path.resolve(t.cwd) === path.resolve(repo))).toBe(false);
    await go("About calm");
    expect((await about).at(-1)).toMatchObject({ type: "done", step: 1 });
    expect(await read("About")).toContain('"calm"');
    expect(await read("Home")).toContain('"plain"');
    await go("Home big");
    expect((await home).at(-1)).toMatchObject({ type: "done", step: 2 });
    expect(await read("Home")).toContain('"big"');
    expect(
      session
        .current()!
        .checkpoints.slice(1)
        .map((c) => c.prompt),
    ).toEqual(["About calm", "Home big"]);
    await gone();
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it("waits for the agent in the app's own files, and doesn't take its half-written change", async () => {
    const front = ask("Home big");
    await until(() => tasks.length === 1);
    const back = ask("About calm", { background: true });
    await go("About calm");
    await new Promise((r) => setTimeout(r, 300));
    expect(await read("About")).toContain('"plain"');
    await go("Home big");
    expect((await front).at(-1)).toMatchObject({ type: "done", step: 1 });
    const lines = await back;
    expect(lines.at(-1)).toMatchObject({ type: "done", step: 2 });
    expect(lines.some((l) => l.event?.message.startsWith("Done. Waiting"))).toBe(true);
    expect(await read("About")).toContain('"calm"');
  });

  it("keeps what someone saved meanwhile as its own step", async () => {
    const back = ask("Home big", { background: true });
    await until(() => tasks.length === 1);
    await writeFile(path.join(repo, rel("Home")), page("Home").replace("<h1>Home", "<h1>Welcome"));
    await go("Home big");
    expect((await back).at(-1)).toMatchObject({ type: "done", step: 2 });
    expect(await read("Home")).toContain('"big"');
    expect(await read("Home")).toContain("<h1>Welcome");
    expect(session.current()!.checkpoints.map((c) => c.kind)).toEqual(["manual", "manual", "prompt"]);
  });

  it("makes the change again when the same line changed meanwhile, then says so if that clashes too", async () => {
    const save = (cls: string) => writeFile(path.join(repo, rel("Home")), page("Home").replace("plain", cls));
    const back = ask("Home big", { background: true });
    await until(() => tasks.length === 1);
    await save("mine");
    await go("Home big");
    await until(() => tasks.length === 2);
    expect(tasks[1]!.prompt).toContain("someone changed the same lines");
    await go("Home big");
    const lines = await back;
    expect(lines.at(-1)).toMatchObject({ type: "done" });
    expect(lines.filter((l) => l.type === "started")).toHaveLength(1);
    expect(new Set(lines.flatMap((l) => l.jobId ?? [])).size).toBe(1);
    expect(await read("Home")).toContain('"big"');

    const next = ask("About calm", { background: true });
    for (const n of [4, 5]) {
      await until(() => tasks.length === n - 1);
      await writeFile(path.join(repo, rel("About")), page("About").replace("plain", `mine${n}`));
      await go("About calm");
    }
    expect((await next).at(-1)).toMatchObject({ type: "error", reason: "agent-failed" });
    expect(await read("About")).toContain('"mine5"');
    await gone();
  });

  it("stops one without touching the others, and takes no more than it can", async () => {
    const all = FILES.slice(0, MAX_COPIES).map((f) => ask(`${f} big`, { background: true }));
    await until(() => tasks.length === MAX_COPIES);
    expect((await ask("Blog big", { background: true }))[0]).toMatchObject({ type: "refused", reason: "busy" });
    await post("/api/edit/cancel", { runId: ids.get("Home big") });
    expect((await all[0]!).at(-1)).toMatchObject({ type: "error", reason: "cancelled" });
    for (const f of FILES.slice(1, MAX_COPIES)) await go(`${f} big`);
    const ends = await Promise.all(all);
    expect(ends.filter((l) => l.at(-1)!.type === "done")).toHaveLength(MAX_COPIES - 1);
    expect(await read("Home")).toContain('"plain"');
  });
});
