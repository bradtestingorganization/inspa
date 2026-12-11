/**
 * The agent edit's write (`POST /api/edit`, `edit.run`) is checked by the router's command check (#12): its body is read
 * up to the route's own limit (CHECKED_BODY_LIMITS, MAX_EDIT_BODY, for a prompt's reference images), and a body the route
 * refuses is refused in the route's words (EDIT_RUN_REFUSALS, edit-routes/request.ts `parseEditBody`, the reader the
 * route itself runs), so no reply names a sent prop (#1572), and every other body is the route's to answer. Every reply
 * is compared with the bare route's, with nothing in front. No body here reaches the agent: the ones both sides take
 * name a file that does not exist, so the job's context build fails first.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FakeAgent } from "@inspa/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CHECKED_BODY_LIMITS,
  CHECKED_WRITES,
  EMPTY_AS_OBJECT,
  MAX_CHECKED_BODY,
  ROUTE_REFUSALS,
} from "./command-check.js";
import { createEditApi } from "./edit-api.js";
import {
  EDIT_BODY_NOT_JSON,
  EDIT_BODY_NOT_OBJECT,
  EDIT_RUN_REFUSALS,
} from "./edit-routes/request.js";
import { MAX_EDIT_BODY } from "./edit-routes/shared.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(
  new URL("../test/fixtures/fake-ui/", import.meta.url),
);
const PATH = "/api/edit";
/** A selection no file holds: a body both sides take fails at the job's context build, before the agent is called. */
const NOWHERE = "src/Missing.tsx:3:5";

let root: string;
let server: InspaServer;
let bare: Server;
let barePort: number;
const prevAgent = process.env.INSPA_AGENT;

beforeAll(async () => {
  process.env.INSPA_AGENT = "fake";
  root = mkdtempSync(join(tmpdir(), "inspa-checked-edit-run-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  writeFileSync(join(root, "README.md"), "hi\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:9/",
    port: 0,
    projectRoot: root,
    edit: { root, agent: () => new FakeAgent() },
  });
  // The same route with nothing in front: what it answers on its own.
  const handle = createEditApi({ root, agent: () => new FakeAgent() });
  bare = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!handle(req, res, url.pathname)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => bare.listen(0, "127.0.0.1", r));
  barePort = (bare.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((r) => bare.close(() => r()));
  await server.close();
  rmSync(root, { recursive: true, force: true });
  if (prevAgent === undefined) delete process.env.INSPA_AGENT;
  else process.env.INSPA_AGENT = prevAgent;
});

type Reply = { status: number; json: Record<string, unknown> };

function send(port: number, body: string): Promise<Reply> {
  return new Promise((ok, fail) => {
    const headers = {
      host: `127.0.0.1:${port}`,
      "content-type": "application/json",
      "x-inspa-token": server.token,
    };
    const req = request(
      { host: "127.0.0.1", port, method: "POST", path: PATH, headers },
      (res) => {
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
            // Reject rather than throw inside 'end', so a non-JSON reply fails the test instead of hanging it.
            fail(
              new Error(`${res.statusCode}: not JSON: ${text.slice(0, 200)}`),
            );
          }
        });
      },
    );
    req.on("error", fail);
    req.end(body);
  });
}

/** Send `body` as JSON; `{ raw }` sends that text as it is. */
const text = (body: unknown) =>
  body && typeof body === "object" && "raw" in body
    ? String(body.raw)
    : JSON.stringify(body);
const routed = (body: unknown) => send(server.port, text(body));
const own = (body: unknown) => send(barePort, text(body));

const key = ["sentinel", "prop", "e5"].join("-");
const value = ["sentinel", "value", "e5"].join("-");
const sel = { src: NOWHERE };
/** The route's own answer to a selection no file holds: the job starts, and its context build fails before the agent. */
const MISSING = /Source file not found: src\/Missing\.tsx/;
/** A reply without what differs per job (its id and thread entry), for comparing a started job's two replies. */
const settled = ({
  status,
  json: { jobId: _job, thread: _thread, ...json },
}: Reply) => ({ status, json });
const png = (bytes: number) => ({
  mediaType: "image/png",
  data: Buffer.alloc(bytes, 1).toString("base64"),
});

describe("The agent edit is checked by the router, at the route's own limit and in its words (#12)", () => {
  it("lists the write as checked, read up to the route's limit, with the route's refusal; an empty body is not {}", () => {
    expect(CHECKED_WRITES.has("edit.run")).toBe(true);
    expect(ROUTE_REFUSALS.get("edit.run")).toBe(
      EDIT_RUN_REFUSALS.get("edit.run"),
    );
    expect(EMPTY_AS_OBJECT.has("edit.run")).toBe(false);
    expect(CHECKED_BODY_LIMITS.get("edit.run")).toBe(MAX_EDIT_BODY);
    expect(MAX_EDIT_BODY).toBeGreaterThan(MAX_CHECKED_BODY);
  });

  it.each([
    [{}, "selection is required"],
    [{ prompt: "make it blue" }, "selection is required"],
    [{ selection: "x", prompt: "make it blue" }, "selection is required"],
    [{ selection: {}, prompt: "make it blue" }, "selection.src is required"],
    [
      { selection: { src: "  " }, prompt: "make it blue" },
      "selection.src is required",
    ],
    [
      { selection: { src: 7 }, prompt: "make it blue" },
      "selection.src is required",
    ],
    [{ selection: sel }, "prompt is required"],
    [{ selection: sel, prompt: "   " }, "prompt is required"],
    [{ selection: sel, prompt: 5 }, "prompt is required"],
    [
      { selection: { ...sel, also: "x" }, prompt: "p" },
      "selection.also must be an array",
    ],
    [
      { selection: { ...sel, also: [{}] }, prompt: "p" },
      "selection.also[].src is required",
    ],
    [{ selection: sel, prompt: "p", images: "x" }, "images must be an array"],
    [
      { selection: sel, prompt: "p", fromHeldStep: "not a run" },
      "fromHeldStep must be the id of the failed run whose step was held back",
    ],
    [
      { selection: sel, prompt: "p", target: { kind: "nope" } },
      'target.kind must be "open"',
    ],
    [{ target: { kind: "open" } }, "prompt is required"],
    [[], "selection is required"],
    [null, EDIT_BODY_NOT_OBJECT],
    [7, EDIT_BODY_NOT_OBJECT],
    ["edit", EDIT_BODY_NOT_OBJECT],
  ])(
    "refuses %j as the route does: 400 with its sentence",
    async (body, error) => {
      const reply = await routed(body);
      expect(reply).toEqual({
        status: 400,
        json: { ok: false, error, reason: "invalid-request" },
      });
      expect(reply).toEqual(await own(body));
    },
  );

  it("never quotes a sent prop name or value back (#1572)", async () => {
    for (const body of [
      { selection: { ...sel, props: { [key]: value } } },
      { selection: { ...sel, [key]: value }, prompt: 7 },
      { selection: { src: 7, props: { [key]: value } }, prompt: "p" },
    ]) {
      const reply = await routed(body);
      expect(reply.status).toBe(400);
      expect(JSON.stringify(reply.json)).not.toContain(key);
      expect(JSON.stringify(reply.json)).not.toContain(value);
      expect(reply).toEqual(await own(body));
    }
  });

  it("leaves an empty body and one that is not JSON to the route", async () => {
    for (const raw of ["", "   ", "{nope"]) {
      const reply = await routed({ raw });
      expect(reply, raw).toEqual({
        status: 400,
        json: {
          ok: false,
          error: EDIT_BODY_NOT_JSON,
          reason: "invalid-request",
        },
      });
      expect(reply).toEqual(await own({ raw }));
    }
  });

  it("hands on what the schema refuses but the route takes, and a valid body, for the route to answer", async () => {
    const bodies = [
      // Valid for the schema and the route: the route's own selection check answers.
      { selection: sel, prompt: "make it blue" },
      // A `route` that is no same-origin path: the schema refuses it, the route drops it.
      {
        selection: sel,
        prompt: "make it blue",
        route: "https://elsewhere.example/x",
      },
      // The overlay's extra selection fields: the route keeps only what the edit uses.
      {
        selection: {
          ...sel,
          rect: { x: 1 },
          text: "Invoices",
          label: "h1",
          [key]: value,
        },
        prompt: "make it blue",
      },
    ];
    for (const body of bodies) {
      const reply = await routed(body);
      expect(reply.json.ok, JSON.stringify(body)).toBe(false);
      expect(String(reply.json.error)).toMatch(MISSING);
      expect(String(reply.json.error)).not.toMatch(/invalid request:/);
      expect(String(reply.json.error)).not.toContain(key);
      expect(settled(reply)).toEqual(settled(await own(body)));
    }
  });

  it("reads a prompt's reference images well past the check's usual 1 MiB, up to the route's own limit", async () => {
    // 1.5 MB of image: past the check's cap, under the route's, so the route reads all of it and judges the rest.
    const noPrompt = { selection: sel, images: [png(1_500_000)] };
    expect(text(noPrompt).length).toBeGreaterThan(MAX_CHECKED_BODY);
    const refused = await routed(noPrompt);
    expect(refused).toEqual({
      status: 400,
      json: {
        ok: false,
        error: "prompt is required",
        reason: "invalid-request",
      },
    });
    expect(refused).toEqual(await own(noPrompt));
    const taken = {
      selection: sel,
      prompt: "match this",
      images: [png(1_500_000)],
    };
    const reply = await routed(taken);
    expect(String(reply.json.error)).toMatch(MISSING);
    expect(String(reply.json.error)).not.toMatch(/invalid request:|too large/);
    expect(settled(reply)).toEqual(settled(await own(taken)));
  });

  it("over the route's limit, gives the route's too-large refusal", async () => {
    const over = await routed({ raw: " ".repeat(MAX_EDIT_BODY + 1) });
    expect(over.status).toBe(400);
    expect(over.json).toMatchObject({
      ok: false,
      error: "Request body is too large",
    });
  });
});
