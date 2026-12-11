/**
 * Send to engineers, an HTML/CSS project's hand-off (`POST /api/static/handoff`), is checked by the router's command
 * check (#12): its body is read up to the route's own limit (CHECKED_BODY_LIMITS, STATIC_HANDOFF_BODY_MAX), an empty
 * body is judged as the `{}` the route reads, and a body the schema refuses gets the route's own reply
 * (STATIC_HANDOFF_REFUSALS, the rule the route itself runs). Every reply is compared with the bare route's, with
 * nothing in front. No body here gets as far as building a package or running `gh`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_BODY_LIMITS, CHECKED_WRITES, EMPTY_AS_OBJECT, MAX_CHECKED_BODY, ROUTE_REFUSALS } from "./command-check.js";
import {
  createStaticHandoffRoutes,
  STATIC_HANDOFF_BAD_REPO,
  STATIC_HANDOFF_BODY_MAX,
  STATIC_HANDOFF_NO_TITLE,
  STATIC_HANDOFF_NOT_OBJECT,
  STATIC_HANDOFF_PATH,
} from "./routes/static-handoff.js";
import { startInspaServer, type InspaServer } from "./server.js";
import { createStaticProject } from "./static/project.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));

let tmp: string;
let server: InspaServer;
let bare: Server;
let barePort: number;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), "inspa-checked-static-handoff-"));
  const project = createStaticProject(tmp, "Acme").path;
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:9/",
    port: 0,
    projectRoot: project,
  });
  // The same route with nothing in front: what it answers on its own.
  const route = createStaticHandoffRoutes({ screenshot: null })({
    appUrl: "http://127.0.0.1:9/",
    projectRoot: project,
    editEnabled: true,
  });
  bare = createServer((req, res) => {
    if (!route(req, res, new URL(req.url ?? "/", "http://x").pathname)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => bare.listen(0, "127.0.0.1", r));
  barePort = (bare.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((r) => bare.close(() => r()));
  await server.close();
  rmSync(tmp, { recursive: true, force: true });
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
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: STATIC_HANDOFF_PATH,
        headers,
      },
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
            fail(new Error(`${res.statusCode}: not JSON: ${text.slice(0, 200)}`));
          }
        });
      },
    );
    req.on("error", fail);
    req.end(body);
  });
}

/** Send `body` as JSON; `{ raw }` sends that text as it is. */
const text = (body: unknown) => (body && typeof body === "object" && "raw" in body ? String(body.raw) : JSON.stringify(body));
const routed = (body: unknown) => send(server.port, text(body));
const own = (body: unknown) => send(barePort, text(body));

/** The route's refusal of a valid body when no repository was given or saved: it got past every check. */
const WHICH_REPO = /^Which repository do your engineers work in\?/;

describe("Send to engineers is checked by the router, in the route's words (#12)", () => {
  it("lists the write as checked, an empty body as {}, read up to the route's own limit, with the route's refusal", () => {
    expect(CHECKED_WRITES.has("handoff.sendStatic")).toBe(true);
    expect(EMPTY_AS_OBJECT.has("handoff.sendStatic")).toBe(true);
    expect(ROUTE_REFUSALS.has("handoff.sendStatic")).toBe(true);
    expect(CHECKED_BODY_LIMITS.get("handoff.sendStatic")).toBe(STATIC_HANDOFF_BODY_MAX);
    expect(STATIC_HANDOFF_BODY_MAX).toBeLessThan(MAX_CHECKED_BODY);
  });

  it.each([
    [{}, STATIC_HANDOFF_NO_TITLE],
    [{ raw: "" }, STATIC_HANDOFF_NO_TITLE],
    [{ raw: "  " }, STATIC_HANDOFF_NO_TITLE],
    [{ title: "" }, STATIC_HANDOFF_NO_TITLE],
    [{ title: "   " }, STATIC_HANDOFF_NO_TITLE],
    [{ title: 7 }, STATIC_HANDOFF_NO_TITLE],
    [{ title: null, to: "not a repo" }, STATIC_HANDOFF_NO_TITLE],
    [[], STATIC_HANDOFF_NO_TITLE],
    [7, STATIC_HANDOFF_NO_TITLE],
    ["Hero", STATIC_HANDOFF_NO_TITLE],
    [null, STATIC_HANDOFF_NOT_OBJECT],
    [{ title: "Hero", to: "acme" }, STATIC_HANDOFF_BAD_REPO],
    [{ title: "Hero", to: "acme/../web" }, STATIC_HANDOFF_BAD_REPO],
    [{ title: "Hero", to: "https://github.com/acme/web" }, STATIC_HANDOFF_BAD_REPO],
    [{ title: "Hero", to: null }, STATIC_HANDOFF_BAD_REPO],
    [{ title: "Hero", to: 5, mode: "pr" }, STATIC_HANDOFF_BAD_REPO],
  ])("refuses %j as the route does: 400 with its sentence", async (body, error) => {
    const reply = await routed(body);
    expect(reply).toEqual({ status: 400, json: { error } });
    expect(reply).toEqual(await own(body));
  });

  it("leaves what the schema refuses but the route drops to the route, and never quotes a page's path", async () => {
    for (const body of [
      { title: "Hero", mode: "pr" },
      { title: "Hero", notes: 5 },
      { title: "Hero", noSend: "yes" },
      { title: "Hero", to: "" },
      { title: "Hero", pageNotes: { "secret-page.html": 5 } },
      { title: "Hero", pageNotes: "not a record" },
    ]) {
      const reply = await routed(body);
      expect(reply.status, JSON.stringify(body)).toBe(400);
      expect(String(reply.json.error)).toMatch(WHICH_REPO);
      expect(JSON.stringify(reply.json)).not.toContain("secret-page");
      expect(reply).toEqual(await own(body));
    }
  });

  it("hands a valid body on to the route", async () => {
    const body = {
      title: "Hero",
      notes: "Tighter hero",
      pageNotes: { "index.html": "New headline" },
      mode: "issue",
    };
    const reply = await routed(body);
    expect(reply.status).toBe(400);
    expect(String(reply.json.error)).toMatch(WHICH_REPO);
    expect(reply).toEqual(await own(body));
  });

  it("leaves a body that is not JSON, or over the route's limit, to the route", async () => {
    const notJson = await routed({ raw: "{nope" });
    expect(notJson).toEqual({
      status: 400,
      json: { error: STATIC_HANDOFF_NOT_OBJECT },
    });
    expect(notJson).toEqual(await own({ raw: "{nope" }));
    // Over the route's limit, with a body the schema would refuse: still the route's 413, not the check's 400.
    const big = { title: "", notes: "x".repeat(STATIC_HANDOFF_BODY_MAX) };
    const over = await routed(big);
    expect(over).toEqual({
      status: 413,
      json: { error: "Request body too large" },
    });
  });
});
