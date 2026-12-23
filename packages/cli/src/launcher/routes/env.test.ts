// The launcher's env routes (#1478): key names and booleans out, values in, and a value never comes back.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startLauncherServer, type LauncherServer } from "../server.js";
import { fakeCredentialUrl, fakeSecret } from "../../../test-secrets.js";

const SECRET = fakeSecret("stripe-live", "route_4f9a1c7e");
const OTHER = fakeCredentialUrl("postgres", "dana", "hunter2-route", "db.internal/shop");
const sessions = { open: () => Promise.reject(new Error("unused")), list: () => [], stop: async () => false, closeAll: async () => {} };
const made: string[] = [];
let server: LauncherServer;
let dir = "";

function project(): string {
  const folder = mkdtempSync(path.join(tmpdir(), "inspa-env-route-"));
  made.push(folder);
  writeFileSync(path.join(folder, ".env.example"), "# The payments key\nSTRIPE_KEY=\nDATABASE_URL=\nVITE_TITLE=Shop\n");
  return folder;
}

/** POST as a non-browser client; returns the status and the raw reply text (so a test can search all of it). */
async function post(route: string, body: unknown, headers: Record<string, string> = { "x-inspa-token": server.token }) {
  const res = await fetch(new URL(route, server.url), {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) as Record<string, unknown> };
}

beforeEach(async () => {
  server = await startLauncherServer({ port: 0, sessions });
  dir = project();
});
afterEach(() => server.close());
afterAll(() => made.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

describe("launcher env routes", () => {
  it("lists the keys the example names, with its comments, and which are missing", async () => {
    writeFileSync(path.join(dir, ".env"), `VITE_TITLE=${SECRET}\n`);
    const { status, json, text } = await post("/api/launcher/env/status", { path: dir });
    expect(status).toBe(200);
    expect(json).toMatchObject({ status: "missing", file: ".env.local", missing: ["STRIPE_KEY", "DATABASE_URL"] });
    expect(json.exampleFiles).toContain(".env.example");
    expect(json.keys).toContainEqual({ key: "STRIPE_KEY", comment: "The payments key", hasDefault: false, set: false });
    expect(json.keys).toContainEqual({ key: "VITE_TITLE", comment: null, hasDefault: true, set: true });
    expect(text).not.toContain(SECRET);
  });

  it("names the env file that can be opened, and opens nothing when there is none", async () => {
    expect((await post("/api/launcher/env/status", { path: dir })).json.openable).toBe(".env.local");
    writeFileSync(path.join(dir, ".env"), "A=1\n");
    expect((await post("/api/launcher/env/status", { path: dir })).json.openable).toBe(".env");
    const bare = mkdtempSync(path.join(tmpdir(), "inspa-env-route-"));
    made.push(bare);
    expect((await post("/api/launcher/env/open", { path: bare })).json).toEqual({ ok: false });
  });

  it("uses the values the example gives itself, and asks only for the rest", async () => {
    writeFileSync(path.join(dir, ".env.example"), "VITE_TITLE=Shop\nVITE_MOCKS=true\nAPI_KEY=your-api-key\nDATABASE_URL=postgresql://***\n");
    const { json } = await post("/api/launcher/env/status", { path: dir });
    expect(json).toMatchObject({ missing: ["API_KEY", "DATABASE_URL"] });
    expect(readFileSync(path.join(dir, ".env.local"), "utf8")).toBe("VITE_TITLE=Shop\nVITE_MOCKS=true\n");
  });

  it("saves pasted values to .env.local (0600) and answers with key names only", async () => {
    const log = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "error"),
      vi.spyOn(console, "warn"),
      vi.spyOn(process.stdout, "write"),
      vi.spyOn(process.stderr, "write"),
    ];
    const { status, json, text } = await post("/api/launcher/env/save", { path: dir, values: { STRIPE_KEY: SECRET } });
    expect(status).toBe(200);
    expect(json).toMatchObject({ ok: true, file: ".env.local", written: ["STRIPE_KEY"], missing: ["DATABASE_URL", "VITE_TITLE"] });
    expect(text).not.toContain(SECRET);
    const file = path.join(dir, ".env.local");
    expect(readFileSync(file, "utf8")).toContain(`STRIPE_KEY=${SECRET}`);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(log.flatMap((spy) => spy.mock.calls.flat().map(String)).join("\n")).not.toContain(SECRET);
    log.forEach((spy) => spy.mockRestore());
  });

  it("writes the example's own values for unset keys only when asked to", async () => {
    expect((await post("/api/launcher/env/save", { path: dir, values: {}, defaults: "yes" })).json).toMatchObject({ ok: true, written: [] });
    const { json } = await post("/api/launcher/env/save", { path: dir, values: { DATABASE_URL: OTHER }, defaults: true });
    expect(json).toMatchObject({ ok: true, written: ["VITE_TITLE", "DATABASE_URL"], missing: ["STRIPE_KEY"] });
    expect(readFileSync(path.join(dir, ".env.local"), "utf8")).toContain("VITE_TITLE=Shop");
  });

  it("never replaces a value the file already has", async () => {
    writeFileSync(path.join(dir, ".env.local"), "STRIPE_KEY=already-here\n");
    const { json, text } = await post("/api/launcher/env/save", { path: dir, values: { STRIPE_KEY: SECRET }, overwrite: true });
    expect(json).toMatchObject({ ok: true, written: [], skipped: ["STRIPE_KEY"] });
    expect(readFileSync(path.join(dir, ".env.local"), "utf8")).toBe("STRIPE_KEY=already-here\n");
    expect(text).not.toContain("already-here");
  });

  it("imports the text of a file: fills the keys the example names and only lists the others", async () => {
    const sent = `STRIPE_KEY=${SECRET}\nDATABASE_URL="${OTHER}"\nEXTRA_TOKEN=extra-route-secret\n`;
    const first = await post("/api/launcher/env/import", { path: dir, text: sent });
    expect(first.json).toMatchObject({ ok: true, set: ["STRIPE_KEY", "DATABASE_URL"], unknown: ["EXTRA_TOKEN"], missing: ["VITE_TITLE"] });
    for (const value of [SECRET, OTHER, "hunter2-route", "extra-route-secret"]) expect(first.text).not.toContain(value);
    expect(readFileSync(path.join(dir, ".env.local"), "utf8")).not.toContain("EXTRA_TOKEN");

    const second = await post("/api/launcher/env/import", { path: dir, text: sent, include: ["EXTRA_TOKEN"] });
    expect(second.json).toMatchObject({ ok: true, set: ["EXTRA_TOKEN"], unknown: [] });
    expect(second.text).not.toContain("extra-route-secret");
    expect(readFileSync(path.join(dir, ".env.local"), "utf8")).toContain("EXTRA_TOKEN=extra-route-secret");
  });

  it("refuses when git would track the file, with the line to add, and leaves .gitignore alone", async () => {
    execFileSync("git", ["-C", dir, "init", "-q"]);
    const { status, json, text } = await post("/api/launcher/env/save", { path: dir, values: { STRIPE_KEY: SECRET } });
    expect(status).toBe(200);
    expect(json).toMatchObject({ ok: false, reason: "not-ignored", ignoreLine: ".env.local", missing: ["STRIPE_KEY", "DATABASE_URL", "VITE_TITLE"] });
    expect(String(json.message)).toContain("Add this line to .gitignore first: .env.local");
    expect(text).not.toContain(SECRET);
    expect(existsSync(path.join(dir, ".env.local"))).toBe(false);
    expect(existsSync(path.join(dir, ".gitignore"))).toBe(false);

    writeFileSync(path.join(dir, ".gitignore"), ".env.local\n");
    expect((await post("/api/launcher/env/save", { path: dir, values: { STRIPE_KEY: SECRET } })).json).toMatchObject({ ok: true, written: ["STRIPE_KEY"] });
  });

  it("answers a malformed request with a 400 that quotes nothing that was sent", async () => {
    const bad: Array<[string, unknown]> = [
      ["/api/launcher/env/status", {}],
      ["/api/launcher/env/status", { path: "relative/folder" }],
      ["/api/launcher/env/save", { path: dir, values: [SECRET] }],
      ["/api/launcher/env/save", { path: dir, values: { STRIPE_KEY: { nested: SECRET } } }],
      ["/api/launcher/env/save", { path: `relative/${SECRET}`, values: {} }],
      ["/api/launcher/env/import", { path: dir, text: { STRIPE_KEY: SECRET } }],
      ["/api/launcher/env/import", { path: dir, text: `STRIPE_KEY=${SECRET}`, include: SECRET }],
      ["/api/launcher/env/save", `{"path": "${dir}", "values": {"STRIPE_KEY": "${SECRET}"`],
    ];
    for (const [route, body] of bad) {
      const { status, text } = await post(route, body);
      expect(status, route).toBe(400);
      expect(text, route).not.toContain(SECRET);
    }
    expect(existsSync(path.join(dir, ".env.local"))).toBe(false);
  });

  it("answers a body that is not JSON in fixed words: no part of the body is in the reply", async () => {
    // What a broken client could send: the bare value, or JSON cut short. JSON.parse's own message quotes the start of it.
    const bodies = [SECRET, `"${SECRET}`, `STRIPE_KEY=${SECRET}`, `{"path": "${dir}", "values": {"STRIPE_KEY": "${SECRET}"`, `{${SECRET}`];
    for (const route of ["/api/launcher/env/status", "/api/launcher/env/save", "/api/launcher/env/import"]) {
      for (const body of bodies) {
        const { status, json, text } = await post(route, body);
        expect(status, route).toBe(400);
        expect(json, route).toEqual({ error: "The request was not valid JSON." });
        // Not even a few characters of it.
        for (let i = 0; i + 4 <= SECRET.length; i++) expect(text, route).not.toContain(SECRET.slice(i, i + 4));
      }
    }
    expect(existsSync(path.join(dir, ".env.local"))).toBe(false);
  });

  it("is behind the launcher's guard: no token and no same-origin page, no write", async () => {
    const body = { path: dir, values: { STRIPE_KEY: SECRET } };
    expect((await post("/api/launcher/env/save", body, {})).status).toBe(403);
    expect((await post("/api/launcher/env/save", body, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post("/api/launcher/env/save", body, { "x-inspa-token": "wrong" })).status).toBe(403);
    expect(existsSync(path.join(dir, ".env.local"))).toBe(false);
    // A value is only ever read from a body: the routes have no GET.
    expect((await fetch(new URL(`/api/launcher/env/status?path=${encodeURIComponent(dir)}`, server.url))).status).not.toBe(200);
  });
});
