/**
 * A frame's states (show, pin, unpin), the proxy's fixtures (mode, record start and stop) and sample data (generate,
 * regenerate) are checked by the router's command check (#12). Their routes parse with the same schemas, so a body
 * the check refuses gets the route's own reply (SAME_SCHEMA_REFUSALS), answered before the route runs. Every reply is
 * compared with the same routes with nothing in front.
 */
import { mkdtempSync, rmSync } from "node:fs";
import {
  createServer,
  request,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CHECKED_WRITES,
  EMPTY_AS_OBJECT,
  ROUTE_REFUSALS,
} from "./command-check.js";
import { createDataApi } from "./data-api.js";
import { createEventBus } from "./event-bus.js";
import { createFixturesApi } from "./fixtures-api.js";
import { createFrameStatesApi } from "./frame-states-api.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(
  new URL("../test/fixtures/fake-ui/", import.meta.url),
);

type Api = (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;

/** The three routes as index.ts mounts them, no proxy (fixtures answer 409) and no agent (data answers its own). */
function routes(root: string): Api {
  const states = createFrameStatesApi({ root, events: createEventBus() });
  const fixtures = createFixturesApi({ root, control: () => null });
  const data = createDataApi({ root, agent: () => null });
  return async (req, res) =>
    (await states(req, res)) ||
    (await data(req, res)) ||
    (await fixtures(req, res));
}

let dir: string;
let server: InspaServer;
let bare: Server;
let barePort: number;
/** How many requests reached the routes behind the check. */
let reached = 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-checked-same-schema-"));
  const behind = routes(dir);
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:9/",
    port: 0,
    projectRoot: dir,
    fileWatch: false,
    api: async (req, res) => {
      const answered = await behind(req, res);
      if (answered) reached += 1;
      return answered;
    },
  });
  const own = routes(dir);
  bare = createServer((req, res) => {
    void own(req, res).then((answered) => {
      if (!answered) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => bare.listen(0, "127.0.0.1", r));
  barePort = (bare.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((r) => bare.close(() => r()));
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

type Reply = { status: number; json: unknown };

function send(port: number, path: string, body: string): Promise<Reply> {
  return new Promise((ok, fail) => {
    const headers = {
      host: `127.0.0.1:${port}`,
      "content-type": "application/json",
      "x-inspa-token": server.token,
    };
    const req = request(
      { host: "127.0.0.1", port, method: "POST", path, headers },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () =>
          ok({
            status: res.statusCode ?? 0,
            json: JSON.parse(text) as unknown,
          }),
        );
      },
    );
    req.on("error", fail);
    req.end(body);
  });
}

const routed = (path: string, body: string) => send(server.port, path, body);
const own = (path: string, body: string) => send(barePort, path, body);

const withoutRunId = (reply: Reply): Reply => {
  if (!reply.json || typeof reply.json !== "object" || !("runId" in reply.json))
    return reply;
  const { runId, ...rest } = reply.json as { runId: unknown };
  expect(String(runId)).toMatch(/^data-/);
  return { ...reply, json: rest };
};

/** Built at run time so no literal in the source looks like something sent. */
const marker = ["never", "echoed", String(Date.now())].join("-");

const SHOW = "/api/frames/states/show";
const PIN = "/api/frames/states/pin";
const UNPIN = "/api/frames/states/unpin";
const MODE = "/api/fixtures/mode";
const START = "/api/fixtures/record/start";
const STOP = "/api/fixtures/record/stop";
const GENERATE = "/api/data/generate";
const REGENERATE = "/api/data/regenerate";

const NAMES = [
  "frames.state.show",
  "frames.state.pin",
  "frames.state.unpin",
  "fixtures.mode",
  "fixtures.record.start",
  "fixtures.record.stop",
  "fixtures.data.generate",
  "fixtures.data.regenerate",
];

describe("a frame's states, the proxy's fixtures and sample data are checked by the router (#12)", () => {
  it("are on the checked writes, each with the route's own refusal", () => {
    for (const name of NAMES) {
      expect(CHECKED_WRITES.has(name)).toBe(true);
      expect(ROUTE_REFUSALS.has(name)).toBe(true);
    }
    // data-api.ts reads an empty body as `{}`; the other two refuse it with their own JSON error.
    expect(NAMES.filter((name) => EMPTY_AS_OBJECT.has(name))).toEqual([
      "fixtures.data.generate",
      "fixtures.data.regenerate",
    ]);
  });

  it.each([
    ["frames.state.show", SHOW, {}],
    ["frames.state.show", SHOW, { frameId: "f1" }],
    ["frames.state.show", SHOW, { frameId: 5, stateId: marker }],
    ["frames.state.show", SHOW, null],
    ["frames.state.pin", PIN, { frameId: "f1", name: marker }],
    ["frames.state.pin", PIN, [marker]],
    ["frames.state.unpin", UNPIN, { stateId: marker }],
    ["fixtures.mode", MODE, {}],
    ["fixtures.mode", MODE, null],
    ["fixtures.mode", MODE, { mode: marker }],
    ["fixtures.mode", MODE, { mode: "replay", name: `../${marker}` }],
    ["fixtures.record.start", START, { name: `../${marker}` }],
    ["fixtures.record.start", START, "default"],
    ["fixtures.record.stop", STOP, 5],
    ["fixtures.data.generate", GENERATE, { endpoints: marker }],
    ["fixtures.data.generate", GENERATE, { mode: marker }],
    ["fixtures.data.generate", GENERATE, null],
    ["fixtures.data.regenerate", REGENERATE, {}],
    ["fixtures.data.regenerate", REGENERATE, { keys: [5] }],
  ])(
    "%s: a body its schema refuses gets the route's own reply, from the check: %j",
    async (name, path, body) => {
      const text = JSON.stringify(body);
      const before = reached;
      const checked = await routed(path, text);
      expect(reached).toBe(before);
      expect(checked).toEqual(await own(path, text));
      expect(checked.status).toBe(400);
      expect(checked.json).toMatchObject({
        ok: false,
        reason: "invalid-request",
      });
      expect(String((checked.json as { error: unknown }).error)).toMatch(
        new RegExp(`^${name.replace(/\./g, "\\.")}: `),
      );
      expect(JSON.stringify(checked.json)).not.toContain(marker);
    },
  );

  it.each([
    [
      "an unknown frame to show",
      SHOW,
      JSON.stringify({ frameId: "f1", stateId: "live" }),
    ],
    [
      "an unknown frame to pin",
      PIN,
      JSON.stringify({
        frameId: "f1",
        name: "Open",
        recipe: {
          route: "/",
          state: null,
          steps: [{ action: "key", key: "Tab", target: null }],
        },
      }),
    ],
    [
      "an unknown frame to unpin",
      UNPIN,
      JSON.stringify({ frameId: "f1", stateId: "live" }),
    ],
    ["a mode with no proxy", MODE, JSON.stringify({ mode: "replay" })],
    ["a recording with no proxy", START, JSON.stringify({})],
    [
      "a JSON null to start recording (the route reads it as {})",
      START,
      "null",
    ],
    [
      "an array to start recording (the route gives it this run's name)",
      START,
      "[]",
    ],
    ["a JSON null to stop recording", STOP, "null"],
    ["sample data with no agent", GENERATE, JSON.stringify({})],
    ["sample data from an empty body", GENERATE, ""],
  ])(
    "%s passes the check and gets the route's reply",
    async (_label, path, body) => {
      const before = reached;
      const checked = await routed(path, body);
      expect(reached).toBe(before + 1);
      // A sample-data run is numbered by its own daemon: compare the rest.
      expect(withoutRunId(checked)).toEqual(
        withoutRunId(await own(path, body)),
      );
    },
  );

  it("an empty or not-JSON body to the states and fixtures routes is still theirs to answer", async () => {
    for (const path of [SHOW, PIN, MODE, START]) {
      for (const body of ["", "{nope"]) {
        const before = reached;
        const checked = await routed(path, body);
        expect(reached).toBe(before + 1);
        expect(checked).toEqual(await own(path, body));
        expect(checked.status).toBe(400);
      }
    }
  });

  it("each route's own limit still answers a body over it", async () => {
    const big = JSON.stringify({ mode: "replay", pad: "x".repeat(5 * 1024) });
    const checked = await routed(MODE, big);
    expect(checked).toEqual(await own(MODE, big));
    expect(checked.status).toBe(413);
  });
});
