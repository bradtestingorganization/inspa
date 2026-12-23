/**
 * Integration tests for + New screen (#436): `GET/POST /api/prototypes` on the real Inspa
 * server with a design session, on a temp git copy of examples/ledgerly, with the fake agent.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, type AgentAdapter, type EditTask, type Screenshotter } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer } from "../src/index.js";
import { freePrototypeSlug, WIREFRAME_IMPORT } from "../src/prototypes.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const invoices = fileURLToPath(new URL("../../../examples/ledgerly/", import.meta.url));

let dir: string;
let server: InspaServer | undefined;
let tasks: EditTask[] = [];
/** #361: an import the agent adds to the top of the file it edited, after the fake agent's own edit. */
let addImport: string | undefined;

const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
const read = (f: string) => readFileSync(join(dir, f), "utf8");

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-proto-api-"));
  cpSync(invoices, dir, {
    recursive: true,
    filter: (src) => !/[\\/](node_modules|dist)([\\/]|$)/.test(src.slice(invoices.length - 1)),
  });
  execFileSync("sh", ["-c", "mkdir -p .inspa && printf '*\\n' > .inspa/.gitignore"], { cwd: dir });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  tasks = [];
  addImport = undefined;
  await start();
});

/** (Re)starts the server; with `shots`, it takes screenshots as a design session does (#214, #305). */
async function start(shots?: { url: string; screenshot: Screenshotter }) {
  await server?.close();
  const fake = new FakeAgent();
  const agent: AgentAdapter = {
    name: "fake",
    run: async (task, o) => {
      tasks.push(task);
      const result = await fake.run(task, o);
      if (addImport) {
        const file = join(o.cwd, task.context.target.file);
        writeFileSync(file, `${addImport}\n${readFileSync(file, "utf8")}`);
      }
      return result;
    },
  };
  const session = createSessionState(dir);
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://localhost:5999/",
    port: 0,
    edit: { root: dir, agent, session, ...(shots ? { shots } : {}) },
    api: async (req, res) => session.handle(req, res),
  });
}

afterEach(async () => {
  await server?.close();
  server = undefined;
  // Windows: a git or watcher process started by the server may still hold the folder for a moment.
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const headers = () => ({ "content-type": "application/json", origin: new URL(server!.url).origin });
const post = (path: string, body: unknown = {}) => fetch(new URL(path, server!.url), { method: "POST", headers: headers(), body: JSON.stringify(body) });
const get = (path: string) => fetch(new URL(path, server!.url), { headers: headers() });

describe("prototype screens API (#436)", () => {
  it("creates inspa/drafts/<slug>/A.tsx with the agent, lists it, and reports it as the edit's changed file", async () => {
    expect(await (await get("/api/prototypes")).json()).toEqual({ prototypes: [] });
    const res = await post("/api/prototypes", { prompt: "Empty state for invoices with a call to action" });
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status, JSON.stringify(body)).toBe(200);
    const file = "inspa/drafts/empty-state-for-invoices-with/A.tsx";
    expect(body.prototype).toEqual({ slug: "empty-state-for-invoices-with", file, route: "/__inspa/proto/empty-state-for-invoices-with" });
    expect(body.files).toEqual([file]);
    const src = read(file);
    expect(src).toContain("export default function Prototype()");
    expect(src).toContain('data-inspa-edit="a"'); // the fake agent edited the page's <main>
    // The agent was told what to build and how.
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.prompt).toContain("Empty state for invoices with a call to action");
    expect(tasks[0]!.prompt).toMatch(/default export/);
    expect(tasks[0]!.prompt).toMatch(/app's own components/);
    // #437: each one carries where a handoff would promote it by default; #138: and its takes (one ask, take A, no pick).
    expect(await (await get("/api/prototypes")).json()).toEqual({
      prototypes: [
        {
          ...body.prototype,
          takes: ["A"],
          promote: { file: "src/pages/EmptyStateForInvoicesWith.tsx", route: "/empty-state-for-invoices-with" },
          doc: expect.objectContaining({ title: "Empty state for invoices with", chat: expect.any(String) }),
        },
      ],
    });
    // Nothing in the app's tracked source changed: the only new files are the draft's (#28).
    expect(git("status", "--porcelain")).toBe("?? inspa/\n");
  });

  it("an edit on the prototype afterwards sees the file change (diff + Design Check input)", async () => {
    await post("/api/prototypes", { prompt: "Settings", name: "Settings" });
    const file = "inspa/drafts/settings/A.tsx";
    const res = await post("/api/edit", { selection: { src: `${file}:7:7` }, prompt: "make the title blue" });
    const body = (await res.json()) as { ok: boolean; files: string[]; findings?: unknown[] };
    expect(body.ok).toBe(true);
    expect(body.files).toEqual([file]);
    expect(Array.isArray(body.findings)).toBe(true);
  });

  it("undo/redo cover prototype files: undo the edit, undo the create, redo both", async () => {
    await post("/api/prototypes", { prompt: "Settings", name: "Settings" });
    const file = "inspa/drafts/settings/A.tsx";
    const created = read(file);
    await post("/api/edit", { selection: { src: `${file}:7:7` }, prompt: "make the title blue" });
    const edited = read(file);
    expect(edited).not.toBe(created);

    let res = await post("/api/undo");
    let body = (await res.json()) as { ok: boolean; files: string[]; restored: string[]; removed: string[] };
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.restored).toEqual([file]);
    expect(read(file)).toBe(created);

    res = await post("/api/undo");
    body = (await res.json()) as typeof body;
    // The create's step holds the whole draft: its take, its intent record (#564, #361) and the workspace README.
    expect(body.removed).toEqual(["inspa/README.md", file, "inspa/drafts/settings/intent.md", "inspa/drafts/settings/prototype.json"]);
    expect(existsSync(join(dir, file))).toBe(false);
    expect(await (await get("/api/prototypes")).json()).toEqual({ prototypes: [] });

    expect((await post("/api/session/redo")).status).toBe(200);
    expect(read(file)).toBe(created);
    expect(read("inspa/drafts/settings/intent.md")).toContain("Settings");
    expect((await post("/api/session/redo")).status).toBe(200);
    expect(read(file)).toBe(edited);
    // The app's own git status shows only the draft (#28), never a change to the app's source.
    expect(git("status", "--porcelain")).toBe("?? inspa/\n");
  });

  it("picks a free slug for a second screen with the same name, and refuses an empty prompt", async () => {
    await post("/api/prototypes", { prompt: "x", name: "Settings" });
    const res = await post("/api/prototypes", { prompt: "y", name: "Settings" });
    expect(((await res.json()) as { prototype: { slug: string } }).prototype.slug).toBe("settings-2");
    expect(existsSync(join(dir, "inspa/drafts/settings-2/A.tsx"))).toBe(true);
    expect((await post("/api/prototypes", { prompt: "  " })).status).toBe(400);
  });

  it("skips a slug whose draft folder a component proposal has (#28)", async () => {
    // The proposal `InvoiceList` gets the draft folder `invoice-list`, so the screen takes `invoice-list-2`.
    mkdirSync(join(dir, "inspa/drafts/invoice-list"), { recursive: true });
    writeFileSync(join(dir, "inspa/drafts/invoice-list/InvoiceList.json"), "{}\n");
    expect(freePrototypeSlug(dir, "Invoice list")).toBe("invoice-list-2");
    const res = await post("/api/prototypes", { prompt: "x", name: "Invoice list" });
    expect(((await res.json()) as { prototype: { slug: string } }).prototype.slug).toBe("invoice-list-2");
    expect(existsSync(join(dir, "inspa/drafts/invoice-list/A.tsx"))).toBe(false);
    // Nor is a proposal's folder listed as a screen.
    expect(((await (await get("/api/prototypes")).json()) as { prototypes: Array<{ slug: string }> }).prototypes.map((p) => p.slug)).toEqual([
      "invoice-list-2",
    ]);
  });
});

describe("more takes (#138)", () => {
  it("one ask writes only A.tsx; x3 (two more-takes runs) writes B.tsx and C.tsx in the same folder from the same ask", async () => {
    const res = await post("/api/prototypes", { prompt: "Welcome screen for new users", name: "Welcome" });
    expect(res.status).toBe(200);
    const folder = () =>
      readdirSync(join(dir, "inspa/drafts/welcome"))
        .filter((f) => f.endsWith(".tsx"))
        .sort();
    expect(folder()).toEqual(["A.tsx"]);
    for (const letter of ["B", "C"]) {
      const r = await post("/api/prototypes", { prompt: "Welcome screen for new users", name: "Welcome", slug: "welcome" });
      const body = (await r.json()) as Record<string, unknown>;
      expect(r.status, JSON.stringify(body)).toBe(200);
      expect(body.prototype).toEqual({ slug: "welcome", file: `inspa/drafts/welcome/${letter}.tsx`, route: `/__inspa/proto/welcome?take=${letter}` });
      expect(body.files).toEqual([`inspa/drafts/welcome/${letter}.tsx`]);
      expect(read(`inspa/drafts/welcome/${letter}.tsx`)).toContain('data-inspa-edit="a"'); // the fake agent built it
    }
    expect(folder()).toEqual(["A.tsx", "B.tsx", "C.tsx"]);
    expect(tasks).toHaveLength(3);
    expect(tasks[1]!.prompt).toContain("Welcome screen for new users");
    expect(tasks[1]!.prompt).toContain("inspa/drafts/welcome/B.tsx");
    expect(tasks[1]!.prompt).toContain("This is take B of this screen");
    expect(tasks[2]!.prompt).toContain("beside takes A, B in the same folder");
    // Still one screen on the canvas list: the takes are one draft, not three screens.
    expect(((await (await get("/api/prototypes")).json()) as { prototypes: Array<{ slug: string }> }).prototypes.map((p) => p.slug)).toEqual(["welcome"]);
  });

  it("refuses more takes of a screen that isn't there, and past Z, before any run", async () => {
    const missing = await post("/api/prototypes", { prompt: "x", slug: "nope" });
    expect(missing.status).toBe(422);
    expect(await missing.json()).toMatchObject({ ok: false, reason: "not-found" });
    mkdirSync(join(dir, "inspa/drafts/full"), { recursive: true });
    for (const l of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") writeFileSync(join(dir, `inspa/drafts/full/${l}.tsx`), "export default () => null;\n");
    const full = await post("/api/prototypes", { prompt: "x", slug: "full" });
    expect(full.status).toBe(422);
    expect(await full.json()).toMatchObject({ ok: false, reason: "full", error: expect.stringMatching(/A to Z/) });
    expect((await post("/api/prototypes", { prompt: "x", slug: 3 })).status).toBe(400);
    expect(tasks).toHaveLength(0);
  });
});

describe("picking a take (#138)", () => {
  it("POST /api/prototypes/pick writes status: picked B as one step, keeps every take, and refuses a missing take", async () => {
    const res0 = await post("/api/prototypes", { prompt: "Welcome", name: "Welcome" });
    expect(res0.status).toBe(200);
    // Takes B and C beside A (what a x3 ask writes; the agent run for them is the engine's POST).
    for (const l of ["B", "C"]) writeFileSync(join(dir, `inspa/drafts/welcome/${l}.tsx`), `export default function Take${l}() { return <main>${l}</main>; }\n`);
    const res = await post("/api/prototypes/pick", { slug: "welcome", take: "B", rejected: { C: "weak on phone" } });
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ ok: true, slug: "welcome", take: "B", takes: ["A", "B", "C"], files: ["inspa/drafts/welcome/intent.md"] });
    expect(typeof body.step).toBe("number");
    const text = read("inspa/drafts/welcome/intent.md");
    expect(text).toMatch(/status: picked B/);
    expect(text).toMatch(/^A\b.*# rejected$/m);
    expect(text).toMatch(/^C\b.*# rejected: "?weak on phone"?$/m);
    for (const l of ["A", "B", "C"]) expect(existsSync(join(dir, `inspa/drafts/welcome/${l}.tsx`))).toBe(true);

    const missing = await post("/api/prototypes/pick", { slug: "welcome", take: "D" });
    expect(missing.status).toBe(422);
    expect(await missing.json()).toMatchObject({ ok: false, reason: "no-take" });
    expect((await post("/api/prototypes/pick", { slug: "welcome", take: "b" })).status).toBe(400);
    expect((await post("/api/prototypes/pick", { slug: "nope", take: "A" })).status).toBe(422);
    expect((await get("/api/prototypes/pick")).status).toBe(405);
    expect(read("inspa/drafts/welcome/intent.md")).toBe(text);
  });
});

describe("Build from a sketch (change list H3)", () => {
  /** A 1 × 1 PNG. */
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const blocks = [
    { n: 1, label: "header", x: 3, y: 5, w: 92, h: 13 },
    { n: 2, label: "table of invoices", x: 33, y: 39, w: 50, h: 39 },
  ];

  it("keeps the sketch with the job, gives it to the agent as an image with layout instructions, and shows it on the thread", async () => {
    const res = await post("/api/prototypes", {
      prompt: "Invoices: a new screen",
      name: "Invoices",
      sketch: { mediaType: "image/png", data: PNG, name: "invoices.png", blocks },
    });
    const body = (await res.json()) as { ok: boolean; files: string[]; thread: string };
    expect(res.status, JSON.stringify(body)).toBe(200);
    // Kept, git-ignored, beside the job; not a changed file of the edit.
    expect(readFileSync(join(dir, ".inspa/sketches/invoices.png")).equals(Buffer.from(PNG, "base64"))).toBe(true);
    expect(body.files).toEqual(["inspa/drafts/invoices/A.tsx"]);
    expect(git("status", "--porcelain")).toBe("?? inspa/\n");
    // The agent got the picture as an image input, and was told to follow it.
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.images).toEqual([{ mediaType: "image/png", data: PNG, name: "invoices.png" }]);
    const prompt = tasks[0]!.prompt;
    expect(prompt).toContain("The sketch is attached as an image (it is also at .inspa/sketches/invoices.png");
    expect(prompt).toMatch(/Lay the page out following the sketch's structure/);
    expect(prompt).toMatch(/app's own components and tokens/);
    expect(prompt).toContain('1. "header": left 3%, top 5%, 92% wide, 13% tall');
    expect(prompt).toContain('2. "table of invoices": left 33%, top 39%, 50% wide, 39% tall');
    // The thread entry carries the image, served for the UI's thumbnail.
    const thread = (await (await get("/api/session/thread")).json()) as {
      entries: Array<{ id: string; prompt: string; images?: Array<{ ref: string; url?: string }> }>;
    };
    const entry = thread.entries.find((e) => e.id === body.thread)!;
    expect(entry.prompt).toBe("New screen: Invoices: a new screen");
    expect(entry.images).toHaveLength(1);
    const img = await get(entry.images![0]!.url!);
    expect(img.status).toBe(200);
    expect(Buffer.from(await img.arrayBuffer()).equals(Buffer.from(PNG, "base64"))).toBe(true);
  });

  it("a draft with no repo linked is told to build from the wireframe kit; ledgerly's names its own components (#771)", async () => {
    // ledgerly has a component library: the repo's components, never the kit.
    await post("/api/prototypes", { prompt: "Welcome screen", name: "Welcome" });
    expect(tasks[0]!.prompt).toMatch(/app's own components/);
    expect(tasks[0]!.prompt).not.toContain(WIREFRAME_IMPORT);
    // A repo-less root (no components of its own): the same ask names the wireframe kit and its parts.
    await server?.close();
    server = undefined;
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    dir = mkdtempSync(join(tmpdir(), "inspa-proto-api-kit-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "computer-draft", private: true }));
    execFileSync("sh", ["-c", "mkdir -p .inspa && printf '*\\n' > .inspa/.gitignore"], { cwd: dir });
    git("init", "-q");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
    tasks = [];
    await start();
    const res = await post("/api/prototypes", { prompt: "Welcome screen", name: "Welcome" });
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    const prompt = tasks[0]!.prompt;
    expect(prompt).toContain(`from "${WIREFRAME_IMPORT}"`);
    expect(prompt).toContain("WFButton");
    expect(prompt).not.toMatch(/app's own components, layout/);
  });

  it("without a sketch the agent gets no image and no sketch instructions", async () => {
    await post("/api/prototypes", { prompt: "Settings", name: "Settings" });
    expect(tasks[0]!.images ?? []).toEqual([]);
    expect(tasks[0]!.prompt).not.toMatch(/sketch/i);
    expect(existsSync(join(dir, ".inspa/sketches"))).toBe(false);
  });

  it("refuses a sketch that isn't an image, isn't base64, or is a ref, before any job starts", async () => {
    for (const bad of [{ mediaType: "image/gif", data: PNG }, { mediaType: "image/png", data: "not base64!" }, { ref: "t1/0" }, "x"]) {
      const res = await post("/api/prototypes", { prompt: "x", sketch: bad });
      const body = (await res.json()) as { error: string; reason: string };
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(body.reason).toBe("invalid-request");
      expect(body.error).toMatch(/sketch/);
    }
    expect(tasks).toHaveLength(0);
    expect(existsSync(join(dir, "inspa/drafts"))).toBe(false);
  });
});

describe("after a new screen's run (#361: #305 shot, #564 intent, #392 import check)", () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const APP = "http://localhost:5999";
  /** A fake screenshot browser: writes a PNG for each page and records the URLs it was asked for. */
  const shooter = () => {
    const urls: string[] = [];
    const screenshot: Screenshotter = async (requests) => {
      for (const r of requests) {
        if (r.pageFile.replace(/\\/g, "/").endsWith("/shots/A.png")) urls.push(r.url); // the take's shot, not a session step's
        writeFileSync(r.pageFile, PNG);
      }
      return requests.map((r) => r.pageFile);
    };
    return { urls, screenshot };
  };
  /** The take's shot is taken in the background after the reply: wait for it. */
  const waitFor = async (file: string) => {
    for (let i = 0; i < 100 && !existsSync(join(dir, file)); i++) await new Promise((r) => setTimeout(r, 50));
    return existsSync(join(dir, file));
  };
  const lastStep = async () =>
    ((await (await get("/api/session")).json()) as { session: { steps: Array<{ prompt?: string; summary?: string }> } }).session.steps.at(-1)!;
  const takeShots = (urls: string[], slug: string) => urls.filter((u) => u === `${APP}/__inspa/proto/${slug}`).length;

  it("shoots the take into inspa/drafts/<slug>/shots/A.png from its hidden route, and writes intent.md", async () => {
    const { urls, screenshot } = shooter();
    await start({ url: APP, screenshot });
    const res = await post("/api/prototypes", { prompt: "Pricing page with three plans", name: "Pricing" });
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(await waitFor("inspa/drafts/pricing/shots/A.png")).toBe(true);
    expect(readFileSync(join(dir, "inspa/drafts/pricing/shots/A.png"))).toEqual(PNG);
    expect(takeShots(urls, "pricing")).toBe(1);
    // #564: the ask is recorded beside the take.
    expect(read("inspa/drafts/pricing/intent.md")).toContain("Pricing page with three plans");
    // A clean take: no import warning, and the step's summary is the agent's own.
    expect(body.draftImports).toBeUndefined();
    expect((await lastStep()).summary ?? "").not.toMatch(/doesn't have/);
  });

  it("a server that takes no screenshots still writes intent.md, and no shot", async () => {
    const res = await post("/api/prototypes", { prompt: "Settings", name: "Settings" });
    expect(res.status).toBe(200);
    expect(read("inspa/drafts/settings/intent.md")).toContain("Settings");
    await new Promise((r) => setTimeout(r, 200));
    expect(existsSync(join(dir, "inspa/drafts/settings/shots"))).toBe(false);
  });

  it("an edit to the take refreshes its shot", async () => {
    const { urls, screenshot } = shooter();
    await start({ url: APP, screenshot });
    await post("/api/prototypes", { prompt: "Settings", name: "Settings" });
    const shot = "inspa/drafts/settings/shots/A.png";
    expect(await waitFor(shot)).toBe(true);
    rmSync(join(dir, shot));
    const res = await post("/api/edit", { selection: { src: "inspa/drafts/settings/A.tsx:7:7" }, prompt: "make the title blue" });
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(await waitFor(shot)).toBe(true);
    expect(takeShots(urls, "settings")).toBe(2);
    expect(body.draftImports).toBeUndefined();
  });

  it("a more-takes run (#138) shoots its own take into shots/B.png from ?take=B and records take B in intent.md; an edit to B re-shoots B", async () => {
    const { screenshot } = shooter();
    const pages: string[] = [];
    await start({
      url: APP,
      screenshot: async (requests) => {
        for (const r of requests) if (/[\\/]shots[\\/]B\.png$/.test(r.pageFile)) pages.push(r.url);
        return screenshot(requests);
      },
    });
    await post("/api/prototypes", { prompt: "Welcome", name: "Welcome" });
    expect(await waitFor("inspa/drafts/welcome/shots/A.png")).toBe(true);
    const res = await post("/api/prototypes", { prompt: "Welcome", name: "Welcome", slug: "welcome" });
    expect(res.status).toBe(200);
    expect(await waitFor("inspa/drafts/welcome/shots/B.png")).toBe(true);
    expect(pages).toEqual([`${APP}/__inspa/proto/welcome?take=B`]);
    expect(read("inspa/drafts/welcome/intent.md")).toMatch(/^B\b/m);
    rmSync(join(dir, "inspa/drafts/welcome/shots/B.png"));
    const edit = await post("/api/edit", { selection: { src: "inspa/drafts/welcome/B.tsx:7:7" }, prompt: "make the title blue" });
    expect(edit.status).toBe(200);
    expect(await waitFor("inspa/drafts/welcome/shots/B.png")).toBe(true);
    expect(pages).toHaveLength(2);
  });

  it("a take that imports a package the app doesn't have answers draftImports and says so on its step", async () => {
    addImport = 'import pad from "left-pad";';
    const res = await post("/api/prototypes", { prompt: "Pricing", name: "Pricing" });
    const body = (await res.json()) as { draftImports?: { findings: Array<{ specifier: string; rule: string }>; lines: string[]; sentence: string } };
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.draftImports?.findings[0]?.specifier).toBe("left-pad");
    expect(body.draftImports?.findings[0]?.rule).toBe("draft-imports-outside");
    expect(body.draftImports?.lines[0]).toContain("inspa/drafts/pricing/A.tsx:1 left-pad");
    expect((await lastStep()).summary).toContain(body.draftImports!.sentence);
  });

  it("the streamed (NDJSON) reply carries draftImports on done", async () => {
    addImport = 'import pad from "left-pad";';
    const res = await fetch(new URL("/api/prototypes", server!.url), {
      method: "POST",
      headers: { ...headers(), accept: "application/x-ndjson" },
      body: JSON.stringify({ prompt: "Pricing", name: "Pricing" }),
    });
    const events = (await res.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { type: string; draftImports?: { findings: Array<{ specifier: string }> } });
    expect(events.find((e) => e.type === "done")?.draftImports?.findings[0]?.specifier).toBe("left-pad");
  });

  it("an edit in a draft folder that adds an outside import answers draftImports", async () => {
    await post("/api/prototypes", { prompt: "Settings", name: "Settings" });
    addImport = 'import pad from "left-pad";';
    const res = await post("/api/edit", { selection: { src: "inspa/drafts/settings/A.tsx:7:7" }, prompt: "make the title blue" });
    const body = (await res.json()) as { ok: boolean; draftImports?: { findings: Array<{ specifier: string }> } };
    expect(body.ok, JSON.stringify(body)).toBe(true);
    expect(body.draftImports?.findings[0]?.specifier).toBe("left-pad");
  });
});
