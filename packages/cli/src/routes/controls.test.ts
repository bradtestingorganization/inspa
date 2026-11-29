/**
 * Designer controls (Ink v8): /api/rules and /api/controls, through the real server and its guard. Harness from
 * routes.test.ts (route registry, #962): the server's project/read routes live in routes/index.ts and run only
 * after the Host/Origin/token guard (guard.ts) has passed the request.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "../server.js";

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

describe("GET/PUT /api/rules and /api/controls", () => {
  const json = () => ({ host: `127.0.0.1:${server.port}`, "content-type": "application/json", "x-inspa-token": server.token });

  it("reads empty rules and default controls, then saves both", async () => {
    expect(JSON.parse((await send("GET", "/api/rules", json())).body)).toMatchObject({ file: ".inspa/rules.md", text: "" });
    const approval = { maxFiles: 5, newDependencies: true, lockedElements: true };
    expect(JSON.parse((await send("GET", "/api/controls", json())).body)).toEqual({ scope: "component", locks: [], askFirst: false, visualOnly: true, approval, guests: { allowRuns: true, approveEachRun: true } });

    const put = await send("PUT", "/api/rules", json(), JSON.stringify({ text: "- Use tokens.\n- Allow `2px`" }));
    expect(put.status).toBe(200);
    expect(JSON.parse(put.body)).toMatchObject({ text: "- Use tokens.\n- Allow `2px`", allow: ["2px"] });
    expect(readFileSync(join(dir, ".inspa", "rules.md"), "utf8")).toBe("- Use tokens.\n- Allow `2px`\n");

    const c = await send("PUT", "/api/controls", json(), JSON.stringify({ scope: "element", lock: "src/App.tsx:7:7", askFirst: true }));
    expect(JSON.parse(c.body)).toEqual({ scope: "element", locks: ["src/App.tsx:7"], askFirst: true, visualOnly: true, approval, guests: { allowRuns: true, approveEachRun: true } });
    // #239: Visual only is on by default and can be turned off.
    expect(JSON.parse((await send("PUT", "/api/controls", json(), JSON.stringify({ visualOnly: false }))).body)).toMatchObject({ visualOnly: false });
    expect(JSON.parse((await send("GET", "/api/controls", json())).body).locks).toEqual(["src/App.tsx:7"]);
  });

  it("saves the ask-first rules one at a time (#142) and still reads an old controls.json", async () => {
    const a = await send("PUT", "/api/controls", json(), JSON.stringify({ approval: { maxFiles: 3, newDependencies: false } }));
    expect(a.status).toBe(200);
    expect(JSON.parse(a.body).approval).toEqual({ maxFiles: 3, newDependencies: false, lockedElements: true });
    expect(JSON.parse(readFileSync(join(dir, ".inspa", "controls.json"), "utf8")).approval).toEqual({ maxFiles: 3, newDependencies: false, lockedElements: true });
    expect((await send("PUT", "/api/controls", json(), JSON.stringify({ approval: { maxFiles: "lots" } }))).status).toBe(400);

    writeFileSync(join(dir, ".inspa", "controls.json"), JSON.stringify({ scope: "screen", locks: [], askFirst: true }));
    expect(JSON.parse((await send("GET", "/api/controls", json())).body)).toEqual({
      scope: "screen",
      locks: [],
      askFirst: true,
      visualOnly: true,
      approval: { maxFiles: 5, newDependencies: true, lockedElements: true },
      guests: { allowRuns: true, approveEachRun: true },
    });
  });

  it("refuses a bad field with 400 and a write without the token with 403", async () => {
    expect((await send("PUT", "/api/controls", json(), JSON.stringify({ scope: "all" }))).status).toBe(400);
    expect((await send("PUT", "/api/rules", json(), JSON.stringify({ text: 3 }))).status).toBe(400);
    const { "x-inspa-token": _t, ...noToken } = json();
    expect((await send("PUT", "/api/controls", noToken, JSON.stringify({ askFirst: true }))).status).toBe(403);
    expect(existsSync(join(dir, ".inspa", "controls.json"))).toBe(false);
  });
});
