/**
 * Route registry (#962): the server's project/read routes live in routes/index.ts and run only
 * after the Host/Origin/token guard (guard.ts) has passed the request.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tokenModelCommand } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "../server.js";
import { createRoutes, ROUTES } from "./index.js";

const fakeUi = fileURLToPath(new URL("../../test/fixtures/fake-ui/", import.meta.url));
let dir: string;
let server: InspaServer;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-routes-"));
  writeFileSync(join(dir, "tokens.css"), ":root { --brand: #123456; }\n");
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, projectRoot: dir });
});

afterEach(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

function send(method: string, path: string, headers: Record<string, string>, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port: server.port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, body: text }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

describe("route registry (#962)", () => {
  it("answers a registered read route", async () => {
    const res = await send("GET", "/api/tokens", { host: `127.0.0.1:${server.port}` });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).tokens).toContainEqual(expect.objectContaining({ name: "--brand", value: "#123456" }));
  });

  it("answers the token model, with usages on request (#1505)", async () => {
    writeFileSync(join(dir, "a.css"), ".a { color: var(--brand); }\n");
    const res = await send("GET", "/api/tokens/model?usages=1", { host: `127.0.0.1:${server.port}` });
    expect(res.status).toBe(200);
    expect(tokenModelCommand.response.safeParse(JSON.parse(res.body)).success, "reply matches the tokens.model command").toBe(true);
    expect(JSON.parse(res.body).tokens).toEqual([
      expect.objectContaining({
        name: "--brand",
        format: "css",
        file: "tokens.css",
        values: { base: "#123456" },
        aliases: { base: [] },
        definitions: [expect.objectContaining({ file: "tokens.css", line: 1, mode: "base" })],
        usages: [expect.objectContaining({ file: "a.css", line: 1 })],
      }),
    ]);
  });

  it("keeps a registered route unreachable when the guard refuses the request", async () => {
    // Foreign Host (DNS rebinding) on a read route.
    expect((await send("GET", "/api/tokens", { host: `evil.example:${server.port}` })).status).toBe(403);
    // A mutation with neither same Origin nor the session token: refused, nothing written.
    const recipe = JSON.stringify({ name: "Tidy", prompt: "Tidy up spacing" });
    const json = { host: `127.0.0.1:${server.port}`, "content-type": "application/json" };
    expect((await send("POST", "/api/recipes", json, recipe)).status).toBe(403);
    expect(existsSync(join(dir, "inspa.config.json"))).toBe(false);
    // The same request with the token reaches the route.
    const ok = await send("POST", "/api/recipes", { ...json, "x-inspa-token": server.token }, recipe);
    expect(ok.status).toBe(200);
    expect(existsSync(join(dir, "inspa.config.json"))).toBe(true);
  });

  it("tries factories in order and stops at the first that answers", () => {
    const seen: string[] = [];
    const route = createRoutes({ appUrl: "http://x/", editEnabled: false }, [
      () => (_req, _res, path) => (seen.push(`a:${path}`), false),
      () => (_req, _res, path) => (seen.push(`b:${path}`), path === "/api/b"),
      () => (_req, _res, path) => (seen.push(`c:${path}`), true),
    ]);
    const [req, res] = [{} as never, {} as never];
    expect(route(req, res, "/api/b")).toBe(true);
    expect(seen).toEqual(["a:/api/b", "b:/api/b"]);
    expect(ROUTES.length).toBeGreaterThan(0);
  });
});
