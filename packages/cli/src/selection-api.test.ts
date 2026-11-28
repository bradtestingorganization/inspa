import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { TOKEN_HEADER } from "./guard.js";
import { parseSelectionBody, readServerInfo, removeServerInfo, serverInfoPath, writeServerInfo } from "./selection-api.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
let server: InspaServer | undefined;
const tmps: string[] = [];

afterEach(async () => {
  await server?.close();
  server = undefined;
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const put = (s: InspaServer, body: string) =>
  fetch(new URL("/api/selection", s.url), { method: "PUT", headers: { "content-type": "application/json", [TOKEN_HEADER]: s.token }, body });

describe("/api/selection (#591)", () => {
  it("starts empty, round-trips a PUT through GET, and clears with null", async () => {
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0 });
    const get = async () => (await (await fetch(new URL("/api/selection", server!.url))).json()) as { selection: unknown };
    expect(await get()).toEqual({ selection: null });

    const sel = { src: "src/App.tsx:12:5", component: "App", usage: "src/main.tsx:3:1", also: ["src/A.tsx:1:1"], page: "http://localhost:5173/" };
    const res = await put(server, JSON.stringify(sel));
    expect(res.status).toBe(200);
    const got = await get();
    expect(got.selection).toMatchObject(sel);
    expect((got.selection as { updatedAt: string }).updatedAt).toMatch(/^\d{4}-/);

    expect((await put(server, "null")).status).toBe(200);
    expect(await get()).toEqual({ selection: null });
  });

  it("answers 400 to a bad body and keeps the previous selection", async () => {
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0 });
    await put(server, JSON.stringify({ src: "src/App.tsx:3" }));
    for (const body of ["{ nope", JSON.stringify({ src: "not a location" }), JSON.stringify({ src: "a.tsx:1", also: [5] }), "[]"]) {
      const res = await put(server, body);
      expect(res.status, body).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBeTruthy();
    }
    const got = (await (await fetch(new URL("/api/selection", server.url))).json()) as { selection: { src: string } };
    expect(got.selection.src).toBe("src/App.tsx:3");
  });

  it("refuses a PUT without the token or same origin (guard)", async () => {
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://x/", port: 0 });
    const res = await fetch(new URL("/api/selection", server.url), { method: "PUT", headers: { "content-type": "application/json" }, body: "null" });
    expect(res.status).toBe(403);
  });

  it("parseSelectionBody drops empty optionals and the primary from also", () => {
    expect(parseSelectionBody({ src: " a.tsx:1:2 ", component: "", also: null }, () => new Date(0))).toEqual({
      src: "a.tsx:1:2",
      also: [],
      updatedAt: "1970-01-01T00:00:00.000Z",
    });
  });
});

describe(".inspa/server.json (#591)", () => {
  function tmp(): string {
    const d = mkdtempSync(path.join(tmpdir(), "inspa-server-info-"));
    tmps.push(d);
    return d;
  }

  it("is written (gitignored scratch dir) and removed", async () => {
    const root = tmp();
    const remove = await writeServerInfo(root, { url: "http://127.0.0.1:4400", pid: process.pid });
    expect(JSON.parse(readFileSync(serverInfoPath(root), "utf8"))).toEqual({ url: "http://127.0.0.1:4400", pid: process.pid });
    expect(readFileSync(path.join(root, ".inspa", ".gitignore"), "utf8")).toContain("*");
    expect(readServerInfo(root)).toEqual({ url: "http://127.0.0.1:4400", pid: process.pid });
    remove();
    expect(existsSync(serverInfoPath(root))).toBe(false);
    expect(readServerInfo(root)).toBeNull();
  });

  it("carries the server token for MCP tools that POST, owner-only (#990)", async () => {
    const root = tmp();
    await writeServerInfo(root, { url: "http://127.0.0.1:4402", pid: process.pid, token: "abc123" });
    expect(readServerInfo(root)).toEqual({ url: "http://127.0.0.1:4402", pid: process.pid, token: "abc123" });
    if (process.platform !== "win32") expect(statSync(serverInfoPath(root)).mode & 0o777).toBe(0o600);
  });

  it("leaves a file another process wrote, and reads a broken one as none", async () => {
    const root = tmp();
    await writeServerInfo(root, { url: "http://127.0.0.1:4401", pid: 999_999 });
    removeServerInfo(root, process.pid);
    expect(readServerInfo(root)?.url).toBe("http://127.0.0.1:4401");
    writeFileSync(serverInfoPath(root), "{ broken");
    expect(readServerInfo(root)).toBeNull();
  });
});
