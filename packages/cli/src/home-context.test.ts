import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addContext,
  addDraftContext,
  CONTEXT_EXCERPT_BYTES,
  MAX_HOME_CONTEXT,
  contextCount,
  contextForRun,
  draftContextDir,
  listContextForHome,
  listContext,
  listDraftContext,
  moveDraftContextToProject,
  projectContextDir,
  removeContext,
} from "./context-store.js";
import { handleHomeApi } from "./home-api.js";
import { attachContextToFolder, createFolder, deleteFolder, fileItem, listFolders, readHomeFolders, renameFolder, type HomeItem } from "./home-folders.js";

/** A credential-shaped string built at run time (never a literal). */
const fakeKey = () => ["sk", "live", "Ab3".repeat(4) + "Zq9".repeat(4) + "x7Y".repeat(4)].join("_");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "inspa-home-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const design: HomeItem = { kind: "design", project: "/work/ledgerly", design: "invoices-polish" };
const draft: HomeItem = { kind: "draft", project: "/work/ledgerly", draft: "welcome" };

describe("Home folders", () => {
  it("creates, renames and deletes a folder, files items, and survives a fresh read", () => {
    const file = path.join(dir, "cfg", "home-folders.json");
    const a = createFolder(file, "  Q4   launch ");
    expect(a.name).toBe("Q4 launch");
    const b = createFolder(file, "Ideas");
    fileItem(file, design, a.id);
    fileItem(file, draft, a.id);
    fileItem(file, draft, b.id); // moving: one folder per item
    expect(renameFolder(file, a.id, "Launch").name).toBe("Launch");

    // A fresh read of the file (what a reload of Home does).
    const fresh = listFolders(file, [design, draft, { kind: "draft", project: "/work/ledgerly", draft: "loose" }]);
    expect(fresh.folders.map((f) => [f.name, f.count])).toEqual([
      ["Launch", 1],
      ["Ideas", 1],
    ]);
    expect(fresh.items[a.id]).toEqual([design]);
    expect(fresh.unfiled).toEqual([{ kind: "draft", project: "/work/ledgerly", draft: "loose" }]);
    if (process.platform !== "win32") expect((statSync(file).mode & 0o777).toString(8)).toBe("600");

    deleteFolder(file, a.id);
    const after = listFolders(file, [design, draft]);
    expect(after.folders.map((f) => f.name)).toEqual(["Ideas"]);
    expect(after.unfiled).toEqual([design]); // back to Unfiled
    fileItem(file, draft, null);
    expect(listFolders(file, [design, draft]).unfiled).toEqual([design, draft]);
  });

  it("moves a corrupt folders file aside and starts empty", () => {
    const file = path.join(dir, "home-folders.json");
    writeFileSync(file, "{not json");
    expect(readHomeFolders(file)).toEqual({ folders: [], filed: [] });
    expect(readdirSync(dir).some((n) => n.startsWith("home-folders.json.corrupt-"))).toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  it("refuses context on a folder; the record has no context field", () => {
    const file = path.join(dir, "home-folders.json");
    const f = createFolder(file, "Research");
    expect(Object.keys(f).sort()).toEqual(["createdAt", "id", "name"]);
    expect(() => attachContextToFolder()).toThrow(/never to a folder/);
  });

  it("keeps two projects' same-named drafts apart", () => {
    const file = path.join(dir, "home-folders.json");
    const f = createFolder(file, "Sketches");
    const a: HomeItem = { kind: "draft", project: "/work/a", draft: "sketch" };
    const b: HomeItem = { kind: "draft", project: "/work/b", draft: "sketch" };
    fileItem(file, a, f.id);
    const l = listFolders(file, [a, b]);
    expect(l.folders[0]!.count).toBe(1);
    expect(l.unfiled).toEqual([b]);
  });

  it("refuses an empty name and an unknown folder", () => {
    const file = path.join(dir, "home-folders.json");
    expect(() => createFolder(file, "   ")).toThrow(/needs a name/);
    expect(() => fileItem(file, draft, "nope")).toThrow(/isn't there/);
  });
});

describe("Project context", () => {
  it("stores a link, a transcript and a file under inspa/context/ with safe names", () => {
    const l = addContext(dir, { kind: "link", name: "Brief: Q4 (Notion)", url: "https://example.test/brief" });
    const t = addContext(dir, { kind: "transcript", name: "Kick-off call 12 Nov", content: "Ana: we want calmer invoices.\nBo: agreed." });
    const f = addContext(dir, { kind: "file", name: "../../etc/Research Notes.PDF", content: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 1, 2]) });
    expect([l.name, t.name, f.name]).toEqual(["brief-q4-notion.link.md", "kick-off-call-12-nov.transcript.md", "research-notes.pdf"]);
    const ctx = projectContextDir(dir);
    expect(readdirSync(ctx).sort()).toEqual(["brief-q4-notion.link.md", "kick-off-call-12-nov.transcript.md", "research-notes.pdf"]);
    expect(readFileSync(path.join(ctx, l.name), "utf8")).toBe("# Brief: Q4 (Notion)\n\n<https://example.test/brief>\n");
    expect(existsSync(path.join(dir, "..", "etc"))).toBe(false);

    const list = listContext(dir);
    expect(list.map((e) => [e.kind, e.title])).toEqual([
      ["link", "Brief: Q4 (Notion)"],
      ["transcript", "kick-off-call-12-nov"],
      ["file", "research-notes"],
    ]);
    expect(contextCount(dir)).toBe(3);
    removeContext(dir, f.name);
    expect(contextCount(dir)).toBe(2);
    expect(() => removeContext(dir, "../outside")).toThrow(/isn't there/);
  });

  it("keeps ../ names inside inspa/context/ and numbers a taken name", () => {
    const a = addContext(dir, { kind: "doc", name: "../../../escape", content: "x" });
    const b = addContext(dir, { kind: "doc", name: "..\\..\\escape", content: "y" });
    expect(a.name).toBe("escape.md");
    expect(b.name).toBe("escape-2.md");
    expect(readdirSync(dir)).toEqual(["inspa"]);
  });

  it("refuses text with a credential-shaped string, and writes nothing", () => {
    expect(() => addContext(dir, { kind: "doc", name: "Setup", content: `use key ${fakeKey()} for staging` })).toThrow(/password, key or token/);
    expect(() => addContext(dir, { kind: "file", name: "env.txt", content: new TextEncoder().encode(`KEY=${fakeKey()}\n`) })).toThrow(/password, key or token/);
    const withLogin = new URL("https://example.test/");
    withLogin.username = "u";
    withLogin.password = "p".repeat(3);
    expect(() => addContext(dir, { kind: "link", name: "x", url: withLogin.toString() })).toThrow(/password, key or token/);
    expect(() => addContext(dir, { kind: "link", name: "x", url: `https://example.test/a?access_token=${fakeKey()}` })).toThrow(/password, key or token/);
    expect(listContext(dir)).toEqual([]);
  });

  it("accepts a Google Docs-shaped link whose id is long and mixed-case", () => {
    const id = ["1Bx", "Ab3".repeat(6), "Zq9".repeat(6), "x7Y".repeat(2)].join("");
    const e = addContext(dir, { kind: "link", name: "Research doc", url: `https://docs.google.com/document/d/${id}/edit` });
    expect(e).toMatchObject({ kind: "link", name: "research-doc.link.md" });
  });

  it("refuses an upload over the size cap with a plain sentence", () => {
    expect(() => addContext(dir, { kind: "file", name: "big.bin", content: new Uint8Array(10 * 1024 * 1024 + 1) })).toThrow(/too big/);
  });
});

describe("Draft context", () => {
  it("stays with a repo-less draft, then moves into the project's inspa/context/ on Make it real", () => {
    const home = path.join(dir, "computer"); // the projects folder that holds the draft (~/Inspa)
    const project = path.join(dir, "ledgerly");
    mkdirSync(project);
    addContext(project, { kind: "doc", name: "brief", content: "project brief" });
    addDraftContext(home, "welcome", { kind: "link", name: "Moodboard", url: "https://example.test/mood" });
    addDraftContext(home, "welcome", { kind: "doc", name: "brief", content: "draft brief" });
    expect(listDraftContext(home, "welcome").map((e) => e.name)).toEqual(["brief.md", "moodboard.link.md"]);
    expect(existsSync(path.join(home, "welcome", "inspa", "context", "brief.md"))).toBe(true);
    expect(listContext(project).map((e) => e.name)).toEqual(["brief.md"]);

    expect(contextForRun(home, "welcome").map((e) => [e.path, e.from])).toEqual([
      ["welcome/inspa/context/brief.md", "draft"],
      ["welcome/inspa/context/moodboard.link.md", "draft"],
    ]);

    const moved = moveDraftContextToProject(home, "welcome", project);
    expect(moved.map((e) => e.name)).toEqual(["brief-2.md", "moodboard.link.md"]);
    expect(listContext(project).map((e) => e.name)).toEqual(["brief-2.md", "brief.md", "moodboard.link.md"]);
    expect(readFileSync(path.join(projectContextDir(project), "brief-2.md"), "utf8")).toBe("draft brief");
    expect(listDraftContext(home, "welcome")).toEqual([]);
    expect(existsSync(path.join(home, "welcome", "inspa", "context"))).toBe(false);

    const run = contextForRun(project);
    expect(run.map((e) => e.path)).toEqual(["inspa/context/brief-2.md", "inspa/context/brief.md", "inspa/context/moodboard.link.md"]);
    expect(run[2]).toMatchObject({ kind: "link", title: "Moodboard", from: "project" });
    expect(run.every((e) => e.size > 0)).toBe(true);
  });
});

describe("Context in Home's listing (#1242)", () => {
  it("gives a transcript or doc a bounded plain-text excerpt; a file or link only its name", () => {
    const root = path.join(dir, "ledgerly");
    addContext(root, { kind: "transcript", name: "Kickoff call", content: "We need   overdue\nreminders " + "x".repeat(5000) });
    addContext(root, { kind: "link", name: "Spec", url: "https://example.test/spec" });
    addContext(root, { kind: "file", name: "notes.txt", content: new TextEncoder().encode("a text upload body") });
    addContext(root, { kind: "file", name: "shot.png", content: new Uint8Array([137, 80, 78, 71, 0, 1, 2]) });
    const byName = Object.fromEntries(listContextForHome(projectContextDir(root)).map((e) => [e.name, e]));
    const call = byName["kickoff-call.transcript.md"];
    expect(call?.excerpt?.startsWith("We need overdue reminders x")).toBe(true);
    expect(call?.excerpt?.length).toBeLessThanOrEqual(CONTEXT_EXCERPT_BYTES);
    expect(byName["spec.link.md"]).not.toHaveProperty("excerpt");
    expect(byName["notes.txt"]).not.toHaveProperty("excerpt");
    expect(byName["shot.png"]).toEqual({ name: "shot.png", kind: "file", title: "shot", size: 7 });
  });

  it("drops a character cut by the bound and caps how many entries carry an excerpt", () => {
    const root = path.join(dir, "p");
    addContext(root, { kind: "doc", name: "accents", content: "a" + "é".repeat(CONTEXT_EXCERPT_BYTES) });
    const [one] = listContextForHome(projectContextDir(root));
    expect(one?.excerpt).not.toMatch(/\uFFFD/);
    expect(Buffer.byteLength(one?.excerpt ?? "")).toBeLessThanOrEqual(CONTEXT_EXCERPT_BYTES);
    for (let i = 0; i < MAX_HOME_CONTEXT + 2; i++) addContext(root, { kind: "doc", name: `d${String(i).padStart(3, "0")}`, content: "text" });
    const all = listContextForHome(projectContextDir(root));
    expect(all).toHaveLength(MAX_HOME_CONTEXT + 3);
    expect(all.filter((e) => e.excerpt !== undefined)).toHaveLength(MAX_HOME_CONTEXT);
  });

  it("a draft's context comes from its own folder", () => {
    const drafts = path.join(dir, "Inspa");
    addDraftContext(drafts, "payment-email", { kind: "doc", name: "Brief", content: "Friendly tone for late payers" });
    addContext(path.join(dir, "other"), { kind: "doc", name: "Other", content: "nothing to do with it" });
    expect(listContextForHome(draftContextDir(drafts, "payment-email"))).toMatchObject([{ name: "brief.md", excerpt: "Friendly tone for late payers" }]);
  });
});

describe("Home folder and context routes (handlers on a real server, free port)", () => {
  let server: Server;
  let base: string;
  let root: string;
  let foldersFile: string;
  let draftsRoot: string;
  beforeEach(async () => {
    root = path.join(dir, "project");
    mkdirSync(root);
    draftsRoot = path.join(dir, "Inspa");
    mkdirSync(path.join(draftsRoot, "welcome"), { recursive: true });
    foldersFile = path.join(dir, "cfg", "home-folders.json");
    server = createServer((req, res) => {
      handleHomeApi(req, res, { root, foldersFile, draftsRoot })
        .then((handled) => {
          if (!handled) res.writeHead(404).end();
        })
        .catch(() => res.writeHead(500).end());
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((ok) => server.close(() => ok())));

  const call = async (method: string, p: string, body?: unknown) => {
    const r = await fetch(base + p, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  };

  it("folders: create, rename, file, list, delete", async () => {
    const made = await call("POST", "/api/home/folders", { name: "Launch" });
    expect(made.status).toBe(200);
    const id = (made.json.folder as { id: string }).id;
    expect((await call("PATCH", "/api/home/folders", { id, name: "Q4 launch" })).status).toBe(200);
    const filed = await call("PATCH", "/api/home/folders", { item: { kind: "draft", project: root, draft: "welcome" }, folder: id });
    expect(filed.json.folders).toMatchObject([{ id, name: "Q4 launch", count: 1 }]);
    const listed = await call("GET", "/api/home/folders");
    expect(listed.json.items).toEqual({ [id]: [{ kind: "draft", project: root, draft: "welcome" }] });
    expect((await call("POST", "/api/home/folders", { name: "x", context: [] })).json).toMatchObject({ error: "context-on-folder" });
    expect((await call("POST", "/api/home/folders", {})).status).toBe(400);
    expect((await call("DELETE", `/api/home/folders?id=${id}`)).json).toMatchObject({ ok: true, folders: [] });
    expect((await call("DELETE", "/api/home/folders?id=gone")).status).toBe(404);
  });

  it("context: add a link, transcript and file; refuse a secret, a folder and a bad draft; list and remove", async () => {
    expect((await call("POST", "/api/context", { kind: "link", name: "Brief", url: "https://example.test/b" })).json).toMatchObject({ ok: true, count: 1 });
    expect((await call("POST", "/api/context", { kind: "transcript", name: "Call", content: "hello" })).json).toMatchObject({ count: 2 });
    const up = await call("POST", "/api/context", { kind: "file", name: "shot.png", contentBase64: Buffer.from([137, 80, 78, 71, 0]).toString("base64") });
    expect(up.json).toMatchObject({ ok: true, entry: { name: "shot.png", kind: "file", size: 5 }, count: 3 });
    const secret = await call("POST", "/api/context", { kind: "doc", name: "env", content: fakeKey() });
    expect(secret).toMatchObject({ status: 422, json: { ok: false, error: "secret" } });
    expect((await call("POST", "/api/context", { kind: "doc", name: "x", content: "y", folder: "f" })).json).toMatchObject({ error: "context-on-folder" });
    const escape = await call("POST", "/api/context", { kind: "doc", name: "x", content: "y", draft: "../up" });
    expect(escape).toMatchObject({ status: 404, json: { ok: false, reason: "There is no draft with that name on this computer." } });
    expect((await call("GET", "/api/context?draft=..%2Fx")).status).toBe(404);
    expect((await call("GET", "/api/context?draft=project")).status).toBe(404); // a sibling that isn't in the drafts folder
    const listed = await call("GET", "/api/context");
    expect(listed.json.count).toBe(3);
    expect((await call("DELETE", "/api/context?name=shot.png")).json).toEqual({ ok: true, count: 2 });
    expect((await call("DELETE", "/api/context?name=..%2Fetc")).status).toBe(404);

    expect((await call("POST", "/api/context", { kind: "doc", name: "notes", content: "draft notes", draft: "welcome" })).json).toMatchObject({ count: 1 });
    expect((await call("GET", "/api/context?draft=welcome")).json).toMatchObject({ count: 1, entries: [{ name: "notes.md", kind: "doc" }] });
    expect(readdirSync(path.join(root, "inspa", "context")).sort()).toEqual(["brief.link.md", "call.transcript.md"]);
    expect(readdirSync(path.join(draftsRoot, "welcome", "inspa", "context"))).toEqual(["notes.md"]);
    expect((await call("GET", "/api/home/drafts")).json).toMatchObject({ drafts: [{ id: "welcome", name: "welcome", frames: 0, context: 1 }] });
    expect((await call("POST", "/api/home/drafts", {})).status).toBe(400);
    expect((await call("PUT", "/api/home/drafts", {})).status).toBe(405);
  });

  it("drafts and context listings carry each entry's excerpt for Home's search (#1242)", async () => {
    await call("POST", "/api/context", { kind: "transcript", name: "Kickoff call", content: "overdue reminders" });
    await call("POST", "/api/context", { kind: "doc", name: "Brief", content: "late payers", draft: "welcome" });
    expect((await call("GET", "/api/context")).json).toMatchObject({
      count: 1,
      entries: [{ name: "kickoff-call.transcript.md", excerpt: "overdue reminders" }],
    });
    const drafts = (await call("GET", "/api/home/drafts")).json.drafts as Array<Record<string, unknown>>;
    expect(drafts).toMatchObject([{ id: "welcome", context: 1, contextEntries: [{ name: "brief.md", kind: "doc", excerpt: "late payers" }] }]);
  });
});
