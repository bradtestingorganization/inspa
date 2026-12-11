/**
 * Picking a screen draft's take (`POST /api/prototypes/pick`, `edit.pickPrototypeTake`, #138) is checked by the
 * router's command check (#12): a body the route refuses is refused in the route's words (PICK_TAKE_REFUSALS,
 * pick-take-body.ts, the reader the route itself runs), so no reply names a sent `rejected` key (#1572), and every other
 * body is the route's to answer. Every reply is compared with the bare route's, with nothing in front.
 */
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CHECKED_BODY_LIMITS,
  CHECKED_WRITES,
  EMPTY_AS_OBJECT,
  MAX_CHECKED_BODY,
  ROUTE_REFUSALS,
} from "./command-check.js";
import { MAX_BODY } from "./edit-routes/shared.js";
import { PICK_TAKE_BODY_NOT_OBJECT } from "./pick-take-body.js";
import { createProposalsApi } from "./proposals-api.js";
import { recordPrototypeAsk } from "./prototypes.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(
  new URL("../test/fixtures/fake-ui/", import.meta.url),
);
const PATH = "/api/prototypes/pick";
const SLUG = "welcome";

let root: string;
let server: InspaServer;
let bare: Server;
let barePort: number;
const intentFile = () => join(root, "inspa", "drafts", SLUG, "intent.md");
let intentBefore: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "inspa-checked-pick-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  const dir = join(root, "inspa", "drafts", SLUG);
  mkdirSync(dir, { recursive: true });
  for (const l of ["A", "B"])
    writeFileSync(
      join(dir, `${l}.tsx`),
      `export default function Take${l}() { return <main>${l}</main>; }\n`,
    );
  recordPrototypeAsk(root, SLUG, { prompt: "A welcome screen" });
  recordPrototypeAsk(root, SLUG, { prompt: "A welcome screen", takes: ["B"] });
  writeFileSync(join(root, "README.md"), "x\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  intentBefore = readFileSync(intentFile(), "utf8");
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:9/",
    port: 0,
    projectRoot: root,
    edit: { root },
  });
  // The same route with nothing in front: what it answers on its own.
  const handle = createProposalsApi({ root });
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

const key = ["sentinel", "key", "q7"].join("-");
const value = ["sentinel", "value", "q7"].join("-");
const REJECTED = "rejected must map take letters to reasons";
/** A slug no draft has, so a body both sides take ends at the route's 422 `not-found` and nothing is written. */
const ok = { slug: "no-such-screen", take: "A" };

describe("Picking a take is checked by the router, in the route's words (#12)", () => {
  it("lists the write as checked, with the route's refusal; an empty body is not {}, and the usual limit", () => {
    expect(CHECKED_WRITES.has("edit.pickPrototypeTake")).toBe(true);
    expect(ROUTE_REFUSALS.has("edit.pickPrototypeTake")).toBe(true);
    expect(EMPTY_AS_OBJECT.has("edit.pickPrototypeTake")).toBe(false);
    expect(CHECKED_BODY_LIMITS.has("edit.pickPrototypeTake")).toBe(false);
    expect(MAX_BODY).toBe(MAX_CHECKED_BODY);
  });

  it.each([
    ["a JSON null", { raw: "null" }, PICK_TAKE_BODY_NOT_OBJECT],
    ["a number", { raw: "5" }, PICK_TAKE_BODY_NOT_OBJECT],
    ["a string", { raw: '"x"' }, PICK_TAKE_BODY_NOT_OBJECT],
    ["a list", { raw: "[1]" }, PICK_TAKE_BODY_NOT_OBJECT],
    ["a number why", { ...ok, why: 5 }, "why must be a string"],
    ["a null why", { ...ok, why: null }, "why must be a string"],
    ["rejected as a list", { ...ok, rejected: ["x"] }, REJECTED],
    ["rejected as null", { ...ok, rejected: null }, REJECTED],
    [
      "a rejected key that is no letter",
      { ...ok, rejected: { [key]: "x" } },
      REJECTED,
    ],
    [
      "a rejected reason that is no string",
      { ...ok, rejected: { B: { [value]: 1 } } },
      REJECTED,
    ],
    [
      "criteria as a string",
      { ...ok, criteria: "x" },
      "criteria must be a list of at most 12 words or phrases",
    ],
    [
      "13 criteria",
      { ...ok, criteria: Array.from({ length: 13 }, () => "x") },
      "criteria must be a list of at most 12 words or phrases",
    ],
    [
      "a criterion that is no string",
      { ...ok, criteria: [5] },
      "criteria must be a list of at most 12 words or phrases",
    ],
    [
      "votes as an object",
      { ...ok, votes: {} },
      "votes must be a list of at most 100 votes",
    ],
    [
      "a vote without a letter",
      { ...ok, votes: [{ who: "Maya" }] },
      "each vote needs the take letter it went to",
    ],
    [
      "a vote for a lowercase letter",
      { ...ok, votes: [{ letter: "b" }] },
      "each vote needs the take letter it went to",
    ],
    [
      "a vote whose reason is no string",
      { ...ok, votes: [{ letter: "B", reason: 5 }] },
      "a vote's who and reason must be text",
    ],
  ])("refuses %s with the route's 400", async (_name, body, error) => {
    const [a, b] = await Promise.all([routed(body), own(body)]);
    expect(a).toEqual({
      status: 400,
      json: { ok: false, error, reason: "invalid-request" },
    });
    expect(a).toEqual(b);
    // A refusal never names a sent key or value (#1572).
    expect(JSON.stringify(a.json)).not.toContain(key);
    expect(JSON.stringify(a.json)).not.toContain(value);
    expect(readFileSync(intentFile(), "utf8")).toBe(intentBefore);
  });

  it.each([
    ["a body the route takes, for a screen there is none of", ok],
    ["no slug", { take: "A" }],
    ["an empty slug", { slug: "", take: "A" }],
    ["a number slug", { slug: 5, take: "A" }],
    ["no take", { slug: SLUG }],
    ["a lowercase take", { slug: SLUG, take: "b" }],
    ["a take of two letters", { slug: SLUG, take: "AB" }],
    ["a take this screen has none of", { slug: SLUG, take: "Q" }],
    ["no JSON", { raw: "not json" }],
    ["an empty body", { raw: "" }],
    ["a whitespace body", { raw: "  \n" }],
  ])("hands %s on to the route, with the same reply", async (_name, body) => {
    const [a, b] = await Promise.all([routed(body), own(body)]);
    expect(a).toEqual(b);
    expect(a.status).not.toBe(200);
    expect(readFileSync(intentFile(), "utf8")).toBe(intentBefore);
  });

  it("hands a valid pick to the route, which writes it", async () => {
    const r = await routed({
      slug: SLUG,
      take: "B",
      why: "clearer",
      rejected: { A: "busy" },
      criteria: ["clarity"],
      votes: [{ letter: "B", who: "Maya" }],
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      ok: true,
      slug: SLUG,
      take: "B",
      takes: ["A", "B"],
    });
    expect(readFileSync(intentFile(), "utf8")).toMatch(/status: picked B/);
  });
});
