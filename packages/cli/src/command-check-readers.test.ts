/**
 * The tailwind, icon-swap and new-token writes through the real server (#12): their routes now read the body with
 * http.ts `readBody` (bytes counted, decoded once), and the router's command check reads it first. A body the schema
 * refuses is the check's 400; a body it passes reaches the handler (through source-rev.ts's stand-in, which feeds it
 * the stashed copy); a bad `route` alone is still dropped by the handler; and the handlers' own limits and words are
 * unchanged.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_WRITES } from "./command-check.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const CSS = ":root {\n  --color-brand: #123456;\n}\n";
let dir: string;
let server: InspaServer;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-checked-readers-"));
  writeFileSync(join(dir, "tokens.css"), CSS);
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:9/", port: 0, projectRoot: dir, edit: { root: dir } });
});

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

function post(path: string, body: string): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((ok, fail) => {
    const headers = { host: `127.0.0.1:${server.port}`, "content-type": "application/json", "x-inspa-token": server.token };
    const req = request({ host: "127.0.0.1", port: server.port, method: "POST", path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, json: JSON.parse(text) as Record<string, unknown> }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

describe("tailwind, icon-swap and new-token bodies are checked by the router (#12)", () => {
  it("are on the checked writes", () => {
    for (const name of ["edit.tailwindEdit", "edit.swapIcon", "tokens.create"]) expect(CHECKED_WRITES.has(name)).toBe(true);
  });

  it.each([
    ["edit.tailwindEdit", "/api/tailwind-edit", { items: [] }],
    ["edit.swapIcon", "/api/icons/swap", { target: "  ", icon: { name: "HelpIcon", from: "src/HelpIcon.tsx" } }],
    ["tokens.create", "/api/tokens/new", { name: 5, value: "#fff" }],
  ])("a body %s's schema refuses is the check's 400 invalid-request", async (name, path, body) => {
    const r = await post(path, JSON.stringify(body));
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(String(r.json.error)).toMatch(new RegExp(`^${name.replace(".", "\\.")}: invalid request: `));
  });

  it("a valid body reaches the handler, which writes it", async () => {
    const r = await post("/api/tokens/new", JSON.stringify({ name: "--color-brand-2", value: "#7c3aed", kind: "color" }));
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, name: "--color-brand-2", tokensFile: "tokens.css" });
    expect(readFileSync(join(dir, "tokens.css"), "utf8")).toContain("--color-brand-2: #7c3aed;");
  });

  it("a route the handler would drop does not refuse an otherwise valid body", async () => {
    const body = { items: [{ src: "src/App.tsx:1:1", changes: [{ prop: "padding", value: "16px" }] }], route: "https://elsewhere.example/" };
    const r = await post("/api/tailwind-edit", JSON.stringify(body));
    // Past the check: the handler answers that this project has no Tailwind.
    expect(r.status).toBe(422);
    expect(r.json).toMatchObject({ ok: false, reason: "not-tailwind" });
  });

  it("the handlers keep their own limits and words for a body over them", async () => {
    const big = JSON.stringify({ name: "--color-big", value: "#fff", pad: "x".repeat(20 * 1024) });
    const r = await post("/api/tokens/new", big);
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ ok: false, error: "Body must be JSON: { name, value }", reason: "invalid" });
    const icons = await post("/api/icons/swap", JSON.stringify({ target: "src/A.tsx:1:1", icon: { name: "A", from: "b" }, pad: "x".repeat(70 * 1024) }));
    expect(icons.status).toBe(400);
    expect(icons.json).toMatchObject({ ok: false, error: "Request body is too large", reason: "invalid-request" });
  });

  it("bad JSON is still each handler's own answer, quoting nothing", async () => {
    const r = await post("/api/tailwind-edit", "{not json");
    expect(r.status).toBe(400);
    expect(r.json).toMatchObject({ ok: false, error: "The request body is not valid JSON", reason: "invalid" });
  });
});
