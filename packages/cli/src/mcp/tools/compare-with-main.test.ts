import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import type { DevServerStarter } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { McpImageContent, McpToolContent, McpToolResult } from "../types.js";
import {
  changedPixels,
  createCompareWithMainTool,
  decodePng,
  MCP_BASE_NAME,
  NOT_RUNNING,
  routeUrl,
  type CompareToolDeps,
  type ShotRequest,
} from "./compare-with-main.js";
import { ElementMissing, notFoundMessage } from "./screenshot.js";

/** A real RGBA PNG (filter 0 rows, or `filter` on every row) whose pixel (x, y) is `px(x, y)`. */
function png(w: number, h: number, px: (x: number, y: number) => [number, number, number, number], filter = 0): Uint8Array {
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) {
    const row = y * (w * 4 + 1);
    raw[row] = filter;
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = px(x, y);
      const cur = [r, g, b, a];
      for (let c = 0; c < 4; c++) {
        // filter 1 (Sub): store the difference from the pixel on the left.
        const left = filter === 1 && x > 0 ? px(x - 1, y)[c]! : 0;
        raw[row + 1 + x * 4 + c] = (cur[c]! - left) & 0xff;
      }
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type, "latin1"), data, Buffer.alloc(4)]); // CRC unchecked by the decoder
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}
const white = () => [255, 255, 255, 255] as [number, number, number, number];
const BEFORE = png(10, 10, white);
/** Same as BEFORE except the top two rows are red: 20% changed. */
const AFTER = png(10, 10, (_x, y) => (y < 2 ? [255, 0, 0, 255] : [255, 255, 255, 255]));

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let repo: string;
let started: number;
let stopped: number;
const BASE_URL = "http://localhost:4999/";
const startDevServer: DevServerStarter = async () => {
  started++;
  return {
    url: BASE_URL,
    stop: async () => {
      stopped++;
    },
  };
};

interface ShotStub {
  calls: ShotRequest[];
  shoot(req: ShotRequest): Promise<Uint8Array>;
}
function shots(opts: { missingOnBase?: boolean; missingOnCurrent?: boolean } = {}): ShotStub {
  const calls: ShotRequest[] = [];
  return {
    calls,
    async shoot(req) {
      calls.push(req);
      const onBase = req.url.startsWith(BASE_URL) || req.url.startsWith("http://localhost:4888/");
      if (req.src && ((onBase && opts.missingOnBase) || (!onBase && opts.missingOnCurrent))) throw new ElementMissing(notFoundMessage(req.src));
      return onBase ? BEFORE : AFTER;
    },
  };
}

function tool(stub: ShotStub, extra: Partial<CompareToolDeps> = {}) {
  return createCompareWithMainTool({
    shoot: (r) => stub.shoot(r),
    startDevServer,
    runningBase: async () => undefined,
    currentUrl: () => "http://localhost:5173",
    ...extra,
  });
}

const texts = (r: McpToolResult) => r.content.filter((c): c is McpToolContent => c.type === "text").map((c) => c.text);
const images = (r: McpToolResult) => r.content.filter((c): c is McpImageContent => c.type === "image");

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), "inspa-cmp-mcp-"));
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "t");
  writeFileSync(path.join(repo, "package.json"), "{}\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  started = 0;
  stopped = 0;
});
afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("compare_with_main (#1221)", () => {
  it("starts a base, returns main@sha and working tree shots with the changed-pixel ratio, then stops it", async () => {
    const stub = shots();
    const r = await tool(stub).run({ route: "/settings?tab=a", width: 600 }, { root: repo });
    expect(r.isError).toBeUndefined();
    const sha = git(repo, "rev-parse", "--short=7", "main");
    const t = texts(r);
    expect(t).toContain(`main@${sha} (before)`);
    expect(t).toContain("working tree (after)");
    expect(t.at(-1)).toBe("Changed pixels: 20.00% (20 of 100).");
    const imgs = images(r);
    expect(imgs.map((i) => i.data)).toEqual([Buffer.from(BEFORE).toString("base64"), Buffer.from(AFTER).toString("base64")]);
    expect(stub.calls.map((c) => c.url).sort()).toEqual(["http://localhost:4999/settings?tab=a", "http://localhost:5173/settings?tab=a"]);
    expect(stub.calls.every((c) => c.width === 600 && c.src === undefined)).toBe(true);
    expect(started).toBe(1);
    expect(stopped).toBe(1);
    expect(existsSync(path.join(repo, ".inspa", "worktrees", MCP_BASE_NAME))).toBe(false);
  });

  it("reuses the designer's running base and leaves it running", async () => {
    const stub = shots();
    const r = await tool(stub, {
      runningBase: async () => ({ url: "http://localhost:4888/", ref: "main", resolvedRef: "main", commit: "abcdef0123456" }),
    }).run({ src: "src/App.tsx:3:5" }, { root: repo });
    expect(r.isError).toBeUndefined();
    expect(texts(r)).toContain("main@abcdef0 (before)");
    expect(stub.calls.map((c) => c.url)).toContain("http://localhost:4888/");
    expect(stub.calls.every((c) => c.src === "src/App.tsx:3:5")).toBe(true);
    expect(started).toBe(0);
    expect(stopped).toBe(0);
  });

  it("starts its own base when the running one is for a different ref", async () => {
    git(repo, "branch", "release");
    const r = await tool(shots(), {
      runningBase: async () => ({ url: "http://localhost:4888/", ref: "main", commit: "abcdef0123456" }),
    }).run({ ref: "release" }, { root: repo });
    expect(r.isError).toBeUndefined();
    expect(texts(r).some((t) => t.startsWith("release@"))).toBe(true);
    expect([started, stopped]).toEqual([1, 1]);
  });

  it("says when the element is new and returns main's page shot instead", async () => {
    const stub = shots({ missingOnBase: true });
    const r = await tool(stub).run({ src: "src/New.tsx:1:1" }, { root: repo });
    expect(r.isError).toBeUndefined();
    expect(images(r)).toHaveLength(2);
    expect(texts(r).at(-1)).toContain("doesn't exist on main@");
    expect(texts(r).at(-1)).toContain("new element");
    const baseCalls = stub.calls.filter((c) => c.url.startsWith(BASE_URL));
    expect(baseCalls.map((c) => c.src)).toEqual(["src/New.tsx:1:1", undefined]);
    expect(stopped).toBe(1);
  });

  it("is an error when the element isn't in the working tree", async () => {
    const r = await tool(shots({ missingOnCurrent: true })).run({ src: "src/Gone.tsx:1:1" }, { root: repo });
    expect(r.isError).toBe(true);
    expect(texts(r)[0]).toContain("No element with data-inspa-src");
    expect(stopped).toBe(1);
  });

  it("errors without git, without the base branch, and when the base dev server fails", async () => {
    const noGit = mkdtempSync(path.join(tmpdir(), "inspa-cmp-nogit-"));
    try {
      const r = await tool(shots()).run({}, { root: noGit });
      expect(r.isError).toBe(true);
      expect(texts(r)[0]).toContain("is not inside a git repository");
    } finally {
      rmSync(noGit, { recursive: true, force: true });
    }

    const noBranch = await tool(shots()).run({ ref: "nope" }, { root: repo });
    expect(noBranch.isError).toBe(true);
    expect(texts(noBranch)[0]).toContain('No branch "nope" to compare with');

    const failing = await tool(shots(), {
      startDevServer: async () => {
        throw new Error("vite exploded");
      },
    }).run({}, { root: repo });
    expect(failing.isError).toBe(true);
    expect(texts(failing)[0]).toContain("didn't start: vite exploded");
    expect(existsSync(path.join(repo, ".inspa", "worktrees", MCP_BASE_NAME))).toBe(false);
  });

  it("times out with a clear message instead of hanging", async () => {
    const r = await tool(shots(), { startDevServer: () => new Promise(() => undefined), timeoutMs: 300 }).run({}, { root: repo });
    expect(r.isError).toBe(true);
    expect(texts(r)[0]).toContain("timed out");
  });

  it("needs a working-tree app and validates its input", async () => {
    const t = tool(shots(), { currentUrl: () => undefined });
    expect(texts(await t.run({}, { root: repo }))[0]).toBe(NOT_RUNNING);
    const bad = tool(shots());
    for (const args of [{ route: "settings" }, { width: 10 }, { src: " " }, { ref: "--force" }, { url: "https://example.com/" }]) {
      expect((await bad.run(args, { root: repo })).isError).toBe(true);
    }
    expect(started).toBe(0);
  });
});

describe("compare_with_main helpers", () => {
  it("decodes RGBA PNGs (incl. Sub-filtered rows) and counts changed pixels", () => {
    const grad = (x: number, y: number) => [x * 20, y * 20, 7, 255] as [number, number, number, number];
    const a = decodePng(png(4, 3, grad));
    const b = decodePng(png(4, 3, grad, 1));
    expect(a?.width).toBe(4);
    expect(Array.from(a!.rgba.slice(4, 8))).toEqual([20, 0, 7, 255]);
    expect(b!.rgba).toEqual(a!.rgba);
    expect(changedPixels(BEFORE, BEFORE)).toEqual({ changed: 0, total: 100, ratio: 0 });
    // Different sizes: pixels outside the overlap count as changed.
    expect(changedPixels(png(10, 10, white), png(10, 20, white))).toEqual({ changed: 100, total: 200, ratio: 0.5 });
    expect(changedPixels(new Uint8Array([1, 2, 3]), BEFORE)).toBeNull();
  });

  it("puts the route on the base URL", () => {
    expect(routeUrl("http://localhost:5173", "/a/b?x=1#h")).toBe("http://localhost:5173/a/b?x=1#h");
    expect(routeUrl("http://localhost:5173/old?q=1", "/")).toBe("http://localhost:5173/");
  });
});
