/**
 * Saving a recipe and where drafts live (#12), through the real server: `POST /api/recipes` and
 * `PUT /api/settings/drafts-location` bodies are checked by the router. A body the schema refuses gets the route's own
 * reply (ROUTE_REFUSALS: 400 `{ error: <the route's sentence> }`) and nothing is written; a recipe refused only for its
 * `scope` or `checks` is left to the route, where core refuses it in its own words; a body that is not JSON is still
 * the route's; a valid body reaches the handler, which reads the stashed copy.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { draftsLocation } from "@inspa/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_WRITES, EMPTY_AS_OBJECT, ROUTE_REFUSALS } from "./command-check.js";
import { DRAFTS_LOCATION_PATH, DRAFTS_LOCATION_REFUSAL } from "./routes/drafts-location.js";
import { RECIPE_NAME_REFUSAL, RECIPE_PROMPT_REFUSAL } from "./routes/recipes.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
let root: string;
let config: string;
let server: InspaServer;

beforeAll(async () => {
  process.env.INSPA_AGENT = "fake";
  root = mkdtempSync(join(tmpdir(), "inspa-checked-recipes-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  writeFileSync(join(root, "README.md"), "hi\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  config = join(root, "inspa.config.json");
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:9/", port: 0, projectRoot: root });
});

afterAll(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

function send(method: string, path: string, body: string): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((ok, fail) => {
    const headers = { host: `127.0.0.1:${server.port}`, "content-type": "application/json", "x-inspa-token": server.token };
    const req = request({ host: "127.0.0.1", port: server.port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, json: JSON.parse(text) as Record<string, unknown> }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

/** Send `body` as JSON; `{ raw }` sends that text as it is. */
const text = (body: unknown) => (body && typeof body === "object" && "raw" in body ? String(body.raw) : JSON.stringify(body));
const recipe = (body: unknown) => send("POST", "/api/recipes", text(body));
const location = (body: unknown) => send("PUT", DRAFTS_LOCATION_PATH, text(body));
const refused = (error: string) => ({ status: 400, json: { error } });

describe("recipe and drafts-location writes are checked by the router, in the routes' words (#12)", () => {
  it("lists both writes as checked, reading an empty body as {}, with the routes' refusals", () => {
    for (const name of ["project.saveRecipe", "project.saveDraftsLocation"]) {
      expect(CHECKED_WRITES.has(name), name).toBe(true);
      expect(EMPTY_AS_OBJECT.has(name), name).toBe(true);
      expect(ROUTE_REFUSALS.has(name), name).toBe(true);
    }
  });

  it.each([[{}], [{ name: "" }], [{ name: "  ", prompt: "p" }], [{ name: 5, prompt: "p" }], [{ prompt: "p" }], [[]], [null], ["Tidy"], [7]])(
    "refuses POST /api/recipes %j with the route's own name 400, and writes nothing",
    async (body) => {
      expect(await recipe(body)).toEqual(refused(RECIPE_NAME_REFUSAL));
      expect(existsSync(config)).toBe(false);
    },
  );

  it.each([[{ name: "Tidy" }], [{ name: "Tidy", prompt: "" }], [{ name: "Tidy", prompt: " \n" }], [{ name: "Tidy", prompt: false }]])(
    "refuses POST /api/recipes %j with the route's own prompt 400, and writes nothing",
    async (body) => {
      expect(await recipe(body)).toEqual(refused(RECIPE_PROMPT_REFUSAL));
      expect(existsSync(config)).toBe(false);
    },
  );

  it("judges an empty or blank recipe body as {}, and leaves one that is not JSON to the route", async () => {
    expect(await recipe({ raw: "" })).toEqual(refused(RECIPE_NAME_REFUSAL));
    expect(await recipe({ raw: "  \n" })).toEqual(refused(RECIPE_NAME_REFUSAL));
    expect(await recipe({ raw: "{nope" })).toEqual({ status: 400, json: { error: "Body must be a JSON object" } });
    expect(existsSync(config)).toBe(false);
  });

  it("leaves a bad scope or checks to the route, where core refuses it in its own words", async () => {
    const scope = await recipe({ name: "x", prompt: "p", scope: "page" });
    expect(scope.status).toBe(400);
    expect(String(scope.json.error)).toMatch(/^A recipe's "scope" must be one of/);
    for (const checks of [["lint"], "design", null]) {
      const r = await recipe({ name: "x", prompt: "p", checks });
      expect(r.status, JSON.stringify(checks)).toBe(400);
      expect(String(r.json.error)).toMatch(/^A recipe's "checks"/);
    }
    expect(existsSync(config)).toBe(false);
  });

  it("hands a valid recipe on, which is saved as before", async () => {
    const r = await recipe({ name: "Tidy", prompt: "Tidy up spacing", scope: "screen", checks: ["design"] });
    expect(r.status).toBe(200);
    expect(r.json.file).toBe("inspa.config.json");
    expect(JSON.parse(readFileSync(config, "utf8"))).toEqual({
      recipes: [{ name: "Tidy", prompt: "Tidy up spacing", scope: "screen", checks: ["design"] }],
    });
  });

  it.each([[{}], [{ drafts: "nowhere" }], [{ drafts: "Local" }], [{ drafts: 1 }], [{ drafts: null }], [[]], [null], ["local"]])(
    "refuses PUT drafts-location %j with the route's own 400, and keeps the choice",
    async (body) => {
      const before = draftsLocation(root);
      expect(await location(body)).toEqual(refused(DRAFTS_LOCATION_REFUSAL));
      expect(draftsLocation(root)).toBe(before);
    },
  );

  it("judges an empty drafts-location body as {}, and leaves one that is not JSON to the route", async () => {
    expect(await location({ raw: "" })).toEqual(refused(DRAFTS_LOCATION_REFUSAL));
    expect(await location({ raw: "{nope" })).toEqual({ status: 400, json: { error: "Body must be a JSON object" } });
  });

  it("answers a refused body in the router, before the route reads it; a valid one still meets the route's byte limit", async () => {
    // drafts-location reads at most 10,000 bytes. A refused body under the check's 1 MiB cap is now the check's
    // refusal (in the route's words), not the route's 413; a valid body over the route's limit is still its 413.
    const pad = "x".repeat(20_000);
    expect(await location({ drafts: "nowhere", pad })).toEqual(refused(DRAFTS_LOCATION_REFUSAL));
    const big = await location({ drafts: "local", pad });
    expect(big).toEqual({ status: 413, json: { error: "Request body too large" } });
  });

  it("hands a valid choice on, which is saved as before", async () => {
    const r = await location({ drafts: "local" });
    expect(r.status).toBe(200);
    expect(r.json.drafts).toBe("local");
    expect(draftsLocation(root)).toBe("local");
  });
});
