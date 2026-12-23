// A multi-select across files over `POST /api/edit` (#1367): one agent call per file at the same
// time, landing as ONE session step with one undo; and "their components" targets (#1368).
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, type AgentAdapter } from "@inspa/core";
import { createEditApi, NDJSON, parseEditRequest } from "./edit-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const FIXTURE = fileURLToPath(new URL("../../core/test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;
let server: Server;
let base: string;
let state: SessionState;
let agent: AgentAdapter;
let installed: string[];

type Ev = Record<string, unknown> & { type: string };
type Step = {
  n: number;
  kind: string;
  prompt?: string;
  summary?: string;
  src?: string;
  files?: string[];
  also?: unknown[];
  timing?: { groups?: Array<{ file: string; ok: boolean }> };
};

async function edit(body: unknown): Promise<Ev[]> {
  const res = await fetch(`${base}/api/edit`, { method: "POST", headers: { "content-type": "application/json", accept: NDJSON }, body: JSON.stringify(body) });
  expect(res.status).toBe(200);
  return (await res.text())
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Ev);
}
const session = async () => ((await (await fetch(`${base}/api/session`)).json()) as { session: { cur: number; steps: Step[] } | null }).session!;

/** <h1> and <p> in App.tsx, <button> in Button.tsx, <span> in Badge.tsx. */
const THREE = {
  src: "src/App.tsx:6:7",
  component: "App",
  also: [{ src: "src/Button.tsx:2:10", component: "Button" }, { src: "src/App.tsx:12:9" }, { src: "src/Badge.tsx:2:10", component: "Badge" }],
};

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-edit-multi-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  await writeFile(path.join(repo, "src/Badge.tsx"), 'export function Badge() {\n  return <span className="badge">New</span>;\n}\n');
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  state = createSessionState(repo, { resume: false });
  agent = new FakeAgent();
  installed = [];
  const handle = createEditApi({ root: repo, agent: () => agent, session: state, install: async (root) => (installed.push(root), null) });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!handle(req, res, url.pathname) && !state.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  if (server?.listening) await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe("POST /api/edit with elements in several files (#1367)", () => {
  it("is one run of the agent and one session step, told of every element", async () => {
    const events = await edit({ selection: THREE, prompt: "make these match" });
    expect(events.filter((e) => e.type === "group")).toEqual([]);
    expect(events.at(-1)).toMatchObject({ type: "done" });
    const s = await session();
    expect(s.cur).toBe(1);
    expect(s.steps.find((st) => st.n === 1)!.also).toHaveLength(3);
    expect(installed).toEqual([]);
  });

  it("installs the packages of a change that adds one", async () => {
    await writeFile(path.join(repo, "package.json"), '{ "name": "app", "dependencies": {} }\n');
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "package");
    const fake = new FakeAgent();
    agent = {
      name: fake.name,
      run: async (task, opts) => {
        const result = await fake.run(task, opts);
        await writeFile(path.join(opts.cwd, "package.json"), '{ "name": "app", "dependencies": { "recharts": "^3.0.0" } }\n');
        return { ...result, changedFiles: [...result.changedFiles, "package.json"] };
      },
    };
    const events = await edit({ selection: { src: "src/App.tsx:6:7", component: "App" }, prompt: "add a chart" });
    expect(events.at(-1)).toMatchObject({ type: "done" });
    expect(installed).toEqual([repo]);
  });
});

describe("their components (#1368)", () => {
  it("parseEditRequest keeps what a usage selection is a usage of (#1611), and drops a malformed one", () => {
    const parse = (usageOf: unknown) =>
      parseEditRequest(JSON.stringify({ selection: { src: "src/App.tsx:8:7", component: "Button", usageOf }, prompt: "blue" })).selection.usageOf;
    expect(parse({ component: "Button", from: "outside", definedIn: "../../packages/ui/src/Button.tsx", extra: 1 })).toEqual({
      component: "Button",
      from: "outside",
      definedIn: "../../packages/ui/src/Button.tsx",
    });
    expect(parse({ component: "Picker", from: "package", package: "date-kit" })).toEqual({ component: "Picker", from: "package", package: "date-kit" });
    expect(parse({ component: "App", from: "unknown", definedIn: "x" })).toEqual({ component: "App", from: "unknown" });
    expect(parse({ component: "App", from: "elsewhere" })).toBeUndefined();
    expect(parse("Button")).toBeUndefined();
  });

  it("parseEditRequest keeps the scope, definition and uses of each other element", () => {
    const { selection } = parseEditRequest(
      JSON.stringify({
        prompt: "rounder",
        selection: {
          src: "src/Button.tsx:2:10",
          component: "Button",
          scope: "component",
          uses: 4,
          also: [
            { src: "src/Card.tsx:2:10", component: "Card", usage: "src/App.tsx:9:5", scope: "component", uses: 2 },
            { src: "src/App.tsx:13:9", component: "Chip", scope: "instance", definition: "src/Chip.tsx:1:1" },
            { src: "src/App.tsx:6:7", scope: "everything", uses: -1, definition: 5 },
          ],
        },
      }),
    );
    expect(selection.also).toEqual([
      { src: "src/Card.tsx:2:10", component: "Card", usage: "src/App.tsx:9:5", scope: "component", uses: 2 },
      { src: "src/App.tsx:13:9", component: "Chip", scope: "instance", definition: "src/Chip.tsx:1:1" },
      { src: "src/App.tsx:6:7" },
    ]);
  });
});
