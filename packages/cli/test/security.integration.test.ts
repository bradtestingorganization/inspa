/**
 * #145 (security feedback #144): the local server obeys only the Inspa UI it serves.
 * Real server + FakeAgent on a temp git copy of examples/ledgerly; raw node:http so
 * the tests can forge Host/Origin headers like a malicious page or DNS rebinding would.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, firstJsxLine } from "@inspa/core";
import { startInspaServer, type InspaServer } from "../src/index.js";
import { useLedgerlyRepo } from "./fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const FILE = "src/billing/InvoiceTable.tsx";

let dir: string;
let server: InspaServer;
let line: number;
let original: string;
const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8" });

// examples/ledgerly committed once per file, copied per test (#432).
const invoicesRepo = useLedgerlyRepo("inspa-security-");

beforeEach(async () => {
  dir = invoicesRepo();
  original = readFileSync(join(dir, FILE), "utf8");
  line = firstJsxLine(original);
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://localhost:5999/",
    port: 0,
    edit: { root: dir, agent: new FakeAgent() },
  });
});

afterEach(async () => {
  await server.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function raw(
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; body: string }> {
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port: server.port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (text += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, body: text }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

const editBody = () => JSON.stringify({ selection: { src: `${FILE}:${line}:5` }, prompt: "make the table denser" });
const self = () => `127.0.0.1:${server.port}`;

describe("local API lockdown (#145)", () => {
  it("rejects a cross-origin text/plain POST to /api/edit (no preflight) and leaves the file unchanged", async () => {
    const res = await raw(
      "POST",
      "/api/edit",
      { host: self(), origin: "https://evil.example", "content-type": "text/plain;charset=UTF-8" },
      editBody(),
    );
    expect(res.status).toBe(403);
    expect(readFileSync(join(dir, FILE), "utf8")).toBe(original);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("rejects a cross-origin JSON POST, and a POST with neither Origin nor token", async () => {
    const json = { host: self(), "content-type": "application/json" };
    expect((await raw("POST", "/api/edit", { ...json, origin: "http://evil.example" }, editBody())).status).toBe(403);
    expect((await raw("POST", "/api/edit", { ...json, origin: "null" }, editBody())).status).toBe(403);
    expect((await raw("POST", "/api/edit", json, editBody())).status).toBe(403);
    expect((await raw("POST", "/api/variants", json, "{}")).status).toBe(403);
    expect((await raw("POST", "/api/handoff", json, "{}")).status).toBe(403);
    expect((await raw("POST", "/api/edit/cancel", { ...json, "x-inspa-token": "wrong" }, "{}")).status).toBe(403);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("requires application/json on same-origin mutations (415)", async () => {
    const res = await raw(
      "POST",
      "/api/edit",
      { host: self(), origin: `http://${self()}`, "content-type": "text/plain" },
      editBody(),
    );
    expect(res.status).toBe(415);
    expect(readFileSync(join(dir, FILE), "utf8")).toBe(original);
  });

  it("rejects a foreign Host on every route (DNS rebinding)", async () => {
    for (const host of [`evil.example:${server.port}`, "127.0.0.1:1", `localhost.evil.example:${server.port}`]) {
      expect((await raw("GET", "/api/tokens", { host })).status).toBe(403);
      expect((await raw("GET", "/", { host })).status).toBe(403);
      expect((await raw("GET", "/api/config", { host })).status).toBe(403);
    }
  });

  it("accepts every loopback Host spelling for reads", async () => {
    for (const name of ["127.0.0.1", "localhost", "[::1]", "LOCALHOST"]) {
      expect((await raw("GET", "/api/tokens", { host: `${name}:${server.port}` })).status).toBe(200);
    }
  });

  it("accepts a same-origin JSON POST, and the session token instead of Origin", async () => {
    const res = await raw(
      "POST",
      "/api/edit",
      { host: self(), origin: `http://localhost:${server.port}`, "content-type": "application/json" },
      editBody(),
    );
    expect(res.status).toBe(200);
    expect(readFileSync(join(dir, FILE), "utf8")).not.toBe(original);
    const cancel = await raw(
      "POST",
      "/api/edit/cancel",
      { host: self(), "x-inspa-token": server.token, "content-type": "application/json" },
      "{}",
    );
    expect(cancel.status).toBe(200);
  });

  it("checks Host and Origin on WebSocket upgrades", async () => {
    const upgrade = (headers: Record<string, string>) =>
      new Promise<string>((ok, fail) => {
        const sock = connect(server.port, "127.0.0.1");
        let text = "";
        sock.setEncoding("utf8");
        sock.on("data", (c: string) => (text += c));
        sock.on("end", () => ok(text.split("\r\n")[0] ?? ""));
        sock.on("error", fail);
        const lines = Object.entries({
          connection: "Upgrade",
          upgrade: "websocket",
          "sec-websocket-version": "13",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
          ...headers,
        }).map(([k, v]) => `${k}: ${v}`);
        sock.write(`GET /ws HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`);
      });
    expect(await upgrade({ host: self(), origin: "https://evil.example" })).toContain("403");
    expect(await upgrade({ host: "evil.example", origin: `http://${self()}` })).toContain("403");
    expect(await upgrade({ host: self() })).toContain("403");
    // Allowed through the guard; there are no WebSocket routes yet.
    expect(await upgrade({ host: self(), origin: `http://${self()}` })).toContain("404");
  });
});
