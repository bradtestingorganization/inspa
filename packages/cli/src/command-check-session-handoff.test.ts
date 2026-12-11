/**
 * Hand off the design session (`POST /api/session/handoff`, `handoff.session`) is checked by the router's command check
 * (#12): a body the route refuses is refused in the route's words (SESSION_HANDOFF_REFUSALS, the rules the route
 * itself runs), and every other body is the route's to answer. Every reply is compared with the bare route's, with
 * nothing in front, on a session that has steps. No body here gets as far as building a branch.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as core from "@inspa/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVariantsApi, type VariantsApi } from "./api.js";
import { CHECKED_BODY_LIMITS, CHECKED_WRITES, EMPTY_AS_OBJECT, ROUTE_REFUSALS } from "./command-check.js";
import { startInspaServer, type InspaServer } from "./server.js";
import {
  SESSION_HANDOFF_BAD_COMMIT_PER_STEP,
  SESSION_HANDOFF_BAD_PUSH,
  SESSION_HANDOFF_BAD_EXCLUDE,
  SESSION_HANDOFF_BAD_EXCLUDE_NOTES,
  SESSION_HANDOFF_BAD_FLOW_REPORTS,
  SESSION_HANDOFF_BAD_NOTES,
  SESSION_HANDOFF_BAD_PROTOTYPES,
  SESSION_HANDOFF_BODY_MAX,
} from "./session-handoff-body.js";
import { createSessionState, type SessionState } from "./session-state.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const FIXTURE = fileURLToPath(new URL("../../core/test/fixtures/basic", import.meta.url));
const PATH = "/api/session/handoff";
const NO_HANDOFF = "no handoff in this test";

let dir: string;
let state: SessionState;
let server: InspaServer;
let bare: Server;
let barePort: number;
let routedApi: VariantsApi;
let bareApi: VariantsApi;

/** A variants API on the shared session, with no "before" preview and a hand-off that must never run. */
function variantsApi(root: string): VariantsApi {
  return createVariantsApi({
    root,
    beforeUrl: "http://127.0.0.1:9/",
    measureBundle: false,
    session: state,
    basePreview: () => Promise.reject(new Error("no preview in this test")),
    sessionHandoff: () => Promise.reject(new Error(NO_HANDOFF)),
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-checked-session-handoff-"));
  const root = join(dir, "repo");
  cpSync(FIXTURE, root, { recursive: true });
  writeFileSync(join(root, ".gitignore"), ".inspa/\n");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  // One step, so the route gets past its 409 "no steps yet" and reads the body.
  state = createSessionState(root, { resume: false });
  const session = await state.ensure();
  writeFileSync(join(root, "src/App.tsx"), "export const App = () => <h1>One</h1>;\n");
  await core.checkpoint(session, {
    kind: "prompt",
    prompt: "make the title one",
    src: "src/App.tsx:1",
    component: "App",
  });

  routedApi = variantsApi(root);
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:9/",
    port: 0,
    projectRoot: root,
    api: (req, res) => routedApi.handle(req, res),
  });
  // The same route with nothing in front: what it answers on its own.
  bareApi = variantsApi(root);
  bare = createServer((req, res) => {
    void bareApi.handle(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => bare.listen(0, "127.0.0.1", r));
  barePort = (bare.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((r) => bare.close(() => r()));
  await server.close();
  await routedApi.close();
  await bareApi.close();
  rmSync(dir, { recursive: true, force: true });
});

type Reply = { status: number; json: Record<string, unknown> };

function send(port: number, body: string): Promise<Reply> {
  return new Promise((ok, fail) => {
    const headers = {
      host: `127.0.0.1:${port}`,
      "content-type": "application/json",
      "x-inspa-token": server.token,
    };
    const req = request({ host: "127.0.0.1", port, method: "POST", path: PATH, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        try {
          ok({
            status: res.statusCode ?? 0,
            json: JSON.parse(text) as Record<string, unknown>,
          });
        } catch {
          fail(new Error(`not JSON (${res.statusCode}): ${text.slice(0, 200)}`));
        }
      });
    });
    req.on("error", fail);
    req.end(body);
  });
}

/** Send `body` as JSON; `{ raw }` sends that text as it is. */
const text = (body: unknown) => (body && typeof body === "object" && "raw" in body ? String(body.raw) : JSON.stringify(body));
const routed = (body: unknown) => send(server.port, text(body));
const own = (body: unknown) => send(barePort, text(body));

const row = {
  step: "Pay",
  live: "shown",
  loading: "shown",
  empty: "missing",
  error: "n/a",
};
const report = { name: "Checkout", summary: { steps: 1 }, rows: [row] };

describe("Hand off the design session is checked by the router, in the route's words (#12)", () => {
  it("lists the write as checked, with the route's refusal, an empty body as {} and the route's own limit", () => {
    expect(CHECKED_WRITES.has("handoff.session")).toBe(true);
    expect(ROUTE_REFUSALS.has("handoff.session")).toBe(true);
    expect(EMPTY_AS_OBJECT.has("handoff.session")).toBe(true);
    expect(CHECKED_BODY_LIMITS.get("handoff.session")).toBe(SESSION_HANDOFF_BODY_MAX);
  });

  it.each([
    ["an exclude that is no list", { exclude: "1" }, SESSION_HANDOFF_BAD_EXCLUDE],
    ["an exclude with step 0", { exclude: [0] }, SESSION_HANDOFF_BAD_EXCLUDE],
    ["an exclude with a fraction", { exclude: [1.5] }, SESSION_HANDOFF_BAD_EXCLUDE],
    ["a commitPerStep string", { commitPerStep: "yes" }, SESSION_HANDOFF_BAD_COMMIT_PER_STEP],
    ["a null commitPerStep", { commitPerStep: null }, SESSION_HANDOFF_BAD_COMMIT_PER_STEP],
    ["a push string (#1067)", { push: "yes" }, SESSION_HANDOFF_BAD_PUSH],
    ["a number note", { notes: 5 }, SESSION_HANDOFF_BAD_NOTES],
    ["flow reports that are no list", { flowReports: {} }, SESSION_HANDOFF_BAD_FLOW_REPORTS],
    ["a flow report without rows", { flowReports: [{ name: "Checkout" }] }, SESSION_HANDOFF_BAD_FLOW_REPORTS],
    ["a flow row without a step", { flowReports: [{ ...report, rows: [{ live: "shown" }] }] }, SESSION_HANDOFF_BAD_FLOW_REPORTS],
    ["prototypes that are no list", { prototypes: "billing" }, SESSION_HANDOFF_BAD_PROTOTYPES],
    ["null prototypes", { prototypes: null }, SESSION_HANDOFF_BAD_PROTOTYPES],
    ["a prototype without a route", { prototypes: [{ slug: "b", file: "src/pages/Billing.tsx" }] }, SESSION_HANDOFF_BAD_PROTOTYPES],
    ["excluded note ids that are numbers", { excludeNotes: [1] }, SESSION_HANDOFF_BAD_EXCLUDE_NOTES],
    ["an unknown step and a bad note", { exclude: [99], notes: 5 }, SESSION_HANDOFF_BAD_NOTES],
    ["a bad exclude before a bad note", { exclude: "x", notes: 5 }, SESSION_HANDOFF_BAD_EXCLUDE],
  ])("refuses %s with the route's 400", async (_name, body, error) => {
    const [a, b] = await Promise.all([routed(body), own(body)]);
    expect(a).toEqual({ status: 400, json: { error } });
    expect(a).toEqual(b);
  });

  it.each([
    ["an empty body", { raw: "" }],
    ["a whitespace body", { raw: "  \n" }],
    [
      "every field, well formed",
      {
        exclude: [],
        notes: "Reads better",
        excludeNotes: [],
        commitPerStep: true,
        push: true,
        flowReports: [report],
      },
    ],
    ["a null note the schema refuses", { notes: null }],
    ["a report summary the schema refuses", { flowReports: [{ ...report, summary: null }] }],
    ["a flow cell the schema takes and the route refuses", { flowReports: [{ ...report, rows: [{ ...row, live: "maybe" }] }] }],
    ["an unknown step", { exclude: [99] }],
    [
      "a prototype path the route refuses, with a bad note id",
      {
        prototypes: [{ slug: "b", file: "../Billing.tsx", route: "/billing" }],
        excludeNotes: [1],
      },
    ],
    ["a body that is a list", { raw: "[1]" }],
    ["a JSON null", { raw: "null" }],
    ["no JSON", { raw: "not json" }],
  ])("hands %s on to the route, with the same reply", async (_name, body) => {
    const [a, b] = await Promise.all([routed(body), own(body)]);
    expect(a).toEqual(b);
  });

  it("lets a body the route takes reach the hand-off, and a prototype refusal is the route's own words", async () => {
    expect(await routed({ notes: null })).toEqual({
      status: 500,
      json: { error: NO_HANDOFF },
    });
    const quoted = await routed({
      prototypes: [{ slug: "b", file: "../Billing.tsx", route: "/billing" }],
      excludeNotes: [1],
    });
    expect(quoted.status).toBe(400);
    expect(String(quoted.json.error)).toContain("isn't a page file path");
  });

  it("refuses before the route looks at the session: a bad body gets the 400 where the bare route says 501", async () => {
    const noSession = createVariantsApi({
      root: dir,
      beforeUrl: "http://127.0.0.1:9/",
      measureBundle: false,
    });
    const front = await startInspaServer({
      uiDir: fakeUi,
      appUrl: "http://127.0.0.1:9/",
      port: 0,
      projectRoot: join(dir, "repo"),
      api: (req, res) => noSession.handle(req, res),
    });
    try {
      const sendFront = (body: unknown) =>
        new Promise<Reply>((ok, fail) => {
          const headers = {
            host: `127.0.0.1:${front.port}`,
            "content-type": "application/json",
            "x-inspa-token": front.token,
          };
          const req = request(
            {
              host: "127.0.0.1",
              port: front.port,
              method: "POST",
              path: PATH,
              headers,
            },
            (res) => {
              let t = "";
              res.setEncoding("utf8");
              res.on("data", (c) => (t += c));
              res.on("end", () =>
                ok({
                  status: res.statusCode ?? 0,
                  json: JSON.parse(t) as Record<string, unknown>,
                }),
              );
            },
          );
          req.on("error", fail);
          req.end(JSON.stringify(body));
        });
      expect(await sendFront({ notes: 5 })).toEqual({
        status: 400,
        json: { error: SESSION_HANDOFF_BAD_NOTES },
      });
      expect((await sendFront({ notes: "fine" })).status).toBe(501);
    } finally {
      await front.close();
      await noSession.close();
    }
  });

  it("leaves a body over the route's limit to the route's 413", async () => {
    const body = {
      raw: JSON.stringify({
        notes: 5,
        pad: "x".repeat(SESSION_HANDOFF_BODY_MAX),
      }),
    };
    const [a, b] = await Promise.all([routed(body), own(body)]);
    expect(a.status).toBe(413);
    expect(a).toEqual(b);
  });
});
