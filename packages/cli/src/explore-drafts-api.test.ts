/** Explore drafts over the local API (#656): "make this" keeps its takes, and the explore-draft routes over the ref. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ExploreDraftError, exploreRef, getAgent, parentSeedOf, parentSeedReference, pickSummaryForHandoff, type Screenshotter } from "@inspa/core";
import { findCommand } from "@inspa/protocol";
import { createEditRoutes } from "./edit-routes.js";
import { createDecisionsApi } from "./decisions-api.js";
import { createExploreDraftsApi, exploreFailure, hasGitWords, parseExploreDraftRequest, parseMakeRealRequest, shootPickTakes } from "./explore-drafts-api.js";
import { rewriteRelativeImports, takeRootSrc, withDefaultExport } from "./explore-prompt.js";
import { createSketchDraftsApi } from "./sketch-drafts-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const REPO_NODE_MODULES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../node_modules");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;
let session: SessionState;

async function write(rel: string, text: string): Promise<void> {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text);
}

/** Every string anywhere in a reply. */
function strings(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(strings);
  if (v && typeof v === "object") return Object.values(v).flatMap(strings);
  return [];
}

/** The words a designer reads: errors and what was asked, not code or file names. */
function shownWords(reply: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (typeof reply.error === "string") out.push(reply.error);
  const records = [reply.draft, ...(Array.isArray(reply.drafts) ? reply.drafts : []), ...(Array.isArray(reply.explore) ? reply.explore : [])];
  for (const r of records) if (r && typeof r === "object") out.push(...strings((r as { intent?: unknown }).intent));
  return out;
}

async function call(method: string, p: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${base}${p}`, {
    method,
    ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const reply = (await res.json()) as Record<string, unknown>;
  for (const words of shownWords(reply)) expect(hasGitWords(words), words).toBe(false);
  return { status: res.status, body: reply };
}

const BOXES_AND_ARROWS = [
  { kind: "box", x: 116, y: 100, w: 400, h: 64 },
  { kind: "note", at: { x: 130, y: 120 }, text: "Pick a plan" },
  { kind: "box", x: 116, y: 188, w: 192, h: 160 },
  { kind: "box", x: 324, y: 188, w: 192, h: 160 },
  { kind: "box", x: 116, y: 372, w: 400, h: 48 },
  { kind: "note", at: { x: 130, y: 390 }, text: "Continue" },
  { kind: "arrow", from: { x: 212, y: 348 }, to: { x: 300, y: 372 } },
];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-explore-api-"));
  await symlink(REPO_NODE_MODULES, path.join(dir, "node_modules"), "dir");
  await write("package.json", JSON.stringify({ name: "app", private: true, dependencies: { react: "^18.0.0" }, devDependencies: { vite: "^6.0.0" } }));
  await write("tsconfig.json", JSON.stringify({ compilerOptions: { jsx: "react-jsx" } }));
  await write("src/components/Button.tsx", "export function Button({ label }: { label: string }) {\n  return <button>{label}</button>;\n}\n");
  await write("src/components/Card.tsx", "export function Card({ title }: { title: string }) {\n  return <section>{title}</section>;\n}\n");
  await write("src/tokens.css", ":root {\n  --space-2: 8px;\n  --space-4: 16px;\n  --space-6: 24px;\n}\n");
  await write(".gitignore", "node_modules\n.inspa/\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir, { resume: false });
  // Never a real agent: a prompt in an explore project runs the fake one.
  const api = createEditRoutes({ root: dir, session, agent: () => getAgent("fake") }, [createSketchDraftsApi, createExploreDraftsApi, createDecisionsApi]);
  server = createServer((req, res) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    if (session.handle(req, res)) return;
    if (!api(req, res, p)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

const status = () => git(dir, "status", "--porcelain");

describe('"make this" keeps its result (OV-12, FR-16)', () => {
  it("keeps one lo-fi explore draft by default, with nothing in the project or on the design's history", async () => {
    const head = git(dir, "rev-parse", "HEAD");
    const r = await call("POST", "/api/sketch-drafts", { marks: BOXES_AND_ARROWS, name: "plans" });
    expect(r.status).toBe(200);
    expect(r.body.library).toBe("repo");
    const explore = r.body.explore as Array<{ id: string; fidelity: string; files: string[]; intent: { asked: string } }>;
    expect(explore.map((d) => d.id)).toEqual(["plans"]);
    expect(explore[0]!.fidelity).toBe("lo-fi");
    expect(explore[0]!.files).toContain("A.tsx");
    expect(explore[0]!.intent.asked).toMatch(/^make this: /);
    expect(findCommand("POST", "/api/sketch-drafts")!.response.safeParse(r.body).success).toBe(true);

    expect(status()).toBe("");
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    const s = session.current()!;
    expect(s.checkpoints).toHaveLength(1);
    expect(git(dir, "ls-tree", "-r", "--name-only", exploreRef(s.id))).toContain("plans/A.tsx");

    const list = await call("GET", "/api/explore-drafts");
    expect((list.body.drafts as Array<{ id: string }>).map((d) => d.id)).toEqual(["plans"]);
  });

  it("keeps x3 as three explore drafts beside each other", async () => {
    const r = await call("POST", "/api/sketch-drafts", { marks: BOXES_AND_ARROWS, takes: 3 });
    expect(r.status).toBe(200);
    expect((r.body.explore as Array<{ id: string }>).map((d) => d.id)).toEqual(["sketch-a", "sketch-b", "sketch-c"]);
    const b = await call("GET", "/api/explore-drafts/sketch-b");
    // Each one is a one-take screen draft: its take is A.tsx, with its stylesheet renamed and re-imported.
    const bFiles = b.body.files as Record<string, string>;
    expect(Object.keys(bFiles).sort()).toEqual(["A.module.css", "A.tsx"]);
    expect(bFiles["A.tsx"]).toContain('"./A.module.css"');
    expect(bFiles["A.tsx"]).not.toContain("B.module.css");
    expect((b.body.draft as { intent: { asked: string } }).intent.asked).toMatch(/\(take B\)$/);
    expect(status()).toBe("");
  });

  it("builds from the starter kit when there is no component library, and the kit travels with each draft", async () => {
    await rm(path.join(dir, "src/components"), { recursive: true });
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "no library");
    const r = await call("POST", "/api/sketch-drafts", { marks: BOXES_AND_ARROWS });
    expect(r.status).toBe(200);
    expect(r.body.library).toBe("starter");
    const [draft] = r.body.explore as Array<{ id: string; files: string[] }>;
    expect(draft!.files).toEqual(expect.arrayContaining(["A.tsx", "kit/Button.tsx", "kit/Card.tsx", "kit/tokens.css"]));
    expect(status()).toBe("");
  });
});

describe("explore-draft routes (FR-19)", () => {
  const files = { "A.tsx": "export default function A() {\n  return <div>Plans</div>;\n}\n" };

  it("a prompt has the agent make one explore draft in a scratch copy; x3 gives three; nothing else changes (P0-12)", async () => {
    await write("src/tokens.css", ":root {\n  --space-2: 8px;\n  --space-4: 16px;\n  --color-surface: #fffbeb;\n}\n");
    git(dir, "commit", "-q", "-am", "a colour token");
    const head = git(dir, "rev-parse", "HEAD");
    const worktrees = git(dir, "worktree", "list");
    await call("GET", "/api/explore-drafts");
    const before = git(dir, "rev-parse", session.current()!.ref);
    const r = await call("POST", "/api/explore-drafts", { prompt: "A plan picker", name: "plans" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const explore = r.body.explore as Array<{ id: string; fidelity: string; files: string[]; intent: { asked: string } }>;
    expect(explore.map((d) => [d.id, d.fidelity, d.intent.asked])).toEqual([["plans", "lo-fi", "A plan picker"]]);
    expect(explore[0]!.files).toEqual(["A.tsx"]);
    const read = await call("GET", "/api/explore-drafts/plans");
    // The fake agent's real edit, on the placeholder page the take starts from.
    expect((read.body.files as Record<string, string>)["A.tsx"]).toMatch(/data-inspa-edit="a"/);
    // The check pass sent its raw fallback colour back once; the kept take uses the token.
    expect((read.body.files as Record<string, string>)["A.tsx"]).toContain("var(--color-surface)");
    const s = session.current()!;
    expect(s.checkpoints).toHaveLength(1);
    expect(git(dir, "rev-parse", s.ref)).toBe(before);
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(git(dir, "worktree", "list")).toBe(worktrees);
    expect(existsSync(path.join(dir, "inspa"))).toBe(false);
    expect(status()).toBe("");
    // RN-11 on the fake agent's result: 0 off-token values.
    const shown = await call("GET", "/api/explore-drafts/plans/render");
    expect(shown.body.check).toEqual({ offToken: 0, proposals: [] });

    const three = await call("POST", "/api/explore-drafts", { prompt: "A plan picker", name: "picker", takes: 3 });
    expect((three.body.explore as Array<{ id: string }>).map((d) => d.id)).toEqual(["picker-a", "picker-b", "picker-c"]);
    expect((await call("GET", "/api/explore-drafts")).body.drafts).toHaveLength(4);
    expect(status()).toBe("");
    expect((await call("POST", "/api/explore-drafts", { prompt: " " })).status).toBe(400);
    expect((await call("POST", "/api/explore-drafts", { prompt: "x", takes: 4 })).status).toBe(400);
  });

  it("a prompt on an explore draft starts from it and keeps a new one beside it; the draft never changes; x3 gives three", async () => {
    await write("src/tokens.css", ":root {\n  --space-2: 8px;\n  --space-4: 16px;\n  --color-surface: #fffbeb;\n}\n");
    git(dir, "commit", "-q", "-am", "a colour token");
    const head = git(dir, "rev-parse", "HEAD");
    const worktrees = git(dir, "worktree", "list");
    await call("POST", "/api/sketch-drafts", { marks: BOXES_AND_ARROWS, name: "plans" });
    const source = (await call("GET", "/api/explore-drafts/plans")).body.files as Record<string, string>;
    const before = git(dir, "rev-parse", session.current()!.ref);

    const r = await call("POST", "/api/explore-drafts/plans/prompt", { prompt: "Make the plan cards calmer" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const explore = r.body.explore as Array<{ id: string; fidelity: string; files: string[]; intent: { asked: string; references: string[] } }>;
    expect(explore.map((d) => [d.id, d.fidelity, d.intent.asked])).toEqual([["plans-2", "lo-fi", "Make the plan cards calmer"]]);
    expect(explore[0]!.intent.references).toContain("explore draft plans");
    expect(explore[0]!.files.sort()).toEqual(Object.keys(source).sort());
    const made = (await call("GET", "/api/explore-drafts/plans-2")).body.files as Record<string, string>;
    // The fake agent's edit, on the draft's own screen: its sketch layout is still there.
    expect(made["A.tsx"]).toMatch(/data-inspa-edit="a"/);
    expect(made["A.tsx"]).toContain("var(--color-surface)");
    expect(made["A.tsx"]).toContain("Pick a plan");
    // The draft it started from is as it was.
    expect((await call("GET", "/api/explore-drafts/plans")).body.files).toEqual(source);
    expect((await call("GET", "/api/explore-drafts/plans-2/render")).body.check).toEqual({ offToken: 0, proposals: [] });

    const three = await call("POST", "/api/explore-drafts/plans/prompt", { prompt: "Make the plan cards calmer", takes: 3 });
    expect((three.body.explore as Array<{ id: string }>).map((d) => d.id)).toEqual(["plans-a", "plans-b", "plans-c"]);
    expect((await call("GET", "/api/explore-drafts")).body.drafts).toHaveLength(5);
    // Nothing reaches the working tree, the project's history or the design's.
    const s = session.current()!;
    expect(s.checkpoints).toHaveLength(1);
    expect(git(dir, "rev-parse", s.ref)).toBe(before);
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(git(dir, "worktree", "list")).toBe(worktrees);
    expect(existsSync(path.join(dir, "inspa"))).toBe(false);
    expect(git(dir, "status", "--porcelain", "--untracked-files=all")).toBe("");

    expect((await call("POST", "/api/explore-drafts/nope/prompt", { prompt: "x" })).status).toBe(404);
    expect((await call("POST", "/api/explore-drafts/plans/prompt", { prompt: " " })).status).toBe(400);
    expect((await call("POST", "/api/explore-drafts/plans/prompt", { prompt: "x", takes: 4 })).status).toBe(400);
    expect((await call("GET", "/api/explore-drafts/plans/prompt")).status).toBe(405);
  });

  it("a prompt on a starter-kit explore draft keeps the kit, and the check pass counts the kit's tokens", async () => {
    await rm(path.join(dir, "src/components"), { recursive: true });
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "no library");
    const made = await call("POST", "/api/sketch-drafts", { marks: BOXES_AND_ARROWS, name: "plans" });
    expect(made.body.library).toBe("starter");
    const r = await call("POST", "/api/explore-drafts/plans/prompt", { prompt: "Make the plan cards calmer" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [draft] = r.body.explore as Array<{ id: string; files: string[] }>;
    expect(draft!.id).toBe("plans-2");
    expect(draft!.files).toEqual(expect.arrayContaining(["A.tsx", "kit/Button.tsx", "kit/Card.tsx", "kit/tokens.css"]));
    const shown = await call("GET", "/api/explore-drafts/plans-2/render");
    expect(shown.body.check).toEqual({ offToken: 0, proposals: [] });
    expect(git(dir, "status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  it("renders a lo-fi make-this draft from the ref into a git-ignored copy; the starter kit travels with it", async () => {
    await rm(path.join(dir, "src/components"), { recursive: true });
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "no library");
    await write(".gitignore", "node_modules\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "no ignore");
    expect(status()).toBe("");
    const made = await call("POST", "/api/sketch-drafts", { marks: BOXES_AND_ARROWS, name: "plans" });
    expect(made.body.library).toBe("starter");

    const r = await call("GET", "/api/explore-drafts/plans/render");
    expect(r.status).toBe(200);
    const s = session.current()!;
    expect(r.body).toMatchObject({ ok: true, fidelity: "lo-fi", takes: ["A"], changed: true });
    expect(r.body.folder).toMatch(new RegExp(`^\\.inspa/explore/${s.id}--plans--[0-9a-f]{12}$`));
    const page = new URL((r.body.pages as Record<string, string>).A!, "http://x");
    expect(page.pathname).toBe("/__inspa/component");
    expect(page.searchParams.get("file")).toBe(`${r.body.folder}/A.tsx`);
    expect(readFileSync(path.join(dir, page.searchParams.get("file")!), "utf8")).toContain(`export default function ${page.searchParams.get("name")}`);
    expect(r.body.files).toEqual(expect.arrayContaining(["A.tsx", "kit/Button.tsx", "kit/tokens.css"]));
    for (const f of r.body.files as string[]) expect(existsSync(path.join(dir, r.body.folder as string, f)), f).toBe(true);
    // RN-11: the check pass on the fake agent's starter-kit draft finds 0 off-token values.
    expect(r.body.check).toEqual({ offToken: 0, proposals: [] });
    for (const words of strings({ error: r.body.error, folder: r.body.folder, takes: r.body.takes })) expect(hasGitWords(words), words).toBe(false);
    expect(status()).toBe("");
    expect((await call("GET", "/api/explore-drafts/plans/render")).body.changed).toBe(false);

    expect((await call("DELETE", "/api/explore-drafts/plans")).status).toBe(200);
    expect(existsSync(path.join(dir, r.body.folder as string))).toBe(false);
    expect((await call("GET", "/api/explore-drafts/plans/render")).status).toBe(404);
    expect((await call("POST", "/api/explore-drafts/plans/render")).status).toBe(405);
    expect(status()).toBe("");
  });

  it("creates, reads, throws away and brings back an explore draft", async () => {
    const made = await call("POST", "/api/explore-drafts", { name: "plans", intent: { asked: "a plan picker" }, files });
    expect(made.status).toBe(200);
    expect(findCommand("POST", "/api/explore-drafts")!.response.safeParse(made.body).success).toBe(true);
    expect((made.body.draft as { fidelity: string }).fidelity).toBe("lo-fi");

    const read = await call("GET", "/api/explore-drafts/plans");
    expect(read.status).toBe(200);
    expect(read.body.files).toEqual(files);
    expect(findCommand("GET", "/api/explore-drafts/plans")!.response.safeParse(read.body).success).toBe(true);

    const gone = await call("DELETE", "/api/explore-drafts/plans");
    expect(gone.body).toEqual({ ok: true, id: "plans", ids: ["plans"] });
    expect(findCommand("DELETE", "/api/explore-drafts/plans")!.response.safeParse(gone.body).success).toBe(true);
    expect((await call("GET", "/api/explore-drafts")).body.drafts).toEqual([]);
    expect((await call("GET", "/api/explore-drafts/plans")).status).toBe(404);

    const back = await call("POST", "/api/explore-drafts/plans/restore");
    expect(back.status).toBe(200);
    expect((back.body.draft as { id: string }).id).toBe("plans");
    expect((await call("POST", "/api/explore-drafts/plans/restore")).status).toBe(404);
    expect(status()).toBe("");
  });

  it("throws a whole set away in one change, and one Undo brings back every take as it was (DX-6, #1257)", async () => {
    await call("POST", "/api/sketch-drafts", { marks: BOXES_AND_ARROWS, takes: 3, name: "plans" });
    const c = await call("GET", "/api/explore-drafts/plans-c");
    const ref = git(dir, "for-each-ref", "--format=%(refname)", "refs/inspa/explore");
    const tip = git(dir, "rev-parse", ref);
    const before = { status: status(), head: git(dir, "rev-parse", "HEAD"), branches: git(dir, "for-each-ref", "refs/heads") };

    // One option: C leaves the ref's tree.
    const one = await call("DELETE", "/api/explore-drafts/plans-c");
    expect(one.body).toEqual({ ok: true, id: "plans-c", ids: ["plans-c"] });
    expect(git(dir, "ls-tree", "--name-only", ref).split("\n")).not.toContain("plans-c");
    const undoOne = await call("POST", "/api/explore-drafts/_restore", { ids: ["plans-c"] });
    expect(undoOne.status).toBe(200);
    expect(findCommand("POST", "/api/explore-drafts/_restore")!.response.safeParse(undoOne.body).success).toBe(true);
    expect(await call("GET", "/api/explore-drafts/plans-c")).toEqual(c);

    // The whole set, in one change.
    const set = await call("DELETE", "/api/explore-drafts?set=plans");
    expect(set.status).toBe(200);
    expect(set.body).toEqual({ ok: true, set: "plans", ids: ["plans-a", "plans-b", "plans-c"] });
    expect(findCommand("DELETE", "/api/explore-drafts")!.response.safeParse(set.body).success).toBe(true);
    expect(findCommand("DELETE", "/api/explore-drafts")!.name).toBe("canvas.deleteExploreSet");
    expect((await call("GET", "/api/explore-drafts")).body.drafts).toEqual([]);
    expect((await call("DELETE", "/api/explore-drafts?set=plans")).status).toBe(404);
    expect((await call("DELETE", "/api/explore-drafts")).status).toBe(400);

    const back = await call("POST", "/api/explore-drafts/_restore", { ids: set.body.ids });
    expect((back.body.drafts as Array<{ id: string }>).map((d) => d.id)).toEqual(["plans-a", "plans-b", "plans-c"]);
    expect(git(dir, "rev-parse", `${ref}^{tree}`)).toBe(git(dir, "rev-parse", `${tip}^{tree}`));
    expect((await call("POST", "/api/explore-drafts/_restore", { ids: set.body.ids })).status).toBe(404);
    expect((await call("POST", "/api/explore-drafts/_restore", { ids: ["Not a name"] })).status).toBe(400);
    // Never the working tree, HEAD or a branch.
    expect({ status: status(), head: git(dir, "rev-parse", "HEAD"), branches: git(dir, "for-each-ref", "refs/heads") }).toEqual(before);
  });

  it("throwing away a picked set keeps the pick: Decisions still finds it with its reasons, the losers marked thrown away (DX-6 AC3)", async () => {
    await call("POST", "/api/sketch-drafts", { marks: BOXES_AND_ARROWS, takes: 3, name: "plans" });
    await call("POST", "/api/explore-drafts/plans-b/pick", {
      losers: ["plans-a", "plans-c"],
      why: "clearest plan cards",
      criteria: ["scannable"],
      reasons: { "plans-a": ["too busy"], "plans-c": ["button too far down"] },
    });
    const set = await call("DELETE", "/api/explore-drafts?set=plans");
    expect(set.body.ids).toEqual(["plans-a", "plans-b", "plans-c"]);
    expect(status()).toBe("");
    const found = (await call("GET", "/api/decisions?q=too%20busy")).body as {
      decisions: Array<{
        chosen: { letter: string; why?: string };
        criteria: string[];
        losers: Array<{ letter: string; reasons: string[]; lives: { kind: string } }>;
      }>;
    };
    expect(found.decisions).toHaveLength(1);
    const d = found.decisions[0]!;
    expect(d.chosen).toMatchObject({ letter: "B", why: "clearest plan cards" });
    expect(d.criteria).toEqual(["scannable"]);
    expect(d.losers.map((l) => [l.letter, l.reasons, l.lives.kind])).toEqual([
      ["A", ["too busy"], "thrown-away"],
      ["C", ["button too far down"], "thrown-away"],
    ]);
  });

  it("makes exactly the pick real in inspa/drafts/ with its intent, as one step Undo takes back; the others stay", async () => {
    await call("POST", "/api/sketch-drafts", { marks: BOXES_AND_ARROWS, takes: 3, name: "plans" });
    const r = await call("POST", "/api/explore-drafts/plans-b/make-real", {});
    expect(r.status).toBe(200);
    expect(findCommand("POST", "/api/explore-drafts/plans-b/make-real")!.response.safeParse(r.body).success).toBe(true);
    const made = r.body.made as { name: string; files: string[]; step: number; cleared: boolean };
    expect(made.name).toBe("plans-b");
    expect(made.cleared).toBe(true);
    expect(made.step).toBe(1);
    expect(made.files).toEqual(expect.arrayContaining(["inspa/drafts/plans-b/A.tsx", "inspa/drafts/plans-b/intent.md"]));
    expect(await readFile(path.join(dir, "inspa/drafts/plans-b/intent.md"), "utf8")).toMatch(/make this: .*take B/);
    const left = (await call("GET", "/api/explore-drafts")).body.drafts as Array<{ id: string }>;
    expect(left.map((d) => d.id)).toEqual(["plans-a", "plans-c"]);
    expect(status()).not.toBe("");

    const undo = await fetch(`${base}/api/session/undo`, { method: "POST" });
    expect(undo.status).toBe(200);
    expect(existsSync(path.join(dir, "inspa/drafts/plans-b/A.tsx"))).toBe(false);
    // The explore draft is back on the ref (FR-19), and Redo clears it again.
    const back = (await call("GET", "/api/explore-drafts")).body.drafts as Array<{ id: string }>;
    expect(back.map((d) => d.id).sort()).toEqual(["plans-a", "plans-b", "plans-c"]);
    expect((await call("GET", "/api/explore-drafts/plans-b")).status).toBe(200);
    expect((await fetch(`${base}/api/session/redo`, { method: "POST" })).status).toBe(200);
    expect(((await call("GET", "/api/explore-drafts")).body.drafts as Array<{ id: string }>).map((d) => d.id)).toEqual(["plans-a", "plans-c"]);
  });

  it("makes a starter draft real onto a route: the kit goes once into src/components/kit/, and Undo takes it all back (P0-12)", async () => {
    await rm(path.join(dir, "src/components"), { recursive: true });
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "no library");
    const sketched = await call("POST", "/api/sketch-drafts", { marks: BOXES_AND_ARROWS, name: "plans" });
    expect(sketched.body.library).toBe("starter");
    const r = await call("POST", "/api/explore-drafts/plans/make-real", { to: "route" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const made = r.body.made as { page: { file: string; route: string }; files: string[] };
    expect(made.page).toEqual({ file: "src/pages/Plans.tsx", route: "/plans" });
    expect(made.files).toEqual(
      expect.arrayContaining(["src/pages/Plans.tsx", "src/components/kit/Button.tsx", "src/components/kit/Card.tsx", "src/components/kit/tokens.css"]),
    );
    expect(made.files.some((f) => f.startsWith("inspa/"))).toBe(false);
    const page = await readFile(path.join(dir, "src/pages/Plans.tsx"), "utf8");
    expect(page).toContain(`"../components/kit/Button"`);
    expect(page).toContain(`"../components/kit/tokens.css"`);
    expect(page).not.toMatch(/from "\.\/kit\//);
    for (const f of made.files) expect(existsSync(path.join(dir, f)), f).toBe(true);

    expect((await fetch(`${base}/api/session/undo`, { method: "POST" })).status).toBe(200);
    expect(existsSync(path.join(dir, "src/pages/Plans.tsx"))).toBe(false);
    expect(existsSync(path.join(dir, "src/components/kit"))).toBe(false);
    expect(((await call("GET", "/api/explore-drafts")).body.drafts as Array<{ id: string }>).map((d) => d.id)).toEqual(["plans"]);
    expect(status()).toBe("");
  });

  it("picks one with a reason: the others stay on the ref, Rejected with theirs, and the pick's record lists every take", async () => {
    await call("POST", "/api/sketch-drafts", { marks: BOXES_AND_ARROWS, takes: 3, name: "plans" });
    const before = {
      status: status(),
      head: git(dir, "rev-parse", "HEAD"),
      branch: git(dir, "branch", "--show-current"),
      refs: git(dir, "for-each-ref", "refs/heads"),
    };
    const r = await call("POST", "/api/explore-drafts/plans-b/pick", {
      losers: ["plans-a", "plans-c"],
      why: "clearest plan cards",
      criteria: ["scannable", "works on phone"],
      reasons: { "plans-a": ["too busy"], "plans-c": ["button too far down"] },
    });
    expect(r.status).toBe(200);
    // #1196 AC3: the pick moves no branch and touches no file: git status, HEAD and every branch are as they were.
    expect({
      status: status(),
      head: git(dir, "rev-parse", "HEAD"),
      branch: git(dir, "branch", "--show-current"),
      refs: git(dir, "for-each-ref", "refs/heads"),
    }).toEqual(before);
    // #1196 AC1/AC2: a History step "Picked B · plans" whose Why holds the criteria, the reasons and each option's score.
    const sess = session.current()!;
    const stepAt = r.body.step as number;
    expect(stepAt).toBe(sess.cur);
    const pickStep = sess.checkpoints[stepAt]!;
    expect(pickStep.prompt).toBe("Picked B · plans");
    expect(pickStep.summary).toMatch(
      /^Criteria: scannable, works on phone · B: clearest plan cards · A: too busy · C: button too far down · Scores: A \d+% on-system · \d+ off-tokens?; B /,
    );
    const trail = r.body.trail as {
      criteria: string[];
      why: string;
      option: string;
      step: number;
      losers: Array<{ id: string; option: string; reasons: string[] }>;
      metrics: Array<{ id: string; option: string; offToken: number; onSystem?: number }>;
    };
    expect(trail).toMatchObject({ option: "B", why: "clearest plan cards", criteria: ["scannable", "works on phone"], step: stepAt });
    expect(trail.losers).toEqual([
      { id: "plans-a", option: "A", reasons: ["too busy"] },
      { id: "plans-c", option: "C", reasons: ["button too far down"] },
    ]);
    expect(trail.metrics.map((m) => [m.id, m.option, typeof m.offToken])).toEqual([
      ["plans-b", "B", "number"],
      ["plans-a", "A", "number"],
      ["plans-c", "C", "number"],
    ]);
    expect(JSON.parse(git(dir, "show", `${exploreRef(sess.id)}:_picks/plans/pick.json`))).toEqual(trail);
    const kept = git(dir, "show", `${exploreRef(sess.id)}:_picks/plans/intent.md`);
    expect(kept).toContain("criteria: [scannable, works on phone]");
    expect(kept).toContain(`picked-step: ${stepAt}`);
    expect(findCommand("POST", "/api/explore-drafts/plans-b/pick")!.response.safeParse(r.body).success).toBe(true);
    const rejected = r.body.rejected as Array<{ id: string; rejected: { pick: string; option: string; won: string; reasons: string[] } }>;
    expect(rejected.map((d) => [d.id, d.rejected])).toEqual([
      ["plans-a", expect.objectContaining({ pick: "plans", option: "A", won: "B", reasons: ["too busy"], criteria: ["scannable", "works on phone"] })],
      [
        "plans-c",
        expect.objectContaining({ pick: "plans", option: "C", won: "B", reasons: ["button too far down"], criteria: ["scannable", "works on phone"] }),
      ],
    ]);
    // DX-2: each loser keeps its check pass metrics from pick time, as a variant pick's losers do.
    for (const d of rejected) expect((d.rejected as { metrics?: { score?: unknown } }).metrics?.score).toBeDefined();
    // #1196: the pick is in the Decisions search, linked to its History step, with the criteria and every score.
    const decisions = (await call("GET", "/api/decisions?q=scannable")).body as {
      decisions?: Array<{ name: string; criteria: string[]; links: { step?: number }; losers: Array<{ letter: string; reasons: string[] }> }>;
    };
    const found = (decisions.decisions ?? []).find((d) => d.name === "plans");
    expect(found).toMatchObject({ criteria: ["scannable", "works on phone"], links: { step: r.body.step } });
    expect(found!.losers.map((l) => [l.letter, l.reasons])).toEqual([
      ["A", ["too busy"]],
      ["C", ["button too far down"]],
    ]);
    const intent = r.body.intent as { status: string; takes: Array<{ letter: string; note?: string }> };
    expect(intent.status).toBe("picked B");
    expect(intent.takes.map((t) => [t.letter, t.note])).toEqual([
      ["A", "rejected: too busy"],
      ["B", "picked, clearest plan cards"],
      ["C", "rejected: button too far down"],
    ]);
    const s = session.current()!;
    expect(git(dir, "show", `${exploreRef(s.id)}:_picks/plans/intent.md`)).toMatch(/picked B/);
    const listed = (await call("GET", "/api/explore-drafts")).body.drafts as Array<{ id: string; rejected?: unknown }>;
    expect(listed.map((d) => [d.id, Boolean(d.rejected)])).toEqual([
      ["plans-a", true],
      ["plans-b", false],
      ["plans-c", true],
    ]);
    expect(status()).toBe("");
    expect(s.checkpoints).toHaveLength(2);

    const made = await call("POST", "/api/explore-drafts/plans-b/make-real");
    expect(made.status).toBe(200);
    const left = (await call("GET", "/api/explore-drafts")).body.drafts as Array<{ id: string; rejected?: { reasons: string[] } }>;
    expect(left.map((d) => [d.id, d.rejected?.reasons])).toEqual([
      ["plans-a", ["too busy"]],
      ["plans-c", ["button too far down"]],
    ]);
    expect(git(dir, "status", "--porcelain", "--untracked-files=all")).toMatch(/inspa\/drafts\/plans-b\/A\.tsx/);
    expect(git(dir, "status", "--porcelain", "--untracked-files=all")).not.toMatch(/plans-[ac]/);
    expect((await call("POST", "/api/explore-drafts/plans-b/pick", { losers: ["nope"] })).status).toBe(404);
    expect((await call("POST", "/api/explore-drafts/plans-a/pick", { losers: "plans-c" })).status).toBe(400);
  });

  it("refuses in plain sentences", async () => {
    expect((await call("GET", "/api/explore-drafts/nope")).status).toBe(404);
    expect((await call("DELETE", "/api/explore-drafts/nope")).status).toBe(404);
    expect((await call("POST", "/api/explore-drafts/nope/make-real", {})).status).toBe(404);
    expect((await call("GET", "/api/explore-drafts/Not_A_Name")).status).toBe(404);
    expect((await call("POST", "/api/explore-drafts/x/unknown")).status).toBe(404);
    expect((await call("POST", "/api/explore-drafts", { intent: { asked: "" }, files })).status).toBe(400);
    expect((await call("POST", "/api/explore-drafts", { intent: { asked: "x" }, files: {} })).status).toBe(400);
    const outside = await call("POST", "/api/explore-drafts", { intent: { asked: "x" }, files: { "../escape.tsx": "x" } });
    expect(outside.status).toBe(400);
    expect((await call("PUT", "/api/explore-drafts")).status).toBe(405);
    await call("POST", "/api/explore-drafts", { name: "plans", intent: { asked: "a plan picker" }, files });
    await write("inspa/drafts/taken/A.tsx", "x");
    expect((await call("POST", "/api/explore-drafts/plans/make-real", { name: "taken" })).status).toBe(409);
  });

  it("answers 422 with no design open", async () => {
    const api = createExploreDraftsApi({ root: dir });
    const bare = createServer((req, res) => {
      if (!api(req, res, new URL(req.url ?? "/", "http://x").pathname)) res.writeHead(404).end();
    });
    await new Promise<void>((r) => bare.listen(0, "127.0.0.1", r));
    const res = await fetch(`http://127.0.0.1:${(bare.address() as AddressInfo).port}/api/explore-drafts`);
    await new Promise<void>((r) => bare.close(() => r()));
    expect(res.status).toBe(422);
    expect(((await res.json()) as { reason: string }).reason).toBe("no-history");
  });
});

describe("explore drafts outlive the session (DX-12, #1598)", () => {
  type Listed = { id: string; session: string };
  const ids = (r: { body: Record<string, unknown> }) => (r.body.drafts as Array<{ id: string }>).map((d) => d.id);

  it("after a new session the earlier set is listed, thrown away and brought back, picked and made real on its own ref", async () => {
    await call("POST", "/api/sketch-drafts", { marks: BOXES_AND_ARROWS, takes: 3, name: "plans" });
    const earlier = (await session.ensure()).id;
    const head = git(dir, "rev-parse", "HEAD");
    const branch = git(dir, "branch", "--show-current");

    // Reproduced (#1598): a new session's list is empty, so the earlier set left the canvas.
    expect((await fetch(`${base}/api/session/new`, { method: "POST" })).status).toBe(200);
    const now = (await session.ensure()).id;
    expect(now).not.toBe(earlier);
    expect(ids(await call("GET", "/api/explore-drafts"))).toEqual([]);

    // Every session's drafts, tagged with their session; the current one named.
    const all = await call("GET", "/api/explore-drafts?sessions=all");
    expect(all.status).toBe(200);
    expect(all.body.session).toBe(now);
    expect((all.body.drafts as Listed[]).map((d) => [d.session, d.id])).toEqual([
      [earlier, "plans-a"],
      [earlier, "plans-b"],
      [earlier, "plans-c"],
    ]);
    const q = `?session=${earlier}`;
    expect((await call("GET", `/api/explore-drafts/plans-a${q}`)).status).toBe(200);
    expect((await call("GET", "/api/explore-drafts/plans-a")).status).toBe(404);
    const render = await call("GET", `/api/explore-drafts/plans-a/render${q}`);
    expect(render.status).toBe(200);
    expect(render.body.folder).toContain(earlier);

    // Throw away and bring back, on the earlier ref.
    expect((await call("DELETE", `/api/explore-drafts/plans-c${q}`)).body).toEqual({ ok: true, id: "plans-c", ids: ["plans-c"] });
    expect(ids(await call("GET", "/api/explore-drafts?sessions=all"))).toEqual(["plans-a", "plans-b"]);
    expect((await call("POST", `/api/explore-drafts/plans-c/restore${q}`)).status).toBe(200);
    expect(git(dir, "ls-tree", "--name-only", exploreRef(earlier))).toContain("plans-c");

    // Pick: the pick is written on the earlier ref, the step is this session's.
    const pick = await call("POST", `/api/explore-drafts/plans-b/pick${q}`, { losers: ["plans-a", "plans-c"], why: "clearer", name: "plans" });
    expect(pick.status).toBe(200);
    expect(pick.body.step).toBe(1);
    expect(git(dir, "ls-tree", "-r", "--name-only", exploreRef(earlier))).toContain("_picks/plans/intent.md");
    // Its Why view: Decisions finds the pick and links it to this session's step.
    const why = (await call("GET", "/api/decisions?q=clearer")).body as { decisions?: Array<{ name: string; links: { step?: number; session?: string } }> };
    expect((why.decisions ?? []).find((d) => d.name === "plans")?.links).toEqual({ step: 1, session: now });
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(git(dir, "branch", "--show-current")).toBe(branch);

    // Make it real from the earlier ref: one step here; Undo puts it back on its own ref, Redo clears it again.
    const made = await call("POST", `/api/explore-drafts/plans-b/make-real${q}`, {});
    expect(made.status).toBe(200);
    expect((made.body.made as { cleared: boolean }).cleared).toBe(true);
    expect(existsSync(path.join(dir, "inspa/drafts/plans-b/A.tsx"))).toBe(true);
    expect(ids(await call("GET", "/api/explore-drafts?sessions=all"))).toEqual(["plans-a", "plans-c"]);
    expect((await fetch(`${base}/api/session/undo`, { method: "POST" })).status).toBe(200);
    expect(existsSync(path.join(dir, "inspa/drafts/plans-b/A.tsx"))).toBe(false);
    expect(ids(await call("GET", "/api/explore-drafts?sessions=all")).sort()).toEqual(["plans-a", "plans-b", "plans-c"]);
    expect((await fetch(`${base}/api/session/redo`, { method: "POST" })).status).toBe(200);
    expect(ids(await call("GET", "/api/explore-drafts?sessions=all"))).toEqual(["plans-a", "plans-c"]);
    expect(ids(await call("GET", "/api/explore-drafts"))).toEqual([]);
  });

  it("refuses a session that can't be one, and more from an earlier draft until it is brought back", async () => {
    const bad = await call("GET", "/api/explore-drafts/plans-a?session=..%2Fmain");
    expect(bad.status).toBe(400);
    await call("POST", "/api/sketch-drafts", { marks: BOXES_AND_ARROWS, takes: 1, name: "plans" });
    const earlier = (await session.ensure()).id;
    await fetch(`${base}/api/session/new`, { method: "POST" });
    const more = await call("POST", `/api/explore-drafts/plans/prompt?session=${earlier}`, { prompt: "more" });
    expect(more.status).toBe(400);
    expect(String(more.body.error)).toMatch(/Bring this exploration back/);
  });
});

describe("a prompt beside a real screen (FR-19, #775)", () => {
  const INVOICES = [
    'import { Card } from "../components/Card";',
    'import { Button } from "../components/Button";',
    'import "../tokens.css";',
    "",
    "export default function Invoices() {",
    "  return (",
    "    <main>",
    '      <Card title="Invoices" />',
    '      <Button label="New invoice" />',
    "    </main>",
    "  );",
    "}",
    "",
  ].join("\n");

  it("starts each take from the parent screen's code, imports resolving from the draft's folder; x3 gives three", async () => {
    await write("src/tokens.css", ":root {\n  --space-2: 8px;\n  --space-4: 16px;\n  --color-surface: #fffbeb;\n}\n");
    await write("src/pages/Invoices.tsx", INVOICES);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "invoices");
    const head = git(dir, "rev-parse", "HEAD");
    await call("GET", "/api/explore-drafts");
    const before = git(dir, "rev-parse", session.current()!.ref);
    const parent = { route: "/invoices", file: "src/pages/Invoices.tsx" };

    const r = await call("POST", "/api/explore-drafts", { prompt: "explore a calmer Invoices", name: "invoices", parent });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const explore = r.body.explore as Array<{ id: string; parent: unknown; files: string[]; intent: { asked: string; references: string[] } }>;
    expect(explore.map((d) => d.id)).toEqual(["invoices"]);
    expect(explore[0]!.parent).toEqual(parent);
    expect(explore[0]!.files).toEqual(["A.tsx"]);
    expect(explore[0]!.intent.asked).toBe("explore a calmer Invoices");
    // intent.md names the screen, its file and the version it was read at.
    expect(parentSeedOf(explore[0]!.intent.references)).toEqual({
      route: "/invoices",
      file: "src/pages/Invoices.tsx",
      version: createHash("sha256").update(INVOICES).digest("hex"),
    });
    const take = ((await call("GET", "/api/explore-drafts/invoices")).body.files as Record<string, string>)["A.tsx"]!;
    // The screen's own code, its imports rewritten for inspa/drafts/invoices/, and the fake agent's edit on it.
    expect(take).toContain('<Card title="Invoices" />');
    expect(take).toContain('<Button label="New invoice" />');
    expect(take).toContain('from "../../../src/components/Card"');
    expect(take).toContain('import "../../../src/tokens.css";');
    expect(take).not.toContain('"../components/');
    expect(take).toMatch(/data-inspa-edit="a"/);
    // RN-11 on the fake agent's result: 0 off-token values.
    expect((await call("GET", "/api/explore-drafts/invoices/render")).body.check).toEqual({ offToken: 0, proposals: [] });

    const three = await call("POST", "/api/explore-drafts", { prompt: "explore a calmer Invoices", name: "calm", parent, takes: 3 });
    const ids = (three.body.explore as Array<{ id: string; parent: unknown }>).map((d) => [d.id, d.parent]);
    expect(ids).toEqual([
      ["calm-a", parent],
      ["calm-b", parent],
      ["calm-c", parent],
    ]);
    for (const id of ["calm-a", "calm-b", "calm-c"])
      expect(((await call("GET", `/api/explore-drafts/${id}`)).body.files as Record<string, string>)["A.tsx"]).toContain('<Card title="Invoices" />');

    // Never the working tree, the project's history or the design's.
    const s = session.current()!;
    expect(s.checkpoints).toHaveLength(1);
    expect(git(dir, "rev-parse", s.ref)).toBe(before);
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(existsSync(path.join(dir, "inspa"))).toBe(false);
    expect(git(dir, "status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(await readFile(path.join(dir, "src/pages/Invoices.tsx"), "utf8")).toBe(INVOICES);
  });

  it("falls back to the placeholder page when the parent has no file, and says so", async () => {
    const r = await call("POST", "/api/explore-drafts", { prompt: "explore a calmer Invoices", name: "nofile", parent: { route: "/invoices" } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [made] = r.body.explore as Array<{ intent: { references: string[] } }>;
    expect(parentSeedOf(made!.intent.references)).toBeUndefined();
    expect(made!.intent.references.join(" ")).toMatch(/no file to start from.*blank page/);
    const missing = await call("POST", "/api/explore-drafts", { prompt: "x", name: "gone", parent: { route: "/gone", file: "src/pages/Gone.tsx" } });
    expect((missing.body.explore as Array<{ intent: { references: string[] } }>)[0]!.intent.references.join(" ")).toMatch(/blank page/);
    expect(((await call("GET", "/api/explore-drafts/gone")).body.files as Record<string, string>)["A.tsx"]).toMatch(/data-inspa-edit="a"/);
    expect(status()).toBe("");
  });
});

describe("Make it real back onto the parent screen (FR-19, #775)", () => {
  const INVOICES =
    'import { Card } from "../components/Card";\n\nexport default function Invoices() {\n  return (\n    <main>\n      <Card title="Invoices" />\n    </main>\n  );\n}\n';
  const parent = { route: "/invoices", file: "src/pages/Invoices.tsx" };

  beforeEach(async () => {
    await write("src/tokens.css", ":root {\n  --space-2: 8px;\n  --space-4: 16px;\n  --color-surface: #fffbeb;\n}\n");
    await write("src/pages/Invoices.tsx", INVOICES);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "invoices");
  });

  it("x3, pick one with a reason, and the pick replaces the screen's file as one step; Undo puts both back", async () => {
    await call("POST", "/api/explore-drafts", { prompt: "explore a calmer Invoices", name: "calm", parent, takes: 3 });
    const picked = await call("POST", "/api/explore-drafts/calm-b/pick", {
      losers: ["calm-a", "calm-c"],
      why: "calmest",
      reasons: { "calm-a": ["too loud"], "calm-c": ["too busy"] },
    });
    expect(picked.status, JSON.stringify(picked.body)).toBe(200);
    const listed = (await call("GET", "/api/explore-drafts")).body.drafts as Array<{ id: string; rejected?: { reasons: string[] } }>;
    expect(listed.map((d) => [d.id, d.rejected?.reasons ?? null])).toEqual([
      ["calm-a", ["too loud"]],
      ["calm-b", null],
      ["calm-c", ["too busy"]],
    ]);
    const take = ((await call("GET", "/api/explore-drafts/calm-b")).body.files as Record<string, string>)["A.tsx"]!;
    const steps = session.current()!.checkpoints.length;

    const r = await call("POST", "/api/explore-drafts/calm-b/make-real", { to: "route" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const made = r.body.made as { page: { file: string; route: string }; files: string[] };
    expect(made.page).toEqual(parent);
    expect(made.files).toEqual(["src/pages/Invoices.tsx"]);
    const page = await readFile(path.join(dir, "src/pages/Invoices.tsx"), "utf8");
    expect(page).not.toBe(INVOICES);
    expect(page).toMatch(/data-inspa-edit="b"/);
    expect(page).toContain('from "../components/Card"');
    expect(take).toContain('from "../../../src/components/Card"');
    expect(session.current()!.checkpoints.length).toBe(steps + 1);
    expect(session.current()!.checkpoints.at(-1)!.summary).toMatch(/calm-b at \/invoices/);
    expect(((await call("GET", "/api/explore-drafts")).body.drafts as Array<{ id: string }>).map((d) => d.id)).toEqual(["calm-a", "calm-c"]);

    expect((await fetch(`${base}/api/session/undo`, { method: "POST" })).status).toBe(200);
    expect(await readFile(path.join(dir, "src/pages/Invoices.tsx"), "utf8")).toBe(INVOICES);
    expect(((await call("GET", "/api/explore-drafts")).body.drafts as Array<{ id: string }>).map((d) => d.id)).toEqual(["calm-a", "calm-b", "calm-c"]);
    expect(status()).toBe("");
  });

  it("starts from the screen as it is now, unsaved session edits included, and goes back onto it", async () => {
    const edited = INVOICES.replace('title="Invoices"', 'title="Invoices this month"');
    await write("src/pages/Invoices.tsx", edited);
    await call("POST", "/api/explore-drafts", { prompt: "explore a calmer Invoices", name: "calm", parent });
    expect(((await call("GET", "/api/explore-drafts/calm")).body.files as Record<string, string>)["A.tsx"]).toContain("Invoices this month");
    const r = await call("POST", "/api/explore-drafts/calm/make-real", { to: "route" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await readFile(path.join(dir, "src/pages/Invoices.tsx"), "utf8")).toContain("Invoices this month");
  });

  it("refuses onto the screen in plain words once its file changed since the seed; as a draft still works", async () => {
    await call("POST", "/api/explore-drafts", { prompt: "explore a calmer Invoices", name: "calm", parent });
    const changed = INVOICES.replace('title="Invoices"', 'title="All invoices"');
    await write("src/pages/Invoices.tsx", changed);
    const r = await call("POST", "/api/explore-drafts/calm/make-real", { to: "route" });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/\/invoices screen has changed since this explore draft started from it.*Make it real as a draft instead/);
    expect(await readFile(path.join(dir, "src/pages/Invoices.tsx"), "utf8")).toBe(changed);
    const asDraft = await call("POST", "/api/explore-drafts/calm/make-real", {});
    expect(asDraft.status, JSON.stringify(asDraft.body)).toBe(200);
    expect(existsSync(path.join(dir, "inspa/drafts/calm/A.tsx"))).toBe(true);
    expect(readFileSync(path.join(dir, "inspa/drafts/calm/intent.md"), "utf8")).toContain("started from screen /invoices");
  });
});

describe("Make this x3 on a screen pinned to a state (DX-11, #1539)", () => {
  // Ledgerly's shape: one page, its states as branches of one conditional.
  const INVOICES = [
    'import { Card } from "../components/Card";',
    "",
    'export default function Invoices({ state = "normal" }: { state?: "normal" | "empty" | "error" }) {',
    "  return (",
    "    <main>",
    '      <Card title="Invoices" />',
    '      {state === "error" ? (',
    '        <p className="state">We couldn\'t load your invoices</p>',
    '      ) : state === "empty" ? (',
    '        <p className="state">No invoices yet</p>',
    "      ) : (",
    "        <table />",
    "      )}",
    "    </main>",
    "  );",
    "}",
    "",
  ].join("\n");
  const empty = { route: "/invoices", file: "src/pages/Invoices.tsx", state: "empty" };
  const box = [{ kind: "box", x: 0, y: 0, w: 300, h: 120 }];

  beforeEach(async () => {
    await write("src/pages/Invoices.tsx", INVOICES);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "invoices");
  });

  it("seeds each take at the empty branch, names it for the state, and Make it real changes only the empty-state JSX", async () => {
    const made = await call("POST", "/api/sketch-drafts", { marks: box, name: "invoices-empty", takes: 3, parent: empty });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const explore = made.body.explore as Array<{ id: string; parent: { state?: string } }>;
    expect(explore.map((r) => [r.id, r.parent.state])).toEqual([
      ["invoices-empty-a", "empty"],
      ["invoices-empty-b", "empty"],
      ["invoices-empty-c", "empty"],
    ]);
    // Each take's edit lands in what the page draws when empty, not on the page's root.
    const take = ((await call("GET", "/api/explore-drafts/invoices-empty-b")).body.files as Record<string, string>)["A.tsx"]!;
    expect(take).toMatch(/<p data-inspa-edit="b"[^\n]*>No invoices yet/);
    expect(take).toContain("<main>\n");
    // Its render shows the empty state: the page's state prop, and the frame state its data comes from.
    const pages = (await call("GET", "/api/explore-drafts/invoices-empty-b/render")).body.pages as Record<string, string>;
    const q = new URL(pages.A!, "http://x").searchParams;
    expect(JSON.parse(q.get("props")!)).toEqual({ state: "empty" });
    expect(q.get("__inspa_state")).toBe("empty");

    const picked = await call("POST", "/api/explore-drafts/invoices-empty-b/pick", { losers: ["invoices-empty-a", "invoices-empty-c"] });
    expect(picked.status, JSON.stringify(picked.body)).toBe(200);
    const r = await call("POST", "/api/explore-drafts/invoices-empty-b/make-real", { to: "route" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const page = await readFile(path.join(dir, "src/pages/Invoices.tsx"), "utf8");
    const before = INVOICES.split("\n");
    const after = page.split("\n");
    expect(after.length).toBe(before.length);
    const changed = after.flatMap((line, i) => (line === before[i] ? [] : [i]));
    expect(changed.map((i) => before[i])).toEqual(['        <p className="state">No invoices yet</p>']);
    expect(after[changed[0]!]).toMatch(/data-inspa-edit="b"/);
  });

  it("only the state's branch lands even when the take changed other parts of the page", async () => {
    await call("POST", "/api/sketch-drafts", { marks: box, name: "invoices-empty", takes: 3, parent: empty });
    const files = ((await call("GET", "/api/explore-drafts/invoices-empty-a")).body.files as Record<string, string>)["A.tsx"]!;
    const loud = files.replace('<Card title="Invoices" />', '<Card title="Everything changed" />').replace("<table />", "<ul />");
    expect((await call("POST", "/api/explore-drafts/invoices-empty-a/files", { files: { "A.tsx": loud } })).status).toBe(200);
    const r = await call("POST", "/api/explore-drafts/invoices-empty-a/make-real", { to: "route" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const page = await readFile(path.join(dir, "src/pages/Invoices.tsx"), "utf8");
    expect(page).toContain('<Card title="Invoices" />');
    expect(page).toContain("<table />");
    expect(page).toMatch(/data-inspa-edit="a"[^\n]*>No invoices yet/);
  });

  it("says plainly when nothing in the page draws the state, and writes nothing", async () => {
    const made = await call("POST", "/api/sketch-drafts", { marks: box, name: "invoices-loading", takes: 3, parent: { ...empty, state: "loading" } });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const r = await call("POST", "/api/explore-drafts/invoices-loading-a/make-real", { to: "route" });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/Nothing on the \/invoices screen draws its loading state.*Make it real as a draft instead/);
    expect(await readFile(path.join(dir, "src/pages/Invoices.tsx"), "utf8")).toBe(INVOICES);
  });

  it("refuses a state that isn't a state name", async () => {
    const r = await call("POST", "/api/sketch-drafts", { marks: box, takes: 3, parent: { ...empty, state: "../x" } });
    expect(r.status).toBe(400);
  });
});

describe("rewriteRelativeImports / parentSeedOf", () => {
  it("rewrites every relative specifier for the new place and leaves library imports alone", () => {
    const code = [
      'import React from "react";',
      "import { a } from './lib/a';",
      'import "./Invoices.css";',
      'export { b } from "../shared/b";',
      'const C = lazy(() => import("./C"));',
    ].join("\n");
    const out = rewriteRelativeImports(code, "src/pages/Invoices.tsx", "inspa/drafts/calm/A.tsx");
    expect(out).toBe(
      [
        'import React from "react";',
        "import { a } from '../../../src/pages/lib/a';",
        'import "../../../src/pages/Invoices.css";',
        'export { b } from "../../../src/shared/b";',
        'const C = lazy(() => import("../../../src/pages/C"));',
      ].join("\n"),
    );
    expect(rewriteRelativeImports('import x from "./x";', "inspa/drafts/a/A.tsx", "inspa/drafts/b/A.tsx")).toBe('import x from "../a/x";');
  });

  it("gives a screen with only named exports a default export for its take, and leaves one that has it alone", () => {
    const named = "export function InvoicesPage() {\n  return <main />;\n}\n";
    expect(withDefaultExport(named)).toBe(`${named}export { InvoicesPage as default }; // inspa: this screen's page in its explore draft\n`);
    expect(takeRootSrc("A.tsx", named)).toBeUndefined();
    const own = "export default function A() {\n  return <main />;\n}\n";
    expect(withDefaultExport(own)).toBe(own);
  });

  it("reads back the screen a take started from, in words with no git words", () => {
    const ref = parentSeedReference("/invoices", "src/pages/Invoices.tsx", "0123456789abcdef0123456789abcdef01234567");
    expect(hasGitWords(ref)).toBe(false);
    expect(parentSeedOf(["explore draft x", ref])).toEqual({
      route: "/invoices",
      file: "src/pages/Invoices.tsx",
      version: "0123456789abcdef0123456789abcdef01234567",
    });
    expect(parentSeedOf(["explore draft x"])).toBeUndefined();
  });
});

describe("takeRootSrc", () => {
  it("points the agent at the first element the take's page returns", () => {
    const code =
      'import { Card } from "./kit/Card";\n\nexport default function Plans() {\n  return (\n    <main className="x">\n      <Card />\n    </main>\n  );\n}\n';
    expect(takeRootSrc("inspa/drafts/plans/A.tsx", code)).toBe("inspa/drafts/plans/A.tsx:5:5");
    expect(takeRootSrc("A.tsx", "export const x = 1;\n")).toBeUndefined();
  });
});

describe("plain words (SY-3)", () => {
  it("never passes a git message on", () => {
    const raw = exploreFailure(new Error("git update-ref refs/inspa/explore/x failed: cannot lock ref"));
    expect(raw).toEqual({ status: 500, body: { ok: false, error: "Couldn't change the explore drafts. Try again.", reason: "explore-failed" } });
    expect(exploreFailure(new ExploreDraftError("busy", "the ref moved under the commit")).body.error).toBe("Couldn't change the explore drafts. Try again.");
    expect(exploreFailure(new ExploreDraftError("taken", 'There is already a draft called "x"')).body).toEqual({
      ok: false,
      error: 'There is already a draft called "x"',
      reason: "taken",
    });
  });

  it("checks bodies", () => {
    expect(() => parseExploreDraftRequest({ intent: { asked: "x" }, files: { "A.tsx": 1 } })).toThrow(/file 1/);
    expect(parseExploreDraftRequest({ intent: { asked: " x " }, files: { "A.tsx": "" }, parent: { route: "/plans" } })).toEqual({
      intent: { asked: "x" },
      files: { "A.tsx": "" },
      parent: { route: "/plans" },
    });
    expect(parseMakeRealRequest(undefined)).toEqual({ to: "draft" });
    expect(parseMakeRealRequest({ to: "route", take: "B" })).toEqual({ to: "route", take: "B" });
    expect(() => parseMakeRealRequest({ to: "elsewhere" })).toThrow();
    expect(() => parseMakeRealRequest({ to: "route", take: "b" })).toThrow();
  });
});

describe("Make it real shoots the pick's takes for the hand-off (DX-15, #1602)", () => {
  /** A stand-in PNG per page shot, built at run time: the signature plus the page it was asked for. */
  const fakePng = (url: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(url)]);

  async function serve(screenshot: Screenshotter): Promise<{ url: string; close: () => Promise<void> }> {
    const api = createEditRoutes({ root: dir, session, agent: () => getAgent("fake"), shots: { url: "http://app.test/", screenshot } }, [
      createSketchDraftsApi,
      createExploreDraftsApi,
    ]);
    const srv = createServer((req, res) => {
      const p = new URL(req.url ?? "/", "http://x").pathname;
      if (session.handle(req, res)) return;
      if (!api(req, res, p)) res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => srv.close(() => r())) };
  }

  const pickB = async (at: string) => {
    const post = (p: string, b: unknown) =>
      fetch(`${at}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then(async (r) => ({
        status: r.status,
        body: (await r.json()) as Record<string, unknown>,
      }));
    expect((await post("/api/sketch-drafts", { marks: BOXES_AND_ARROWS, takes: 3, name: "plans" })).status).toBe(200);
    const picked = await post("/api/explore-drafts/plans-b/pick", {
      losers: ["plans-a", "plans-c"],
      why: "clearest plan cards",
      criteria: ["scannable"],
      reasons: { "plans-a": ["too busy"], "plans-c": ["button too far down"] },
    });
    expect(picked.status).toBe(200);
    return post;
  };

  it("keeps a picture of every take on the explore ref, so the hand-off's Explored section shows all three", async () => {
    const asked: string[] = [];
    const shoot: Screenshotter = async (reqs) => {
      for (const r of reqs) {
        asked.push(r.url);
        await writeFile(r.pageFile, fakePng(r.url));
      }
      return reqs.map((r) => r.pageFile);
    };
    const app = await serve(shoot);
    try {
      const post = await pickB(app.url);
      const made = await post("/api/explore-drafts/plans-b/make-real", {});
      expect(made.status).toBe(200);
      // One shot per take, each on its own component page of the app, at desktop width.
      expect(asked).toHaveLength(3);
      for (const u of asked) expect(u).toMatch(/^http:\/\/app\.test\/__inspa\/component\?/);
      const s = session.current()!;
      // The losers keep theirs on the ref; the winner's is in the change before Make it real cleared it.
      for (const [id, l] of [
        ["plans-a", "A"],
        ["plans-c", "C"],
      ])
        expect(execFileSync("git", ["cat-file", "-e", `${exploreRef(s.id)}:${id}/shots/${l}.png`], { cwd: dir }).length).toBe(0);
      const shotsDir = path.join(dir, ".inspa", "explored");
      const summary = await pickSummaryForHandoff(dir, s.id, [s.checkpoints[s.cur]!.at], { shotsDir });
      expect(summary.shots.map((x) => x.option).sort()).toEqual(["A", "B", "C"]);
      const section = summary.section((name, alt) => `![${alt}](https://example.test/${name})`).join("\n");
      expect(section.match(/!\[take [ABC]\]/g)).toHaveLength(3);
      expect(section).toContain("**B (picked)**");
      expect(section).not.toContain("couldn't be attached");
      // A thumbnail never becomes part of the page or the draft's files.
      expect(git(dir, "status", "--porcelain", "--untracked-files=all")).not.toMatch(/\.png/);
    } finally {
      await app.close();
    }
  });

  it("still makes it real when the pictures can't be taken, and the section says so in one sentence", async () => {
    const app = await serve(async () => {
      throw new Error("no screenshot browser");
    });
    try {
      const post = await pickB(app.url);
      expect((await post("/api/explore-drafts/plans-b/make-real", {})).status).toBe(200);
      const s = session.current()!;
      const summary = await pickSummaryForHandoff(dir, s.id, [s.checkpoints[s.cur]!.at], { shotsDir: path.join(dir, ".inspa", "explored") });
      expect(summary.trails).toHaveLength(1);
      expect(summary.shots).toEqual([]);
      expect(summary.section(() => "x")).toContain("_Pictures of the takes couldn't be attached to this hand-off._");
    } finally {
      await app.close();
    }
  });

  it("shoots nothing for an explore draft that wasn't picked", async () => {
    let shots = 0;
    expect(
      await shootPickTakes(dir, session.current()?.id ?? "none", "plans-b", "http://app.test", async (r) => {
        shots += r.length;
        return [];
      }),
    ).toEqual([]);
    expect(shots).toBe(0);
  });
});
