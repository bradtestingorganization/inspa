/**
 * Empty bodies on the checked writes (#12 item 2), through the real server: the check judges an empty body as what
 * its handler reads it as. The handlers on EMPTY_AS_OBJECT read it as `{}`, so the check judges `{}`; the ones on
 * HANDLER_DEFAULT below read it as a default request themselves and answer it; every other checked write's handler
 * refuses an empty body with its own 400, which this test also pins, so the lists cannot drift from the handlers
 * without a failure here.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { COMMANDS } from "@inspa/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_WRITES, EMPTY_AS_OBJECT, ROUTE_REFUSALS } from "./command-check.js";
import { createDataApi } from "./data-api.js";
import { createEventBus } from "./event-bus.js";
import { createFixturesApi } from "./fixtures-api.js";
import { createFrameStatesApi } from "./frame-states-api.js";
import { BAD_JSON_MESSAGE } from "./http.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
let dir: string;
let server: InspaServer;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-empty-body-"));
  const states = createFrameStatesApi({ root: dir, events: createEventBus() });
  const fixtures = createFixturesApi({ root: dir, control: () => null });
  const data = createDataApi({ root: dir, agent: () => null });
  writeFileSync(join(dir, "tokens.css"), ":root { --brand: #123456; }\n");
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:9/",
    port: 0,
    projectRoot: dir,
    edit: { root: dir },
    // A frame's states, the proxy's fixtures and sample data, as index.ts mounts them (no proxy, no agent).
    api: async (req, res) => (await states(req, res)) || (await data(req, res)) || (await fixtures(req, res)),
  });
});

afterAll(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

function send(method: string, path: string, body: string): Promise<{ status: number; body: string }> {
  return new Promise((ok, fail) => {
    const headers = {
      host: `127.0.0.1:${server.port}`,
      "content-type": "application/json",
      "x-inspa-token": server.token,
    };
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

/** The words a handler's own empty-body refusal uses: http.ts's, or the project routes' "Body must be a JSON object". */
const HANDLER_BAD_JSON = [BAD_JSON_MESSAGE, "Body must be a JSON object"];

/**
 * Checked writes this server does not mount: the frame-status route is wired by index.ts's daemon, not by
 * startInspaServer. Its handler (frame-status-api.ts) reads its body with readJsonBody and no `empty`, so an empty
 * body is its own 400 there too. The share-link snapshot is mounted through `api` (index.ts), which this server leaves
 * out; its handler (share-snapshot-api.ts) also reads with readJsonBody and no `empty` (command-check-presence.test.ts
 * covers it mounted).
 */
const NOT_MOUNTED: ReadonlySet<string> = new Set(["canvas.frame-status.report", "share.snapshot.publish"]);

/**
 * Checked writes whose handler reads an empty body as a request of its own (explore-drafts-api.ts
 * `parseMakeRealRequest`: `{ to: "draft" }`), so the check leaves it alone and the handler answers it: here 404, as
 * this server has no explore draft of that name.
 */
const HANDLER_DEFAULT: ReadonlySet<string> = new Set(["canvas.makeExploreDraftReal"]);

/**
 * Checked writes whose handler answers the path before it reads the body: an explore pick's `:id` here is no draft's
 * name, so explore-drafts-api.ts answers 404 before it reads the (empty) body.
 */
const PATH_FIRST: ReadonlySet<string> = new Set(["canvas.pickExploreDraft"]);

/**
 * The session writes: index.ts's daemon mounts session-state.ts through `api`, which this server leaves out, so an
 * empty body the check passes as `{}` ends at 404 here. command-check-session.test.ts covers them on a server that
 * mounts them.
 */
const notMountedSession = (name: string) => name.startsWith("session.");

/**
 * Checked writes mounted through `api` (index.ts), which this server leaves out, whose schema takes `{}`: the session
 * hand-off (api.ts). An empty body the check passes as `{}` ends at 404 here; command-check-session-handoff.test.ts
 * covers it mounted.
 */
const NOT_MOUNTED_API: ReadonlySet<string> = new Set(["handoff.session"]);

/** Whether the command's schema refuses `{}`, so the check refuses an empty body on EMPTY_AS_OBJECT. */
const refusesEmpty = (name: string) => !COMMANDS.find((c) => c.name === name)!.request.safeParse({}).success;

describe("an empty body on a checked write is judged as what its handler reads it as (#12 item 2)", () => {
  const writes = COMMANDS.filter((c) => CHECKED_WRITES.has(c.name));

  it.each(writes.map((c) => [c.name, c.method, c.path] as const))("%s (%s %s)", async (name, method, path) => {
    const r = await send(method, path, "");
    const error = (JSON.parse(r.body) as { error?: string }).error ?? "";
    if (EMPTY_AS_OBJECT.has(name) && ROUTE_REFUSALS.has(name) && refusesEmpty(name)) {
      // Read as {} and refused in the route's own words (home-api.ts, mounted by index.ts, not this server).
      expect(r.status).toBe(400);
      expect(JSON.parse(r.body)).toEqual(ROUTE_REFUSALS.get(name)!({})!.body);
    } else if (EMPTY_AS_OBJECT.has(name)) {
      // Read as {}: never the handler's bad-JSON words, and a refusal is the check's, naming the command.
      expect(HANDLER_BAD_JSON).not.toContain(error);
      if (r.status === 400)
        expect(JSON.parse(r.body)).toMatchObject({
          ok: false,
          reason: "invalid-request",
          error: expect.stringMatching(new RegExp(`^${name.replace(".", "\\.")}: invalid request: `)),
        });
      else expect(r.status).toBe(notMountedSession(name) || NOT_MOUNTED_API.has(name) ? 404 : 200);
    } else if (NOT_MOUNTED.has(name)) {
      expect(r.status).toBe(404);
    } else if (HANDLER_DEFAULT.has(name) || PATH_FIRST.has(name)) {
      expect(r.status).toBe(404);
      expect(JSON.parse(r.body)).toMatchObject({
        ok: false,
        reason: "not-found",
      });
    } else {
      // The handler refuses an empty body itself (in its own words), so the check leaves it alone.
      expect(r.status).toBe(400);
      expect(error).not.toMatch(/: invalid request: /);
      expect(error).toMatch(/JSON/);
    }
  });

  it("refuses an empty PUT /api/workspace as a body without screens, and saves an empty PUT /api/settings as {}", async () => {
    const workspace = await send("PUT", "/api/workspace", "  ");
    expect(workspace.status).toBe(400);
    expect(JSON.parse(workspace.body)).toMatchObject({
      ok: false,
      reason: "invalid-request",
      error: expect.stringMatching(/^project\.saveWorkspace: invalid request: "screens"/),
    });
    const settings = await send("PUT", "/api/settings", "");
    expect(settings.status).toBe(200);
    expect(JSON.parse(settings.body)).toHaveProperty("settings");
    const controls = await send("PUT", "/api/controls", "");
    expect(controls.status).toBe(200);
    expect(JSON.parse(controls.body)).toMatchObject({
      scope: "component",
      locks: [],
    });
  });
});
