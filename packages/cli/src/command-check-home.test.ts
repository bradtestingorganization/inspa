/**
 * Home folder writes (#12 item 1), through the real server: `POST` and `PATCH /api/home/folders` bodies are checked by
 * the router. A body the schema refuses gets the route's own reply (ROUTE_REFUSALS: 400 `{ ok: false, error:
 * "invalid-request", reason: <the route's sentence> }`), and nothing is written; a body with `context` is left to the
 * route, whose 422 `context-on-folder` comes first; a valid body reaches the handler, which reads the stashed copy.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_WRITES, EMPTY_AS_OBJECT, ROUTE_REFUSALS } from "./command-check.js";
import { FOLDER_NAME_REFUSAL, FOLDER_UPDATE_REFUSAL, HOME_FOLDERS_PATH, handleHomeApi } from "./home-api.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
let dir: string;
let foldersFile: string;
let server: InspaServer;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-checked-home-"));
  const root = join(dir, "project");
  mkdirSync(root);
  foldersFile = join(dir, "cfg", "home-folders.json");
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:9/",
    port: 0,
    projectRoot: root,
    api: (req, res) => handleHomeApi(req, res, { root, foldersFile }),
  });
});

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

function send(method: string, body: string): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((ok, fail) => {
    const headers = { host: `127.0.0.1:${server.port}`, "content-type": "application/json", "x-inspa-token": server.token };
    const req = request({ host: "127.0.0.1", port: server.port, method, path: HOME_FOLDERS_PATH, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, json: JSON.parse(text) as Record<string, unknown> }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

const refusedAs = (reason: string) => ({ status: 400, json: { ok: false, error: "invalid-request", reason } });

describe("Home folder writes are checked by the router, in the route's words (#12)", () => {
  it("lists the two folder writes as checked, reading an empty body as {}, with the route's refusals", () => {
    for (const name of ["project.createHomeFolder", "project.updateHomeFolder"]) {
      expect(CHECKED_WRITES.has(name), name).toBe(true);
      expect(EMPTY_AS_OBJECT.has(name), name).toBe(true);
      expect(ROUTE_REFUSALS.has(name), name).toBe(true);
    }
    // Their input is the query (DELETE) or over the check's cap (context uploads): not checked here.
    for (const name of ["project.deleteHomeFolder", "project.addContext", "project.removeContext"]) expect(CHECKED_WRITES.has(name), name).toBe(false);
  });

  it.each([[{}], [{ name: "" }], [{ name: "x".repeat(81) }], [{ name: 5 }], [{ name: "Launch", extra: true }], [[]], [null], ["Launch"]])(
    "refuses POST %j with the route's own 400, and writes nothing",
    async (body) => {
      expect(await send("POST", JSON.stringify(body))).toEqual(refusedAs(FOLDER_NAME_REFUSAL));
      expect(existsSync(foldersFile)).toBe(false);
    },
  );

  it("judges an empty or blank POST as {} and refuses it in the route's words", async () => {
    expect(await send("POST", "")).toEqual(refusedAs(FOLDER_NAME_REFUSAL));
    expect(await send("POST", "  \n")).toEqual(refusedAs(FOLDER_NAME_REFUSAL));
    expect(existsSync(foldersFile)).toBe(false);
  });

  it("leaves a body that is not JSON to the route, which gives the same reply", async () => {
    expect(await send("POST", "{nope")).toEqual(refusedAs(FOLDER_NAME_REFUSAL));
    expect(await send("PATCH", "{nope")).toEqual(refusedAs(FOLDER_UPDATE_REFUSAL));
  });

  it("leaves a body with context to the route: 422 context-on-folder, not the check's 400", async () => {
    const r = await send("POST", JSON.stringify({ name: "Launch", context: [] }));
    expect(r.status).toBe(422);
    expect(r.json).toMatchObject({ ok: false, error: "context-on-folder" });
    expect((await send("PATCH", JSON.stringify({ id: "f", name: "x", context: "brief.md" }))).json).toMatchObject({ error: "context-on-folder" });
    expect(existsSync(foldersFile)).toBe(false);
  });

  it("hands a valid body on: make, rename and file, as before", async () => {
    const made = await send("POST", JSON.stringify({ name: "Launch" }));
    expect(made.status).toBe(200);
    const id = (made.json.folder as { id: string }).id;
    expect(made.json).toMatchObject({ ok: true, folder: { id, name: "Launch", count: 0 } });
    const renamed = await send("PATCH", JSON.stringify({ id, name: "Q4 launch" }));
    expect(renamed).toMatchObject({ status: 200, json: { ok: true, folders: [{ id, name: "Q4 launch", count: 0 }] } });
    const item = { kind: "draft", project: join(dir, "project"), draft: "welcome" };
    const filed = await send("PATCH", JSON.stringify({ item, folder: id }));
    expect(filed).toMatchObject({ status: 200, json: { ok: true, folders: [{ id, count: 1 }], items: { [id]: [item] } } });
  });

  it.each([
    [{}],
    [{ id: "f" }],
    [{ id: "", name: "x" }],
    [{ item: { kind: "design", project: "p" }, folder: "f" }],
    [{ item: { kind: "draft", project: "p", draft: "d" } }],
  ])("refuses PATCH %j with the route's own 400", async (body) => {
    expect(await send("PATCH", JSON.stringify(body))).toEqual(refusedAs(FOLDER_UPDATE_REFUSAL));
  });

  it("still answers a rename of a folder that isn't there with the route's 404", async () => {
    expect(await send("PATCH", JSON.stringify({ id: "gone", name: "x" }))).toMatchObject({ status: 404, json: { ok: false, error: "not-found" } });
  });

  it("refuses before any handler runs: with no Home route mounted, the router itself gives the route's 400", async () => {
    const bare = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:9/", port: 0, projectRoot: join(dir, "project") });
    try {
      const call = (method: string, body: string) =>
        fetch(`http://127.0.0.1:${bare.port}${HOME_FOLDERS_PATH}`, {
          method,
          body,
          headers: { "content-type": "application/json", "x-inspa-token": bare.token },
        });
      const refused = await call("POST", JSON.stringify({ name: "" }));
      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual(refusedAs(FOLDER_NAME_REFUSAL).json);
      const patched = await call("PATCH", "{}");
      expect(patched.status).toBe(400);
      expect(await patched.json()).toEqual(refusedAs(FOLDER_UPDATE_REFUSAL).json);
      // A valid body, and one with context, go on to the (missing) route.
      expect((await call("POST", JSON.stringify({ name: "Launch" }))).status).toBe(404);
      expect((await call("POST", JSON.stringify({ name: "", context: [] }))).status).toBe(404);
    } finally {
      await bare.close();
    }
  });
});
