/**
 * The older Pick and hand off's write (`POST /api/handoff`, `handoff.variant`) is checked by the router's command
 * check (#12): a body whose `id` the route refuses is refused in the route's words (HANDOFF_REFUSALS, the rule the
 * route uses), and every other body is the route's to answer. Every reply is compared with the bare route's, with
 * nothing in front.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createVariantsApi, type VariantsApi } from "./api.js";
import { CHECKED_BODY_LIMITS, CHECKED_WRITES, EMPTY_AS_OBJECT, ROUTE_REFUSALS } from "./command-check.js";
import { HANDOFF_ID_NOT_STRING, HANDOFF_ID_REQUIRED } from "./handoff-body.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const PATH = "/api/handoff";

let root: string;
let server: InspaServer;
let bare: Server;
let barePort: number;

/** A variants API with no live options and a handoff that must never run. */
function variantsApi(): VariantsApi {
  return createVariantsApi({
    root,
    beforeUrl: "http://127.0.0.1:9/",
    measureBundle: false,
    handoff: () => Promise.reject(new Error("no handoff in this test")),
  });
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "inspa-checked-handoff-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  writeFileSync(join(root, "README.md"), "x\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  const routedApi = variantsApi();
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:9/", port: 0, projectRoot: root, api: (req, res) => routedApi.handle(req, res) });
  // The same route with nothing in front: what it answers on its own.
  const bareApi = variantsApi();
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
  rmSync(root, { recursive: true, force: true });
});

type Reply = { status: number; json: Record<string, unknown> };

function send(port: number, body: string): Promise<Reply> {
  return new Promise((ok, fail) => {
    const headers = { host: `127.0.0.1:${port}`, "content-type": "application/json", "x-inspa-token": server.token };
    const req = request({ host: "127.0.0.1", port, method: "POST", path: PATH, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        try {
          ok({ status: res.statusCode ?? 0, json: JSON.parse(text) as Record<string, unknown> });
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

describe("Pick and hand off is checked by the router, in the route's words (#12)", () => {
  it("lists the write as checked, with the route's refusal, an empty body as {} and the usual limit", () => {
    expect(CHECKED_WRITES.has("handoff.variant")).toBe(true);
    expect(ROUTE_REFUSALS.has("handoff.variant")).toBe(true);
    expect(EMPTY_AS_OBJECT.has("handoff.variant")).toBe(true);
    expect(CHECKED_BODY_LIMITS.has("handoff.variant")).toBe(false);
  });

  it.each([
    ["no id", {}, HANDOFF_ID_REQUIRED],
    ["a null id", { id: null }, HANDOFF_ID_REQUIRED],
    ["an empty id", { id: "" }, HANDOFF_ID_REQUIRED],
    ["a number id", { id: 5 }, HANDOFF_ID_NOT_STRING],
    ["a list id", { id: ["a"] }, HANDOFF_ID_NOT_STRING],
    ["an object id with a valid note", { id: { a: 1 }, notes: "B reads best" }, HANDOFF_ID_NOT_STRING],
    ["an empty body", { raw: "" }, HANDOFF_ID_REQUIRED],
    ["a whitespace body", { raw: "  \n" }, HANDOFF_ID_REQUIRED],
  ])("refuses %s with the route's 400", async (_name, body, error) => {
    const [a, b] = await Promise.all([routed(body), own(body)]);
    expect(a).toEqual({ status: 400, json: { error } });
    expect(a).toEqual(b);
  });

  it.each([
    ["an unknown option", { id: "nope" }],
    ["an unknown option with every field", { id: "nope", notes: "n", prompt: "p", selector: "main", beforeUrl: "http://127.0.0.1:9/" }],
    ["a null note the schema refuses", { id: "nope", notes: null }],
    ["a non-string prompt the route refuses after its 404", { id: "nope", prompt: 5 }],
    ["a body that is a list", { raw: "[1]" }],
    ["a JSON null", { raw: "null" }],
    ["no JSON", { raw: "not json" }],
  ])("hands %s on to the route, with the same reply", async (_name, body) => {
    const [a, b] = await Promise.all([routed(body), own(body)]);
    expect(a).toEqual(b);
  });

  it("answers an unknown option with the route's 404", async () => {
    expect(await routed({ id: "nope" })).toEqual({ status: 404, json: { error: `No live variant "nope". Create variants first.` } });
  });
});
