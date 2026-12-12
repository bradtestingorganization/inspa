import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentDownloadError, claudePlatform, fetchClaudeCode, type AgentDownloadProgress } from "./agent-fetch.js";
import { fetchedAgentPath, nodeFindAgentDeps } from "./find-agent.js";

/** A local stand-in for the vendor's release bucket (no test reaches the network). */
const BODY = Buffer.alloc(256 * 1024, 7);
let server: Server;
let base: string;
let dataDir: string;
let checksum: string;
let hold: (() => void) | undefined;
let held: Promise<void> | undefined;

beforeEach(async () => {
  checksum = createHash("sha256").update(BODY).digest("hex");
  hold = undefined;
  held = undefined;
  dataDir = mkdtempSync(join(tmpdir(), "inspa-agent-fetch-"));
  server = createServer((req, res) => {
    if (req.url === "/stable") return res.end("2.1.7\n");
    if (req.url === "/2.1.7/manifest.json") return res.end(JSON.stringify({ version: "2.1.7", platforms: { "linux-x64": { checksum, size: BODY.length } } }));
    if (req.url === "/2.1.7/linux-x64/claude") {
      res.writeHead(200, { "content-length": String(BODY.length) });
      res.write(BODY.subarray(0, 1024));
      const rest = () => res.end(BODY.subarray(1024));
      if (held) void held.then(rest);
      else rest();
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  hold?.();
  server.closeAllConnections();
  server.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("fetchClaudeCode (#1390)", () => {
  it("downloads the vendor's build with progress, checks its checksum and installs it where find-agent looks", async () => {
    const progress: AgentDownloadProgress[] = [];
    const r = await fetchClaudeCode({ dataDir, baseUrl: base, platform: "linux-x64", onProgress: (p) => progress.push(p) });
    expect(r).toEqual({ path: join(dataDir, "claude", "2.1.7", "claude"), version: "2.1.7" });
    expect(readFileSync(r.path).equals(BODY)).toBe(true);
    expect(statSync(r.path).mode & 0o111).not.toBe(0);
    expect(progress[0]).toEqual({ version: "2.1.7", received: 0 });
    expect(progress.at(-1)).toEqual({ version: "2.1.7", received: BODY.length, total: BODY.length });
    expect(fetchedAgentPath("claude", nodeFindAgentDeps(dataDir))).toBe(r.path);
  });

  it("refuses a build that doesn't match the vendor's checksum and keeps nothing", async () => {
    checksum = "0".repeat(64);
    await expect(fetchClaudeCode({ dataDir, baseUrl: base, platform: "linux-x64" })).rejects.toThrow(/didn't match the vendor's checksum/);
    expect(readdirSync(join(dataDir, "claude", "2.1.7"))).toEqual([]);
  });

  it("refuses a platform the manifest has no checksum for", async () => {
    await expect(fetchClaudeCode({ dataDir, baseUrl: base, platform: "darwin-arm64" })).rejects.toBeInstanceOf(AgentDownloadError);
  });

  it("cancel stops the download and leaves no partial file", async () => {
    held = new Promise<void>((r) => (hold = r));
    const abort = new AbortController();
    const done = fetchClaudeCode({
      dataDir,
      baseUrl: base,
      platform: "linux-x64",
      signal: abort.signal,
      onProgress: (p) => {
        if (p.received > 0) abort.abort();
      },
    });
    await expect(done).rejects.toMatchObject({ name: "AbortError" });
    expect(existsSync(join(dataDir, "claude", "2.1.7", "claude"))).toBe(false);
    expect(existsSync(join(dataDir, "claude", "2.1.7", "claude.partial"))).toBe(false);
  });

  it("names the vendor's platforms", () => {
    expect(claudePlatform("darwin", "arm64", false)).toBe("darwin-arm64");
    expect(claudePlatform("linux", "x64", true)).toBe("linux-x64-musl");
    expect(claudePlatform("win32", "x64", false)).toBe("win32-x64");
    expect(claudePlatform("freebsd", "x64", false)).toBeUndefined();
  });
});
