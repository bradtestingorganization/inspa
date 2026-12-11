/**
 * #1216 (DX-5): a pasted link becomes context the agent can read. Every fetch goes to a local fixture server on a free
 * port; credential-shaped strings are built at run time.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { describeContextFiles, listContextFiles } from "@inspa/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LINK_UNREAD, addLinkContextIn, contextForRun, draftContextDir, listContextIn, projectContextDir } from "./context-store.js";
import { capExcerpt, extractReadable, fetchLinkPage, isPrivateAddress } from "./link-fetch.js";

const fakeKey = () => ["sk", "live", "Ab3".repeat(4) + "Zq9".repeat(4) + "x7Y".repeat(4)].join("_");

const ARTICLE = `<!doctype html><html><head><title>Q4 brief &amp; goals</title><style>.x{color:red}</style>
<script>window.secret = "nope";</script></head><body><nav><a href="/">Home</a> <a href="/about">About</a></nav>
<main><h1>Q4 brief</h1><p>Invoices should feel calm.</p><p>Overdue gets one quiet colour.</p></main>
<footer>Copyright footer</footer></body></html>`;

let server: Server;
let host: string;
let base: string;
let key: string;
beforeAll(async () => {
  key = fakeKey();
  server = createServer((req, res) => {
    const u = req.url ?? "/";
    if (u === "/brief") return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(ARTICLE);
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

describe("addLinkContextIn (#1216)", () => {
  it("writes the URL, the page title, when it was fetched and a readable excerpt", async () => {
    const dir = projectContextDir(root);
    const e = await addLinkContextIn(dir, { name: "brief", url: `${base}/brief` }, allow());
    expect(e).toMatchObject({ name: "brief.link.md", kind: "link", title: "Q4 brief & goals" });
    expect(e.note).toBeUndefined();
    const body = readFileSync(path.join(dir, e.name), "utf8");
    expect(body).toMatch(
      /^# Q4 brief & goals\n\n<http:\/\/127\.0\.0\.1:\d+\/brief>\n\nFetched \d{4}-\d\d-\d\dT[^\n]+\.\n\nQ4 brief\nInvoices should feel calm\.\nOverdue gets one quiet colour\.\n$/,
    );
    expect(listContextIn(dir)).toEqual([expect.objectContaining({ name: "brief.link.md", title: "Q4 brief & goals" })]);
  });

  it("redacts a credential in the page itself", async () => {
    const dir = projectContextDir(root);
    const e = await addLinkContextIn(dir, { name: "setup", url: `${base}/secret` }, allow());
    const body = readFileSync(path.join(dir, e.name), "utf8");
    expect(body).not.toContain(key);
    expect(body).toMatch(/Use .*REDACTED.* for staging\./i);
  });

  it("keeps the link with one plain sentence when the page can't be read", async () => {
    const dir = projectContextDir(root);
    for (const [name, u, opts] of [
      ["missing", "/missing", allow()],
      ["slow", "/slow", { ...allow(), timeoutMs: 200 }],
      ["image", "/image", allow()],
    ] as const) {
      const e = await addLinkContextIn(dir, { name, url: `${base}${u}` }, opts);
      expect(e).toMatchObject({ name: `${name}.link.md`, title: name, note: LINK_UNREAD });
      expect(readFileSync(path.join(dir, e.name), "utf8")).toBe(`# ${name}\n\n<${base}${u}>\n\n${LINK_UNREAD}\n`);
    }
    expect(listContextIn(dir).map((e) => e.note)).toEqual([LINK_UNREAD, LINK_UNREAD, LINK_UNREAD]);
  });

  it("re-adding the same URL refreshes the excerpt instead of making a -2", async () => {
    const dir = projectContextDir(root);
    await addLinkContextIn(dir, { name: "brief", url: `${base}/brief` }, { ...allow(), timeoutMs: 1 });
    await addLinkContextIn(dir, { name: "brief again", url: `${base}/brief` }, allow());
    expect(readdirSync(dir)).toEqual(["brief.link.md"]);
    expect(readFileSync(path.join(dir, "brief.link.md"), "utf8")).toContain("Invoices should feel calm.");
  });

  it("refuses a secret in the link's query before fetching", async () => {
    await expect(addLinkContextIn(projectContextDir(root), { name: "x", url: `${base}/brief?access_token=${key}` }, allow())).rejects.toThrow(
      /password, key or token/,
    );
    expect(readdirSync(root)).toEqual([]);
  });

  it("a run's context lists the excerpt file, for a project and for a draft's own folder", async () => {
    await addLinkContextIn(projectContextDir(root), { name: "brief", url: `${base}/brief` }, allow());
    expect(listContextFiles(root)).toEqual(["inspa/context/brief.link.md"]);
    // The edit prompt (agents' describeContextFiles) names the file; the file the agent then reads holds the excerpt.
    const prompt = describeContextFiles(listContextFiles(root)).join("\n");
    expect(prompt).toContain("- inspa/context/brief.link.md");
    expect(readFileSync(path.join(root, "inspa/context/brief.link.md"), "utf8")).toContain("Overdue gets one quiet colour.");
    await addLinkContextIn(draftContextDir(root, "moodboard"), { name: "notes", url: `${base}/plain` }, allow());
    const run = contextForRun(root, "moodboard");
    expect(run.map((e) => e.path)).toEqual(["inspa/context/brief.link.md", "moodboard/inspa/context/notes.link.md"]);
    expect(listContextFiles(path.join(root, "moodboard"))).toEqual(["inspa/context/notes.link.md"]);
    expect(readFileSync(path.join(root, run[1]!.path), "utf8")).toContain("line one\nline two");
  });
});
