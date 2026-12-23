/**
 * Component preview API (#260): POST /api/component-preview runs the component edit in a
 * scratch worktree with usage close-ups; Keep → one session step; Discard → nothing changed.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory, FakeAgent, landHeldRun, listHeldRuns, type DevServerStarter, type ScreenshotRequest, writeAgentControls } from "@inspa/core";
import { createVariantsApi, type VariantsApi } from "./api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const FIXTURE = fileURLToPath(new URL("../../core/test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
// The <button> inside Button.tsx, edited as the component (the "The <Button> component" scope).
const selection = { src: "src/Button.tsx:2:10", component: "Button", tag: "button", usage: "src/App.tsx:13:9", scope: "component" };

let dir: string;
let repo: string;
let server: Server;
let base: string;
let api: VariantsApi;
let session: SessionState;
let history: EditHistory;
let shots: ScreenshotRequest[][];

async function start() {
  session = createSessionState(repo);
  history = new EditHistory();
  const startDevServer: DevServerStarter = async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => undefined });
  api = createVariantsApi({
    root: repo,
    agent: () => new FakeAgent(),
    beforeUrl: "http://localhost:5173/",
    startDevServer,
    session,
    history,
    screenshot: async (reqs) => {
      shots.push(reqs);
      const out: string[] = [];
      for (const r of reqs) {
        if (r.elementFile) {
          await writeFile(r.elementFile, `png:${r.url}`);
          out.push(r.elementFile);
        }
      }
      return out;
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

const post = (p: string, body: unknown = {}) =>
  fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

interface PublicPreview {
  id: string;
  branch: string;
  url: string;
  component: string;
  components?: string[];
  file?: string;
  pagePath: string;
  changedFiles: string[];
  usages: Array<{ src: string; text?: string; before?: string; after?: string }>;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-cpreview-api-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  shots = [];
  await start();
});

afterEach(async () => {
  await api?.close();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  await rm(dir, { recursive: true, force: true });
});

describe("/api/component-preview for several components (#1368)", () => {
  it("previews every selected component's edit, with the usages of each", async () => {
    // A second shared component, used once in App.tsx.
    await writeFile(
      path.join(repo, "src/Chip.tsx"),
      'export function Chip(props: { children?: unknown }) {\n  return <span {...props} className="chip" />;\n}\n',
    );
    const app = await readFile(path.join(repo, "src/App.tsx"), "utf8");
    await writeFile(
      path.join(repo, "src/App.tsx"),
      app
        .replace('import { Button } from "./Button";', 'import { Button } from "./Button";\nimport { Chip } from "./Chip";')
        .replace("<h1>Invoices</h1>", "<h1>Invoices</h1>\n      <Chip>New</Chip>"),
    );
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "chip");
    const both = {
      ...selection,
      usage: "src/App.tsx:15:9",
      also: [{ src: "src/Chip.tsx:2:10", component: "Chip", usage: "src/App.tsx:8:7", scope: "component" }],
    };
    const res = await post("/api/component-preview", { prompt: "Rounder corners", selection: both });
    expect(res.status).toBe(200);
    const { preview } = (await res.json()) as { preview: PublicPreview };
    expect(preview.component).toBe("Button");
    expect(preview.components).toEqual(["Button", "Chip"]);
    expect(preview.changedFiles).toEqual(["src/Button.tsx", "src/Chip.tsx"]);
    // The usages of both components, the primary's first.
    expect(preview.usages.map((u) => u.src.replace(/:\d+$/, ""))).toEqual(["src/App.tsx:15", "src/App.tsx:8"]);
    // Nothing changed in the working tree until Keep.
    expect(git(repo, "status", "--porcelain")).toBe("");
    const keep = await post("/api/component-preview/keep");
    expect(keep.status).toBe(200);
    const kept = (await keep.json()) as { step: { summary?: string } };
    expect(kept.step.summary).toBe("<Button> and <Chip> components edit, previewed across 2 usages");
    expect(await readFile(path.join(repo, "src/Chip.tsx"), "utf8")).toContain("data-inspa-edit");
    expect(await readFile(path.join(repo, "src/Button.tsx"), "utf8")).toContain("data-inspa-edit");
    expect(session.current()?.cur).toBe(1);
  });
});

describe("/api/component-preview (#260)", () => {
  it("previews in a scratch worktree with usage close-ups, then Discard leaves the working tree untouched", async () => {
    const file = path.join(repo, "src/Button.tsx");
    const original = await readFile(file, "utf8");
    const res = await post("/api/component-preview", { prompt: "Rounder buttons", selection, pagePath: "/invoices" });
    expect(res.status).toBe(200);
    const { preview } = (await res.json()) as { preview: PublicPreview };
    expect(preview).toMatchObject({
      component: "Button",
      file: "src/Button.tsx",
      branch: "inspa/preview-button-a",
      pagePath: "/invoices",
      changedFiles: ["src/Button.tsx"],
    });
    expect(preview.usages).toHaveLength(1);
    expect(preview.usages[0]!.src).toBe("src/App.tsx:13:9");
    expect(preview.usages[0]!.before).toMatch(/^\/api\/component-preview\/shot\/0\/before/);
    expect(JSON.stringify(preview)).not.toContain(repo); // no absolute paths
    expect(await readFile(file, "utf8")).toBe(original);
    expect(shots[0]!.map((r) => r.url)).toEqual(["http://localhost:5173/invoices", `${new URL(preview.url).origin}/invoices`]);

    // Close-ups are served; anything else is a 404.
    const after = await fetch(base + preview.usages[0]!.after!);
    expect(after.headers.get("content-type")).toBe("image/png");
    expect(await after.text()).toContain("/invoices");
    expect((await fetch(base + "/api/component-preview/shot/5/after")).status).toBe(404);

    const listed = (await (await fetch(base + "/api/component-preview")).json()) as { preview: PublicPreview | null };
    expect(listed.preview?.id).toBe(preview.id);

    expect((await post("/api/component-preview/discard")).status).toBe(200);
    expect(api.preview()).toBeUndefined();
    expect(((await (await fetch(base + "/api/component-preview")).json()) as { preview: unknown }).preview).toBeNull();
    expect(await readFile(file, "utf8")).toBe(original);
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(session.current()?.cur ?? 0).toBe(0);
  });

  it("Keep applies it as one session step that follow-ups see", async () => {
    await post("/api/component-preview", { prompt: "Rounder buttons", selection });
    const worktreeFile = path.join(api.preview()!.variant.appDir, "src/Button.tsx");
    const edited = await readFile(worktreeFile, "utf8");
    const res = await post("/api/component-preview/keep");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { step: { n: number; kind: string; summary: string } };
    expect(body.step).toMatchObject({ n: 1, kind: "prompt", summary: "<Button> component edit, previewed across 1 usage" });
    expect(await readFile(path.join(repo, "src/Button.tsx"), "utf8")).toBe(edited);
    expect(session.current()!.cur).toBe(1);
    expect(history.size).toBe(1);
    expect(existsSync(worktreeFile)).toBe(false);
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
    // Nothing left to keep.
    expect((await post("/api/component-preview/keep")).status).toBe(404);
  });

  it("refuses Keep on a clash with hand edits (409) and keeps the preview", async () => {
    await post("/api/component-preview", { prompt: "Rounder buttons", selection });
    const file = path.join(repo, "src/Button.tsx");
    const lines = (await readFile(file, "utf8")).split("\n");
    lines[1] = `${lines[1]} // hand edit`;
    await writeFile(file, lines.join("\n"));
    const res = await post("/api/component-preview/keep");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "conflict" });
    expect(api.preview()).toBeDefined();
  });

  it("needs a prompt and a component", async () => {
    expect((await post("/api/component-preview", { selection })).status).toBe(400);
    expect((await post("/api/component-preview", { prompt: "x", context: { target: { file: "src/App.tsx", line: 7 } } })).status).toBe(400);
  });
});

describe("Keep with Visual only on (#239)", () => {
  const SORT = /^src\/Button\.tsx: sorting\/logic: "const fakeOverdueFirst = /;
  /** A client that can show the held answer (`needsApproval`, no `step`) says so. */
  const HOLD = { holdForApproval: true };

  it("without holdForApproval (a client that reads only `step`), a behaviour change is kept flagged, not held", async () => {
    expect((await post("/api/component-preview", { prompt: "Rounder buttons fake:sort", selection })).status).toBe(200);
    const res = await post("/api/component-preview/keep");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { step: { n: number; kind: string }; needsApproval?: unknown };
    expect(body.step).toMatchObject({ n: 1, kind: "prompt" });
    expect(body.needsApproval).toBeUndefined();
    expect(await readFile(path.join(repo, "src/Button.tsx"), "utf8")).toContain("const fakeOverdueFirst = ");
    expect(session.current()!.checkpoints[1]!.behaviourChange!.reasons).toEqual([expect.stringMatching(SORT)]);
    expect(api.preview()).toBeUndefined();
    expect(await listHeldRuns(repo)).toEqual([]);
  });

  it("refuses a holdForApproval that is not a boolean (400), keeping the preview", async () => {
    expect((await post("/api/component-preview", { prompt: "Rounder buttons fake:sort", selection })).status).toBe(200);
    expect((await post("/api/component-preview/keep", { holdForApproval: "yes" })).status).toBe(400);
    expect(api.preview()).toBeDefined();
  });

  it("holds a preview whose edit changes behaviour for approval: no step, the files untouched, the preview removed", async () => {
    const file = path.join(repo, "src/Button.tsx");
    const original = await readFile(file, "utf8");
    writeAgentControls(repo, { visualOnly: true });
    expect((await post("/api/component-preview", { prompt: "Rounder buttons fake:sort", selection })).status).toBe(200);
    const res = await post("/api/component-preview/keep", HOLD);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: true; step?: unknown; needsApproval: { id: string; ref: string; reasons: string[] } };
    expect(body.step).toBeUndefined();
    expect(body.needsApproval).toMatchObject({ id: expect.stringMatching(/^preview-/), reasons: ["behaviour"] });
    expect(body.needsApproval.ref).toBe(`refs/inspa/runs/${body.needsApproval.id}`);
    expect(await readFile(file, "utf8")).toBe(original);
    expect(session.current()?.cur ?? 0).toBe(0);
    expect(history.size).toBe(0);
    expect(api.preview()).toBeUndefined();
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
    expect(git(repo, "status", "--porcelain")).toBe("");

    const [held, ...rest] = await listHeldRuns(repo);
    expect(rest).toEqual([]);
    expect(held).toMatchObject({ id: body.needsApproval.id, prompt: "Rounder buttons fake:sort", reasons: ["behaviour"], files: ["src/Button.tsx"] });
    expect(held!.summary).toContain(
      "Held for your approval before it lands: it changes how the app behaves, and Visual only is on: src/Button.tsx: sorting/logic",
    );
    expect(held!.step).toMatchObject({ kind: "prompt", component: "Button", summary: "<Button> component edit, previewed across 1 usage" });
    expect((held!.step as { behaviourChange: { reasons: string[] } }).behaviourChange.reasons).toEqual([expect.stringMatching(SORT)]);

    // Approved (the #142 path), the preview's edit is written as it was made.
    await landHeldRun(repo, held!.id);
    const now = await readFile(file, "utf8");
    expect(now).toContain("data-inspa-edit");
    expect(now).toContain("const fakeOverdueFirst = ");
  });

  it("holds nothing on a clash with hand edits (409) and keeps the preview", async () => {
    expect((await post("/api/component-preview", { prompt: "Rounder buttons fake:sort", selection })).status).toBe(200);
    const file = path.join(repo, "src/Button.tsx");
    const lines = (await readFile(file, "utf8")).split("\n");
    lines[1] = `${lines[1]} // hand edit`;
    await writeFile(file, lines.join("\n"));
    const res = await post("/api/component-preview/keep", HOLD);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "conflict", files: ["src/Button.tsx"] });
    expect(api.preview()).toBeDefined();
    expect(await listHeldRuns(repo)).toEqual([]);
  });

  it("keeps it at once, still flagged, with visualOnly: false (even when the client can show a hold)", async () => {
    await mkdir(path.join(repo, ".inspa"), { recursive: true });
    await writeFile(path.join(repo, ".inspa", "controls.json"), JSON.stringify({ visualOnly: false }));
    expect((await post("/api/component-preview", { prompt: "Rounder buttons fake:sort", selection })).status).toBe(200);
    const res = await post("/api/component-preview/keep", HOLD);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { step: { n: number } }).step.n).toBe(1);
    expect(await readFile(path.join(repo, "src/Button.tsx"), "utf8")).toContain("const fakeOverdueFirst = ");
    expect(session.current()!.checkpoints[1]!.behaviourChange!.reasons).toEqual([expect.stringMatching(SORT)]);
    expect(await listHeldRuns(repo)).toEqual([]);
  });
});
