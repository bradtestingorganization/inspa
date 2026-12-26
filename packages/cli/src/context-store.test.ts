/**
 * #1216 (DX-5): a pasted link becomes context the agent can read. Every fetch goes to a local fixture server on a free
 * port; credential-shaped strings are built at run time.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { contextForRun, describeContextFiles } from "@inspa/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AUDIO_UNHEARD, createContextStore, LINK_UNREAD, looksSpoken, MAX_CONTEXT_FILE_BYTES, VIDEO_UNSEEN } from "./context-store.js";
import { docxText } from "./docx.js";
import { capExcerpt, extractReadable, fetchLinkPage, isPrivateAddress } from "./link-fetch.js";

const fakeKey = () => ["sk", "live", "Ab3".repeat(4) + "Zq9".repeat(4) + "x7Y".repeat(4)].join("_");

/** A zip that holds one compressed file, with the fields a reader needs. */
function zipOf(name: string, text: string): Buffer {
  const data = deflateRawSync(text);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(name.length, 26);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(8, 10);
  entry.writeUInt32LE(data.length, 20);
  entry.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  return Buffer.concat([local, Buffer.from(name), data, entry, Buffer.from(name), end]);
}

const ARTICLE = `<!doctype html><html><head><title>Q4 brief &amp; goals</title><style>.x{color:red}</style>
<script>window.secret = "nope";</script></head><body><nav><a href="/">Home</a> <a href="/about">About</a></nav>
<main><h1>Q4 brief</h1><p>Invoices should feel calm.</p><p>Overdue gets one quiet colour.</p></main>
<footer>Copyright footer</footer></body></html>`;

let server: Server;
let host: string;
let base: string;
let key: string;
/** Whether /later answers. */
let ready = false;
beforeAll(async () => {
  key = fakeKey();
  server = createServer((req, res) => {
    const u = req.url ?? "/";
    if (u === "/later" && !ready) return void res.writeHead(503).end();
    if (u === "/brief" || u === "/later") return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(ARTICLE);
    if (u === "/secret") {
      return void res.writeHead(200, { "content-type": "text/html" }).end(`<title>Setup</title><p>Use ${key} for staging.</p>`);
    }
    if (u === "/plain") return void res.writeHead(200, { "content-type": "text/plain" }).end("line one\nline two");
    if (u === "/big") return void res.writeHead(200, { "content-type": "text/plain" }).end("word ".repeat(20_000));
    if (u === "/missing") return void res.writeHead(404, { "content-type": "text/html" }).end("<title>Not found</title>");
    if (u === "/image") return void res.writeHead(200, { "content-type": "image/png" }).end(Buffer.from([137, 80, 78, 71]));
    if (u === "/slow") return void setTimeout(() => res.writeHead(200, { "content-type": "text/html" }).end("<title>Late</title>"), 2000);
    if (u === "/hop") return void res.writeHead(302, { location: "/brief" }).end();
    if (u === "/loop") return void res.writeHead(302, { location: "/loop" }).end();
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  base = `http://${host}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "inspa-link-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const allow = () => ({ allowHosts: [host] });

describe("extractReadable", () => {
  it("keeps the title and main text, drops scripts, styles and navigation", () => {
    const { title, text } = extractReadable(ARTICLE);
    expect(title).toBe("Q4 brief & goals");
    expect(text).toBe("Q4 brief\nInvoices should feel calm.\nOverdue gets one quiet colour.");
    expect(text).not.toMatch(/secret|color:red|About|footer/);
  });

  it("caps an excerpt", () => {
    const long = "a line of words\n".repeat(5000);
    const capped = capExcerpt(long, 1000);
    expect(capped.length).toBeLessThanOrEqual(1002);
    expect(capped.endsWith("\n…")).toBe(true);
  });
});

describe("fetchLinkPage", () => {
  it("refuses private and loopback addresses unless the host is allowed", async () => {
    expect(await fetchLinkPage(`${base}/brief`)).toEqual({ ok: false, reason: "blocked" });
    expect(await fetchLinkPage("http://localhost:1/x")).toEqual({ ok: false, reason: "blocked" });
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.4", "172.20.0.1", "169.254.169.254", "::1", "fd00::1", "::ffff:127.0.0.1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress("93.184.216.34")).toBe(false);
    expect((await fetchLinkPage(`${base}/brief`, allow())).ok).toBe(true);
  });

  it("follows a redirect, but not too many", async () => {
    const hop = await fetchLinkPage(`${base}/hop`, allow());
    expect(hop).toMatchObject({ ok: true, title: "Q4 brief & goals" });
    expect(await fetchLinkPage(`${base}/loop`, allow())).toEqual({ ok: false, reason: "redirects" });
  });

  it("answers why a page couldn't be read: timeout, not found, not text, only http(s)", async () => {
    expect(await fetchLinkPage(`${base}/slow`, { ...allow(), timeoutMs: 200 })).toEqual({ ok: false, reason: "timeout" });
    expect(await fetchLinkPage(`${base}/missing`, allow())).toEqual({ ok: false, reason: "status" });
    expect(await fetchLinkPage(`${base}/image`, allow())).toEqual({ ok: false, reason: "not-text" });
    expect(await fetchLinkPage("file:///etc/passwd", allow())).toEqual({ ok: false, reason: "invalid" });
  });

  it("caps the body it reads and the excerpt it keeps", async () => {
    const page = await fetchLinkPage(`${base}/big`, { ...allow(), maxBytes: 1000 });
    expect(page.ok && page.text.length).toBe(999); // 1000 bytes read, trailing space trimmed
    const full = await fetchLinkPage(`${base}/big`, allow());
    expect(full.ok && full.text.length).toBeLessThanOrEqual(20_002);
  });
});

/** A project and a design of it, as designs.ts lays them out. */
function design(id = "s1") {
  const at = path.join(root, ".inspa/worktrees/designs/calmer");
  mkdirSync(path.join(at, ".inspa/sessions"), { recursive: true });
  writeFileSync(path.join(at, `.inspa/sessions/${id}.json`), "{}");
  return at;
}

const read = (at: string, file: string) => readFileSync(path.join(at, file), "utf8");

describe("a link", () => {
  it("keeps the address, the page's title and a readable excerpt", async () => {
    const e = await createContextStore(root).addLink("project", `${base}/brief`, allow());
    expect(e).toMatchObject({ name: "Q4 brief & goals.link.md", kind: "link", title: "Q4 brief & goals", in: "project", url: `${base}/brief` });
    expect(e.note).toBeUndefined();
    expect(read(root, `.inspa/context/${e.name}`)).toMatch(
      /^# Q4 brief & goals\n\n<http:\/\/127\.0\.0\.1:\d+\/brief>\n\nFetched \d{4}-[^\n]+\.\n\nQ4 brief\nInvoices should feel calm\.\nOverdue gets one quiet colour\.\n$/,
    );
  });

  it("says when its page can't be read, and reads it again when it is added again", async () => {
    const store = createContextStore(root);
    const e = await store.addLink("project", `${base}/later`, allow());
    expect(e.note).toBe(LINK_UNREAD);
    ready = true;
    await store.addLink("project", `${base}/later`, allow());
    expect((await store.list()).entries).toEqual([expect.objectContaining({ title: "Q4 brief & goals" })]);
  });

  it("takes a credential out of the page, and refuses one in the address before fetching", async () => {
    const store = createContextStore(root);
    const e = await store.addLink("project", `${base}/secret`, allow());
    expect(read(root, `.inspa/context/${e.name}`)).toMatch(/Use .*REDACTED.* for staging\./i);
    await expect(store.addLink("project", `${base}/brief?access_token=${key}`, allow())).rejects.toThrow(/password, key or token/);
    await expect(store.addLink("project", "file:///etc/passwd")).rejects.toThrow(/Only web addresses/);
  });
});

describe("text and files", () => {
  it("are kept under the name they came with, out of git, and never outside the folder", async () => {
    const store = createContextStore(root);
    const names = [];
    for (const [name, bytes] of [
      ["../../etc/Research Notes.PDF", Buffer.from([0x25, 0x50, 0, 1])],
      ["Ré­férence: page d'accueil.png", Buffer.from([137, 80, 0])],
      ["Weekly call.vtt", Buffer.from("WEBVTT\n\n00:01.000 --> 00:02.000\nHello")],
      ["con.txt", Buffer.from("notes")],
      ["con.txt", Buffer.from("more notes")],
    ] as const)
      names.push((await store.addFile("project", name, bytes)).name);
    expect(names).toEqual(["Research Notes.pdf", "Ré férence page d'accueil.png", "Weekly call.vtt", "con file.md", "con file 2.md"]);
    expect(readdirSync(root)).toEqual([".inspa"]);
    expect(read(root, ".inspa/.gitignore")).toContain("*");
    expect((await store.list()).entries.map((e) => e.kind).sort()).toEqual(["doc", "doc", "file", "picture", "transcript"]);
  });

  it("knows a call transcript from a brief", () => {
    expect(looksSpoken("Ana: we want calmer invoices.\nBo: agreed.\nAna: and one colour.")).toBe(true);
    expect(looksSpoken("[00:01:12] Hi\n[00:01:15] Hello\n[00:02:00] So")).toBe(true);
    expect(looksSpoken("Ana Diaz  0:03\nHi\nBo  0:07\nHello\nAna Diaz  0:12\nSo")).toBe(true);
    expect(looksSpoken("Audience: owners\nTone: calm\nGoal: get paid")).toBe(false);
  });

  it("names pasted text after its first line when it has no name", async () => {
    const store = createContextStore(root);
    expect((await store.addText("project", "", "Spring launch brief\nCalm.")).title).toBe("Spring launch brief");
    expect((await store.addText("project", " ", "Ana: a\nBo: b\nAna: c")).title).toBe("Call transcript");
  });

  it("saves a Word document as its text", async () => {
    const xml = "<w:document><w:p><w:r><w:t>Ana: calm &amp; clear</w:t></w:r></w:p><w:p><w:t>Bo: yes</w:t></w:p><w:p><w:t>Ana: good</w:t></w:p></w:document>";
    const e = await createContextStore(root).addFile("project", "Kickoff.docx", zipOf("word/document.xml", xml));
    expect(e).toMatchObject({ name: "Kickoff.transcript.md", kind: "transcript" });
    expect(read(root, `.inspa/context/${e.name}`)).toBe("Ana: calm & clear\nBo: yes\nAna: good");
    expect(docxText(Buffer.from("not a zip"))).toBeUndefined();
  });

  it("refuses a credential, an empty file and one that is too big, and writes nothing", async () => {
    const store = createContextStore(root);
    await expect(store.addText("project", "Setup", `use ${key}`)).rejects.toThrow(/password, key or token/);
    await expect(store.addFile("project", "env.json", Buffer.from(`{"k":"${key}"}`))).rejects.toThrow(/password, key or token/);
    await expect(store.addFile("project", "x.png", Buffer.alloc(0))).rejects.toThrow(/empty/);
    await expect(store.addFile("project", "x.bin", Buffer.alloc(MAX_CONTEXT_FILE_BYTES + 1))).rejects.toThrow(/too big/);
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("a note", () => {
  it("is changed in place, and keeps its kind when it is renamed", async () => {
    const store = createContextStore(root);
    await store.addText("project", "Kickoff", "Ana: a\nBo: b\nAna: c");
    const e = await store.addText("project", "Kickoff call", "Only what was agreed", "Kickoff.transcript.md");
    expect(e).toMatchObject({ name: "Kickoff call.transcript.md", kind: "transcript" });
    await store.addText("project", "", "Once more", e.name);
    expect((await store.list()).entries.map((x) => x.name)).toEqual([e.name]);
    expect(read(root, `.inspa/context/${e.name}`)).toBe("Once more");
    await expect(store.addText("project", "x", "y", "../../package.json")).rejects.toThrow(/isn't there/);
  });
});

describe("a video", () => {
  it("comes in parts, and what a run gets of it is its stills", async () => {
    const at = design();
    const store = createContextStore(at);
    const upload = await store.takePart(undefined, Buffer.from("first "));
    await store.takePart(upload, Buffer.from("second"));
    const e = await store.addFile("design", "Walk through.MP4", upload, Buffer.from("stills"));
    expect(e).toMatchObject({ name: "Walk through.mp4", kind: "video", size: 12 });
    expect(e.note).toBeUndefined();
    expect(readdirSync(path.join(root, ".inspa/uploads"))).toEqual([]);
    expect((await store.list()).entries).toHaveLength(1);
    expect(await contextForRun(at)).toEqual([{ path: ".inspa/context/this-design/Walk through.mp4.frames.jpg", kind: "video", title: "Walk through" }]);
    expect(readdirSync(path.join(at, ".inspa/context/this-design"))).toEqual(["Walk through.mp4.frames.jpg"]);

    // The stills go where it goes.
    await store.move("design", e.name, "project");
    expect((await contextForRun(at)).map((f) => f.path)).toEqual([".inspa/context/Walk through.mp4.frames.jpg"]);
    await store.remove("project", e.name);
    expect(readdirSync(path.join(root, ".inspa/context"))).toEqual([]);
    for (const bad of ["../../x", upload]) await expect(store.addFile("project", "a.mp4", bad)).rejects.toThrow(/didn't arrive whole/);
  });

  it("says when the agent can't see or hear it, and leaves it out of the run", async () => {
    const store = createContextStore(root);
    expect((await store.addFile("project", "a.webm", Buffer.from("v"))).note).toBe(VIDEO_UNSEEN);
    expect((await store.addFile("project", "b.m4a", Buffer.from("a"))).note).toBe(AUDIO_UNHEARD);
    expect(await contextForRun(root)).toEqual([]);
  });
});

describe("a project's and a design's", () => {
  it("a design has its own beside the project's, and a piece moves between them", async () => {
    await expect(createContextStore(root).addText("design", "a", "b")).rejects.toThrow(/Open a design first/);
    const at = design();
    const store = createContextStore(at);
    await store.addText("design", "Only here", "x");
    await store.addText("project", "Everywhere", "y");
    expect(readdirSync(path.join(root, ".inspa/sessions/s1/context"))).toEqual(["Only here.md"]);
    expect((await createContextStore(root).list()).entries.map((e) => e.title)).toEqual(["Everywhere"]);

    await store.addText("project", "Only here", "z");
    expect(await store.move("design", "Only here.md", "project")).toMatchObject({ name: "Only here 2.md", in: "project" });
    await store.remove("project", "Only here.md");
    expect((await store.list()).entries.map((e) => [e.title, e.in])).toEqual(
      expect.arrayContaining([
        ["Only here 2", "project"],
        ["Everywhere", "project"],
      ]),
    );
    for (const name of ["../../../package.json", "gone.md", ""]) await expect(store.remove("project", name)).rejects.toThrow(/isn't there/);
  });

  it("a run reads both in the folder it works in, and what was taken away is gone from there too", async () => {
    const at = design();
    const store = createContextStore(at);
    await store.addText("design", "Kickoff", "Ana: calm\nBo: ok\nAna: great");
    await store.addText("project", "Voice", "Short sentences.");
    mkdirSync(path.join(at, "inspa/context"), { recursive: true });
    writeFileSync(path.join(at, "inspa/context/team-brief.md"), "From the team");
    // An agent in the background works in a copy of the design.
    for (const run of [at, path.join(at, ".inspa/worktrees/lane-1")]) {
      const files = await contextForRun(run);
      expect(files.map((f) => f.path).slice(0, 2)).toEqual([".inspa/context/this-design/Kickoff.transcript.md", ".inspa/context/Voice.md"]);
      expect(read(run, files[0]!.path)).toContain("Bo: ok");
      expect(read(run, ".inspa/.gitignore")).toContain("*");
    }
    const prompt = describeContextFiles(await contextForRun(at)).join("\n");
    expect(prompt).toContain('- .inspa/context/this-design/Kickoff.transcript.md: a call transcript, "Kickoff". It begins: "Ana: calm Bo: ok Ana: great"');
    expect(prompt).toContain("- inspa/context/team-brief.md");

    await store.remove("design", "Kickoff.transcript.md");
    expect((await contextForRun(at)).map((f) => f.title)).toEqual(["Voice", "team-brief"]);
    expect(readdirSync(path.join(at, ".inspa/context/this-design"))).toEqual([]);
    // In the project itself it is read where it is kept.
    expect((await contextForRun(root)).map((f) => f.path)).toEqual([".inspa/context/Voice.md"]);
  });
});

it("a chat is saved as what was said, and saved again it takes the place of the first", async () => {
  const store = createContextStore(root);
  const at = "2026-12-25T10:00:00.000Z";
  const message = {
    id: "t1",
    prompt: "Make the header calmer",
    status: "done",
    headline: "Calmer header",
    summary: "Less color",
    files: [],
    steps: [],
    progress: [],
    startedAt: at,
  };
  const chat = { id: "c0123456789ab", title: "Calmer header", createdAt: at, activeAt: at, pages: [], session: "s1", messages: [message] };
  type Chat = Parameters<typeof store.addChat>[1];
  await store.addChat("project", chat as unknown as Chat, "Winter");
  const e = await store.addChat("project", { ...chat, messages: [message, { ...message, prompt: `Key ${key}` }] } as unknown as Chat, "Winter");
  expect((await store.list()).entries).toEqual([expect.objectContaining({ kind: "chat", title: "Calmer header" })]);
  const text = read(root, `.inspa/context/${e.name}`);
  expect(text).toContain('A chat with Inspa in the design "Winter", last active 2026-12-25.');
  expect(text).toContain("Designer: Make the header calmer\n\nInspa: Calmer header\nLess color");
  expect(text).not.toContain(key);
});
