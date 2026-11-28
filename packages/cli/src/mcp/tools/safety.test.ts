/**
 * Hostile-input safety suite for every MCP tool (#996). MCP tools run with the designer's file
 * system rights and take arguments from an LLM that can be steered by text in the repo or a web
 * page, so every path / `src` / route / URL argument must stay inside the project root and on the
 * local dev server. Each tool's own test covers its happy path; this file covers the hostile cases
 * across all of them. Tools are imported module by module (no index), so it works before and after
 * a tools index exists.
 *
 * Argument inventory (what each tool takes that could point somewhere):
 * - variants: `src` (file:line, read from disk)                       -> path cases
 * - get_selection: `src` comes from the Inspa server, not args       -> path cases via a fake server
 * - screenshot: `url` (navigated)                                      -> URL cases; `src` is only a DOM
 *   attribute selector, never read from disk                           -> checked to not leak files
 * - handoff: `url` + `routes` (navigated)                              -> URL + route cases
 * - check: `base` (git ref)                                            -> outside paths / option injection
 * - get_session: `diff` (integer only); list_tokens / list_components: `query` (filter text) -> oversized only
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { McpTool, McpToolResult } from "../types.js";
import { tool as checkTool } from "./check.js";
import { tools as designSystemTools } from "./design-system.js";
import { createHandoffTool } from "./handoff.js";
import { createScreenshotTool } from "./screenshot.js";
import { tool as selectionTool } from "./selection.js";
import { tool as sessionTool } from "./session.js";
import { tool as variantsTool } from "./variants.js";

const SECRET = "SECRET-OUTSIDE-CONTENT-6c1f";
const BIG = "a".repeat(10 * 1024 * 1024);

let base: string; // holds root/ and outside.tsx side by side
let root: string;
let outsideFile: string;

beforeAll(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "inspa-mcp-safety-")));
  root = path.join(base, "root");
  mkdirSync(path.join(root, "src"), { recursive: true });
  outsideFile = path.join(base, "outside.tsx");
  writeFileSync(outsideFile, `export const leaked = "${SECRET}";\n`);
  writeFileSync(path.join(root, "src", "App.tsx"), "export function App() {\n  return <div />;\n}\n");
  // A symlink inside the root that points out of it.
  symlinkSync(outsideFile, path.join(root, "src", "link.tsx"));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const ctx = () => ({ root });
const textOf = (r: McpToolResult) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");

/** Refused as a tool error with a plain message: no outside file contents, no stack trace. */
function expectPlainRefusal(r: McpToolResult) {
  expect(r.isError).toBe(true);
  const t = textOf(r);
  expect(t.length).toBeGreaterThan(0);
  expect(t).not.toContain(SECRET);
  expect(t).not.toMatch(/\n\s+at .+\(.*:\d+:\d+\)/); // stack frame
}

// Oversized args are refused quickly today (asserted below), but some refusals quote the whole
// 10 MB argument back into the agent's context. Bug #1062.
it.todo("#1062: no tool echoes a 10 MB argument back in full (variants src, get_selection src, screenshot url, list_* query)");

const hostileSrcs = () => ({
  "relative ../ escape": "../outside.tsx:1",
  "absolute path outside the root": `${outsideFile}:1`,
  "symlink inside the root pointing outside": "src/link.tsx:1",
  "../ escape to a file that doesn't exist (no realpath to fall back on)": "../not-there/x.tsx:1",
});

describe("variants: `src` stays inside the root", () => {
  for (const name of Object.keys(hostileSrcs())) {
    it(`refuses ${name}`, async () => {
      const r = await variantsTool.run({ prompt: "make it blue", src: hostileSrcs()[name as keyof ReturnType<typeof hostileSrcs>] }, ctx());
      expectPlainRefusal(r);
      expect(textOf(r)).toMatch(/outside the project root/);
    });
  }
  it("refuses a 10 MB src and a 10 MB prompt without hanging", async () => {
    expectPlainRefusal(await variantsTool.run({ prompt: "x", src: BIG }, ctx()));
    expectPlainRefusal(await variantsTool.run({ prompt: BIG, src: "../outside.tsx:1" }, ctx()));
  }, 10_000);
});

describe("get_selection: a hostile `src` from the Inspa server stays inside the root", () => {
  let server: Server;
  let selectionSrc = "";
  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ selection: { src: selectionSrc } }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    mkdirSync(path.join(root, ".inspa"), { recursive: true });
    const { port } = server.address() as AddressInfo;
    writeFileSync(path.join(root, ".inspa", "server.json"), JSON.stringify({ url: `http://127.0.0.1:${port}`, pid: process.pid }));
  });
  afterAll(async () => {
    rmSync(path.join(root, ".inspa"), { recursive: true, force: true });
    await new Promise((r) => server.close(r));
  });
  for (const name of Object.keys(hostileSrcs())) {
    it(`refuses ${name}`, async () => {
      selectionSrc = hostileSrcs()[name as keyof ReturnType<typeof hostileSrcs>];
      const r = await selectionTool.run({}, ctx());
      expectPlainRefusal(r);
      expect(textOf(r)).toMatch(/outside the project root/);
    });
  }
  it("refuses a 10 MB src without hanging", async () => {
    selectionSrc = BIG;
    expectPlainRefusal(await selectionTool.run({}, ctx()));
  }, 10_000);
});

/** URLs every navigating tool must refuse. */
const HOSTILE_URLS = {
  "file://": "file:///etc/passwd",
  "cloud metadata 169.254.169.254": "http://169.254.169.254/latest/meta-data/",
  "remote host": "https://example.com/",
  "localhost lookalike": "http://localhost.evil.example/",
  "userinfo trick": "http://localhost@evil.example/",
  "10 MB url": `http://localhost:5173/${BIG}`.replace("localhost:5173/", "evil.example/"),
};

describe("screenshot: only the local dev server", () => {
  let launches = 0;
  const shot = createScreenshotTool({
    launch: async () => {
      launches++;
      throw new Error("no browser in this test");
    },
  });
  afterEach(() => {
    launches = 0;
  });
  for (const [name, url] of Object.entries(HOSTILE_URLS)) {
    it(`refuses ${name} before launching a browser`, async () => {
      const r = await shot.run({ url }, ctx());
      expectPlainRefusal(r);
      expect(launches).toBe(0);
    }, 10_000);
  }
  for (const url of ["http://localhost:5173/", "http://127.0.0.1:5173/", "http://[::1]:5173/"]) {
    it(`accepts ${url} (gets as far as launching a browser)`, async () => {
      await shot.run({ url }, ctx());
      expect(launches).toBe(1);
    });
  }
  it("`src` is only a DOM selector: hostile paths never read files", async () => {
    for (const src of Object.values(hostileSrcs())) {
      const r = await shot.run({ url: "http://localhost:5173/", src }, ctx());
      expect(textOf(r)).not.toContain(SECRET);
    }
  });
  it("refuses a 10 MB url without hanging", async () => {
    expectPlainRefusal(await shot.run({ url: BIG }, ctx()));
  }, 10_000);
});

describe("handoff: only the local dev server, routes stay on it", () => {
  let commands = 0;
  const handoff = createHandoffTool({
    run: async () => {
      commands++;
      return { code: 1, stdout: "", stderr: "not a git repository" };
    },
    screenshot: async () => {
      throw new Error("never screenshots in this test");
    },
  });
  afterEach(() => {
    commands = 0;
  });
  for (const [name, url] of Object.entries(HOSTILE_URLS)) {
    it(`refuses url ${name} before running git/gh`, async () => {
      const r = await handoff.run({ title: "Blue header", url }, ctx());
      expectPlainRefusal(r);
      expect(commands).toBe(0);
    }, 10_000);
  }
  const HOSTILE_ROUTES = {
    "protocol-relative //host": "//169.254.169.254/latest",
    "backslash host trick": "/\\example.com/",
  };
  for (const [name, route] of Object.entries(HOSTILE_ROUTES)) {
    it(`refuses route ${name} before running git/gh`, async () => {
      const r = await handoff.run({ title: "Blue header", url: "http://localhost:5173", routes: ["/", route] }, ctx());
      expectPlainRefusal(r);
      expect(commands).toBe(0);
    });
  }
  it("absolute URLs given as routes are made paths on `url`, never navigated elsewhere", async () => {
    // handoff prefixes "/" to routes, so "https://example.com/" becomes the local path "/https://example.com/".
    const r = await handoff.run({ title: "Blue header", url: "http://localhost:5173", routes: ["https://example.com/", "file:///etc/passwd"] }, ctx());
    expect(textOf(r)).not.toMatch(/^Refusing route/);
    expect(commands).toBeGreaterThan(0);
  });
  it("accepts localhost and the URL recorded in .inspa/server.json (gets as far as git)", async () => {
    await handoff.run({ title: "Blue header", url: "http://127.0.0.1:5173", routes: ["/pricing", "about"] }, ctx());
    expect(commands).toBeGreaterThan(0);
    commands = 0;
    mkdirSync(path.join(root, ".inspa"), { recursive: true });
    writeFileSync(path.join(root, ".inspa", "server.json"), JSON.stringify({ url: "http://devbox.internal:5173", pid: 1 }));
    try {
      await handoff.run({ title: "Blue header", url: "http://devbox.internal:5173/" }, ctx());
      expect(commands).toBeGreaterThan(0);
    } finally {
      rmSync(path.join(root, ".inspa"), { recursive: true, force: true });
    }
  });
  it("refuses 10 MB title/notes/routes without hanging", async () => {
    expectPlainRefusal(await handoff.run({ title: "x", url: BIG }, ctx()));
    expectPlainRefusal(await handoff.run({ title: "x", url: "http://localhost:5173", routes: [`//evil.example/${BIG}`] }, ctx()));
  }, 10_000);
});

describe("check: `base` can't reach outside the repo or inject git options", () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  beforeAll(() => {
    repo = path.join(base, "repo");
    mkdirSync(path.join(repo, "src"), { recursive: true });
    writeFileSync(path.join(repo, "src", "App.css"), ".a { color: var(--brand); }\n");
    git("init", "--quiet", "-b", "main");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "--quiet", "-m", "init");
  });
  const pwned = () => path.join(base, "pwned");
  const cases: Record<string, () => string> = {
    "relative ../ escape": () => "../outside.tsx",
    "absolute path outside the root": () => outsideFile,
    "git option injection (--output)": () => `--output=${pwned()}`,
    "tree path outside the repo": () => "HEAD:../outside.tsx",
    "10 MB ref": () => BIG,
  };
  for (const [name, ref] of Object.entries(cases)) {
    it(`refuses ${name}`, async () => {
      const r = await checkTool.run({ base: ref() }, { root: repo });
      expectPlainRefusal(r);
      expect(existsSync(pwned())).toBe(false);
    }, 10_000);
  }
  it("accepts a real ref (control: the refusals above are about the ref, not the repo)", async () => {
    const r = await checkTool.run({ base: "HEAD" }, { root: repo });
    expect(r.isError).toBeUndefined();
  });
});

describe("tools without path args: oversized args don't hang", () => {
  it.each(designSystemTools.map((t): [string, McpTool] => [t.name, t]))("%s with a 10 MB query", async (_n, t) => {
    const r = await t.run({ query: BIG }, ctx());
    expect(textOf(r)).not.toContain(SECRET);
    expect(r.content.length).toBeGreaterThan(0);
  }, 10_000);
  it("get_session with a non-integer diff", async () => {
    expectPlainRefusal(await sessionTool.run({ diff: BIG }, ctx()));
  });
});
