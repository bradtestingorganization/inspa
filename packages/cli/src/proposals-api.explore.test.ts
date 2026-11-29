/** GET /api/explore (#448): the explore project's design system, served through the daemon's edit-route registry. */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory, EXPLORE_STARTER_KIT, type ExploreDesignSystem } from "@inspa/core";
import { createEditRoutes } from "./edit-routes.js";
import { EXPLORE_PATH } from "./proposals-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;
let session: SessionState;

async function write(rel: string, text: string): Promise<void> {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text);
}

/** HEAD, the index, every ref (session refs included) and the working tree's status: what must not move. */
function repoState(): Record<string, string> {
  return {
    head: git(dir, "rev-parse", "HEAD"),
    index: git(dir, "ls-files", "-s"),
    refs: git(dir, "for-each-ref", "--format=%(refname) %(objectname)"),
    status: git(dir, "status", "--porcelain", "--untracked-files=all"),
  };
}

/** A repo with tokens and, when `withLibrary`, one shared component. No pages beyond the app's own. */
async function init(withLibrary: boolean): Promise<void> {
  await write("package.json", JSON.stringify({ name: "app", dependencies: { react: "^19.0.0" } }));
  await write("src/tokens.css", ":root {\n  --color-accent: #0f6e66;\n  --space-4: 16px;\n}\n");
  await write("src/App.tsx", "export function App() {\n  return <main />;\n}\n");
  if (withLibrary) await write("src/components/Button.tsx", "export function Button() {\n  return <button />;\n}\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  // A session exists, so its ref is part of what must stay put.
  await session.ensure();
  // The daemon's registry, as server.ts builds it: every edit route, behind guardEditRoutes.
  const routes = createEditRoutes({ root: dir, session, history: new EditHistory() });
  server = createServer((req, res) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    if (!routes(req, res, p)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-explore-api-"));
});

afterEach(async () => {
  if (server?.listening) await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

const getExplore = async () => {
  const res = await fetch(base + EXPLORE_PATH);
  return { status: res.status, body: (await res.json()) as { designSystem: ExploreDesignSystem } };
};

describe("GET /api/explore (#448)", () => {
  it("answers the repo's design system when it has a component library, and changes nothing in git", async () => {
    await init(true);
    const before = repoState();
    const r = await getExplore();
    expect(r.status).toBe(200);
    expect(r.body.designSystem.source).toBe("repo");
    expect(r.body.designSystem.starterKit).toBeUndefined();
    expect(r.body.designSystem.components.map((c) => c.name)).toEqual(["Button"]);
    expect(r.body.designSystem.components[0]?.file).toBe("src/components/Button.tsx");
    expect(r.body.designSystem.tokens.map((t) => t.name)).toEqual(["--color-accent", "--space-4"]);
    expect(repoState()).toEqual(before);
    expect(before.status).toBe("");
    expect(before.refs).toContain("refs/inspa/sessions/");
  });

  it("falls back to the inspa starter kit when the repo has no components, and changes nothing in git", async () => {
    await init(false);
    const before = repoState();
    const r = await getExplore();
    expect(r.status).toBe(200);
    expect(r.body.designSystem).toEqual({
      source: "starter",
      starterKit: EXPLORE_STARTER_KIT,
      components: [],
      tokens: [
        { name: "--color-accent", value: "#0f6e66", file: "src/tokens.css" },
        { name: "--space-4", value: "16px", file: "src/tokens.css" },
      ],
    });
    expect(repoState()).toEqual(before);
  });

  it("makes no session step", async () => {
    await init(true);
    const steps = (await session.ensure()).cur;
    await getExplore();
    expect((await session.ensure()).cur).toBe(steps);
  });

  it("answers 405 to anything but GET", async () => {
    await init(true);
    const res = await fetch(base + EXPLORE_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET");
  });

  it("leaves the proposals routes as they were", async () => {
    await init(true);
    const res = await fetch(base + "/api/proposals");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ proposals: [] });
    // A path that only starts like it is not the explore route.
    expect((await fetch(base + "/api/explore/x")).status).toBe(404);
  });
});
