/**
 * A draft's drawing over the daemon (draft-scene-api.ts, #1150): a project with no git keeps it in `inspa/canvas.json`,
 * a repo design on the session's explore ref with `git status` clean; refusals are plain sentences.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EditHistory, EXPLORE_CANVAS_FILE, exploreRef } from "@inspa/core";
import { SCENE_VERSION } from "@inspa/protocol";
import { createDraftSceneApi, DRAFT_MOTION_PATH, DRAFT_SCENE_PATH, MAKE_REAL_PATH } from "./draft-scene-api.js";
import { createEditRoutes } from "./edit-routes.js";
import { createBlankDraftApi } from "./prototypes.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const drawing = {
  version: SCENE_VERSION,
  layers: [
    { id: "f1", kind: "frame", name: "Frame 1", parent: null, box: { x: 0, y: 0, w: 320, h: 200 } },
    { id: "r1", kind: "rect", name: "Rectangle", parent: "f1", box: { x: 10, y: 10, w: 100, h: 50 } },
    { id: "t1", kind: "text", name: "Text", parent: "f1", box: { x: 10, y: 80, w: 120, h: 24 }, text: "Hello" },
  ],
};

let dir: string;
let server: Server | undefined;
let base: string;
let session: SessionState | undefined;

async function start(root: string, withSession: boolean, pages = false): Promise<void> {
  session = withSession ? createSessionState(root) : undefined;
  const apis = pages ? [createDraftSceneApi, createBlankDraftApi] : [createDraftSceneApi];
  const routes = createEditRoutes({ root, ...(session ? { session } : {}), history: new EditHistory() }, apis);
  server = createServer((req, res) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    if (!routes(req, res, p) && !session?.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

const put = (body: unknown) => fetch(base + DRAFT_SCENE_PATH, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("/api/draft-scene", () => {
  it("keeps a no-git draft's drawing in its folder's inspa/canvas.json", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-draft-scene-api-"));
    await start(dir, false);
    expect(await (await fetch(base + DRAFT_SCENE_PATH)).json()).toEqual({ scene: null, where: "folder" });
    const saved = await put({ scene: drawing });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ ok: true, where: "folder" });
    expect(JSON.parse(readFileSync(path.join(dir, "inspa", "canvas.json"), "utf8")).scene).toEqual(drawing);
    expect(await (await fetch(base + DRAFT_SCENE_PATH)).json()).toEqual({ scene: drawing, where: "folder" });
    expect((await put({ scene: drawing, frame: "draft-a" })).status).toBe(200);
    expect((await (await fetch(`${base}${DRAFT_SCENE_PATH}?frame=draft-a`)).json()).scene).toEqual(drawing);
  });

  it("keeps a started-from-zero draft in the projects folder (local git, no remote) in inspa/canvas.json", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-draft-scene-api-"));
    const project = path.join(dir, "habit-tracker");
    await mkdir(project);
    await writeFile(path.join(project, "package.json"), JSON.stringify({ name: "app" }));
    git(project, "init", "-q", "-b", "main");
    git(project, "config", "user.email", "t@example.com");
    git(project, "config", "user.name", "Maya");
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "init");
    const before = process.env.INSPA_PROJECTS_DIR;
    process.env.INSPA_PROJECTS_DIR = dir;
    try {
      await start(project, true);
      expect(await (await put({ scene: drawing })).json()).toEqual({ ok: true, where: "folder" });
      expect(JSON.parse(readFileSync(path.join(project, "inspa", "canvas.json"), "utf8")).scene).toEqual(drawing);
    } finally {
      if (before === undefined) delete process.env.INSPA_PROJECTS_DIR;
      else process.env.INSPA_PROJECTS_DIR = before;
    }
  });

  it("keeps a repo design's drawing on the explore ref, git status clean", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-draft-scene-api-"));
    await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "app" }));
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "Maya");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");
    await start(dir, true);
    const saved = await put({ scene: drawing });
    expect(await saved.json()).toEqual({ ok: true, where: "explore" });
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(existsSync(path.join(dir, "inspa"))).toBe(false);
    const id = (await session!.ensure()).id;
    expect(JSON.parse(git(dir, "cat-file", "blob", `${exploreRef(id)}:${EXPLORE_CANVAS_FILE}`)).scene).toEqual(drawing);
    expect(await (await fetch(base + DRAFT_SCENE_PATH)).json()).toEqual({ scene: drawing, where: "explore" });
  });

  it("refuses bad bodies in plain sentences", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-draft-scene-api-"));
    await start(dir, false);
    const notJson = await fetch(base + DRAFT_SCENE_PATH, { method: "PUT", body: "{" });
    expect(notJson.status).toBe(400);
    expect((await notJson.json()).error).toBe("Send the drawing as JSON: { scene, frame? }.");
    const noScene = await put({});
    expect(noScene.status).toBe(400);
    const bad = await put({ scene: { version: SCENE_VERSION, layers: [{ ...drawing.layers[1] }] } });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/^That drawing can't be saved: /);
    const badFrame = await put({ scene: drawing, frame: "../../etc" });
    expect(badFrame.status).toBe(400);
    expect((await badFrame.json()).error).toMatch(/no draft frame/);
    expect((await fetch(base + DRAFT_SCENE_PATH, { method: "DELETE" })).status).toBe(405);
    expect(existsSync(path.join(dir, "inspa", "canvas.json"))).toBe(false);
  });

  it("makes a drawing real: one TSX file per screen under inspa/drafts/, notes left on the canvas (DR-9)", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-draft-scene-api-"));
    await writeFile(path.join(dir, "tokens.css"), ":root { --space-2: 8px; --space-3: 12px; --color-ink: #111; }\n");
    await start(dir, false);
    const makeReal = (body: unknown) =>
      fetch(base + MAKE_REAL_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const none = await makeReal({});
    expect(none.status).toBe(400);
    expect((await none.json()).error).toBe("Nothing to make real yet: draw a frame first.");
    const scene = {
      ...drawing,
      layers: [
        ...drawing.layers.map((l) => (l.kind === "text" ? { ...l, color: { token: "--color-ink" } } : l)),
        { id: "n1", kind: "note", parent: null, box: { x: 400, y: 0, w: 200, h: 80 }, text: "Ask finance" },
      ],
    };
    await put({ scene });
    const dry = await (await makeReal({ dryRun: true })).json();
    expect(dry.dryRun).toBe(true);
    expect(dry.files[0].path).toBe("inspa/drafts/Frame1.tsx");
    expect(existsSync(path.join(dir, "inspa", "drafts"))).toBe(false);
    const made = await makeReal({});
    const body = await made.json();
    expect(made.status).toBe(200);
    expect(body).toMatchObject({ ok: true, files: ["inspa/drafts/Frame1.tsx"], screens: [{ id: "f1", component: "Frame1" }], untidy: [], left: ["n1"] });
    const code = readFileSync(path.join(dir, "inspa", "drafts", "Frame1.tsx"), "utf8");
    expect(code).toContain("export default function Frame1()");
    expect(code).toContain('color: "var(--color-ink)"');
    expect(code).not.toContain("Ask finance");
    // Scene to code once: the file is code now, so a second Make it real asks before replacing it.
    const again = await makeReal({});
    expect(again.status).toBe(409);
    expect((await again.json()).error).toMatch(/is already code/);
    expect((await makeReal({ replace: true })).status).toBe(200);
    expect((await makeReal({ format: "svg" })).status).toBe(400);
    expect((await makeReal({ screen: "nope", dryRun: true })).status).toBe(400);
    expect((await fetch(base + MAKE_REAL_PATH)).status).toBe(405);
  });
});

describe("a drawn frame made a page (#1932, PF-Explore › P0-7)", () => {
  it("writes the frame's code at the page's place with its route, the repo's component imported, one session step", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-draft-scene-page-"));
    cpSync(path.resolve(import.meta.dirname, "../../../e2e/fixtures/react-router-app"), dir, { recursive: true });
    await writeFile(path.join(dir, "tokens.css"), ":root { --space-2: 8px; --space-3: 12px; }\n");
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "Maya");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");
    await start(dir, true, true);
    const scene = {
      version: SCENE_VERSION,
      layers: [
        { id: "d1", kind: "frame", name: "Draft", parent: null, box: { x: 2000, y: 0, w: 1280, h: 800 } },
        {
          id: "c1",
          kind: "component",
          name: "Sidebar",
          component: "Sidebar",
          from: "src/layout/Sidebar.tsx",
          parent: "d1",
          box: { x: 0, y: 0, w: 240, h: 800 },
        },
      ],
    };
    expect((await put({ scene })).status).toBe(200);
    const makePage = (body: unknown) =>
      fetch(`${base}/api/drafts/make-page`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const res = await makePage({ name: "Draft", frame: "d1" });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, route: "/draft", file: "src/pages/Draft.tsx", component: "Draft", offToken: [] });
    expect(typeof body.step).toBe("number");
    const page = readFileSync(path.join(dir, "src/pages/Draft.tsx"), "utf8");
    expect(page).toContain('import { Sidebar } from "../layout/Sidebar";');
    expect(page).toContain("export default function Draft()");
    expect(page).toContain("<Sidebar");
    expect(readFileSync(path.join(dir, "src/App.tsx"), "utf8")).toContain('<Route path="draft" element={<Draft />} />');
    expect(existsSync(path.join(dir, "inspa", "drafts", "Draft.tsx"))).toBe(false);
    // Refusals: a frame that isn't on the canvas, a frame and a draft at once, an id that isn't one.
    expect((await makePage({ name: "Other", frame: "nope" })).status).toBe(400);
    expect((await makePage({ name: "Other", frame: "d1", draft: "pricing" })).status).toBe(400);
    expect((await makePage({ name: "Other", frame: "../x" })).status).toBe(400);
  });
});

describe("/api/draft-scene/motion (#1600)", () => {
  const change = {
    transition: [{ property: "background-color", durationMs: 150, easing: "ease-out", delayMs: 0 }],
    states: { hover: [{ prop: "background-color", value: "#1d4ed8" }] },
  };
  const post = (body: unknown) =>
    fetch(base + DRAFT_MOTION_PATH, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("takes the Motion section's change on a draft element and returns it with the draft", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-draft-motion-api-"));
    await start(dir, false);
    expect((await put({ scene: drawing, frame: "draft-a" })).status).toBe(200);
    expect(await (await fetch(`${base}${DRAFT_MOTION_PATH}?frame=draft-a`)).json()).toEqual({ motion: {}, where: "folder" });
    const saved = await post({ layer: "r1", frame: "draft-a", patch: change });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ ok: true, motion: change, where: "folder" });
    expect(await (await fetch(`${base}${DRAFT_MOTION_PATH}?frame=draft-a`)).json()).toEqual({ motion: { r1: change }, where: "folder" });
    // The drawing is untouched, and saving it again keeps the motion.
    expect((await (await fetch(`${base}${DRAFT_SCENE_PATH}?frame=draft-a`)).json()).scene).toEqual(drawing);
    expect((await put({ scene: drawing, frame: "draft-a" })).status).toBe(200);
    expect((await (await fetch(`${base}${DRAFT_MOTION_PATH}?frame=draft-a`)).json()).motion).toEqual({ r1: change });
    const cleared = await post({ layer: "r1", frame: "draft-a", patch: { transition: [], states: { hover: [{ prop: "background-color", value: "" }] } } });
    expect((await cleared.json()).motion).toBeNull();
  });

  it("keeps a repo design's motion on the explore ref, git status clean", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-draft-motion-api-"));
    await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "app" }));
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@example.com");
    git(dir, "config", "user.name", "Maya");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");
    await start(dir, true);
    expect(await (await post({ layer: "r1", frame: "f-1", patch: change })).json()).toEqual({ ok: true, motion: change, where: "explore" });
    expect(git(dir, "status", "--porcelain")).toBe("");
    const id = (await session!.ensure()).id;
    expect(JSON.parse(git(dir, "cat-file", "blob", `${exploreRef(id)}:${EXPLORE_CANVAS_FILE}`)).motion.scenes["f-1"].r1).toEqual(change);
  });

  it("refuses bad changes in plain sentences and writes nothing", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-draft-motion-api-"));
    await start(dir, false);
    expect((await fetch(base + DRAFT_MOTION_PATH, { method: "POST", body: "{" })).status).toBe(400);
    const noLayer = await post({ patch: change });
    expect(noLayer.status).toBe(400);
    expect((await noLayer.json()).error).toMatch(/^Send the change as JSON/);
    const injected = await post({ layer: "r1", patch: { states: { hover: [{ prop: "color", value: "red} body{x:y" }] } } });
    expect(injected.status).toBe(400);
    expect((await injected.json()).error).toMatch(/^That motion can't be saved: /);
    expect((await post({ layer: "r1", frame: "../x", patch: change })).status).toBe(400);
    expect((await fetch(base + DRAFT_MOTION_PATH, { method: "DELETE" })).status).toBe(405);
    expect(existsSync(path.join(dir, "inspa", "canvas.json"))).toBe(false);
  });
});
