/**
 * Insert from the Library's write (`POST /api/insert`, `edit.insert`) is checked by the router's command check (#12):
 * a body the route refuses is refused in the route's words (INSERT_REFUSALS, edit-routes/insert-body.ts, the reader the
 * route itself runs), so no reply names a sent prop (#1572), and every other body is the route's to answer. Every reply
 * is compared with the bare route's, with nothing in front.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECKED_BODY_LIMITS, CHECKED_WRITES, EMPTY_AS_OBJECT, MAX_CHECKED_BODY, ROUTE_REFUSALS } from "./command-check.js";
import {
  INSERT_BAD_CHILDREN,
  INSERT_BAD_COMPONENT,
  INSERT_BAD_PROPS,
  INSERT_BAD_WHERE,
  INSERT_BODY_NOT_OBJECT,
  INSERT_TARGET_REQUIRED,
} from "./edit-routes/insert-body.js";
import { createInsertMoveApi } from "./edit-routes/insert-move.js";
import { MAX_BODY } from "./edit-routes/shared.js";
import { startInspaServer, type InspaServer } from "./server.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const PATH = "/api/insert";
const APP = "src/App.tsx";
const APP_SOURCE = `import { Button } from "./Button";

export function App() {
  return (
    <main>
      <h1>Invoices</h1>
    </main>
  );
}
`;
const BUTTON_SOURCE = `export function Button(props: { variant?: string; children?: unknown }) {
  return <button data-variant={props.variant}>{props.children as never}</button>;
}
`;
const BUTTON = { name: "Button", file: "src/Button.tsx" };
/** The `<h1>` in App.tsx: line 6, column 7. */
const H1 = `${APP}:6:7`;
/** A target no element starts at, so a body both sides take ends at core's 422 and no file changes. */
const NOWHERE = `${APP}:99:1`;

let root: string;
let server: InspaServer;
let bare: Server;
let barePort: number;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "inspa-checked-insert-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, APP), APP_SOURCE);
  writeFileSync(join(root, "src/Button.tsx"), BUTTON_SOURCE);
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:9/", port: 0, projectRoot: root, edit: { root } });
  // The same route with nothing in front: what it answers on its own.
  const handle = createInsertMoveApi({ root });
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
    const headers = { host: `127.0.0.1:${port}`, "content-type": "application/json", "x-inspa-token": server.token };
    const req = request({ host: "127.0.0.1", port, method: "POST", path: PATH, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        try {
          ok({ status: res.statusCode ?? 0, json: JSON.parse(text) as Record<string, unknown> });
        } catch {
          fail(new Error(`${res.statusCode}: not JSON: ${text.slice(0, 200)}`));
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

const key = ["sentinel", "prop", "q7"].join("-");
const value = ["sentinel", "value", "q7"].join("-");
const ok = { target: NOWHERE, where: "after", component: BUTTON };

describe("Insert from the Library is checked by the router, in the route's words (#12)", () => {
  it("lists the write as checked, with the route's refusal; an empty body is not {}, and the usual limit", () => {
    expect(CHECKED_WRITES.has("edit.insert")).toBe(true);
    expect(ROUTE_REFUSALS.has("edit.insert")).toBe(true);
    expect(EMPTY_AS_OBJECT.has("edit.insert")).toBe(false);
    expect(CHECKED_BODY_LIMITS.has("edit.insert")).toBe(false);
    expect(MAX_BODY).toBe(MAX_CHECKED_BODY);
  });

  it.each([
    ["a JSON null", { raw: "null" }, INSERT_BODY_NOT_OBJECT],
    ["a number", { raw: "5" }, INSERT_BODY_NOT_OBJECT],
    ["a string", { raw: '"x"' }, INSERT_BODY_NOT_OBJECT],
    ["a list", { raw: "[1]" }, INSERT_TARGET_REQUIRED],
    ["no target", { where: "after", component: BUTTON }, INSERT_TARGET_REQUIRED],
    ["a blank target", { ...ok, target: "   " }, INSERT_TARGET_REQUIRED],
    ["a number target", { ...ok, target: 5 }, INSERT_TARGET_REQUIRED],
    ["a bad where", { ...ok, where: "around" }, INSERT_BAD_WHERE],
    ["no where", { target: NOWHERE, component: BUTTON }, INSERT_BAD_WHERE],
    ["no component", { target: NOWHERE, where: "after" }, INSERT_BAD_COMPONENT],
    ["a component without file", { ...ok, component: { name: "Button" } }, INSERT_BAD_COMPONENT],
    ["a component with an empty name", { ...ok, component: { name: "", file: BUTTON.file } }, INSERT_BAD_COMPONENT],
    ["a component with from, not file", { ...ok, component: { name: "Button", from: "./Button" } }, INSERT_BAD_COMPONENT],
    ["props as a list", { ...ok, props: ["a"] }, INSERT_BAD_PROPS],
    ["props as a string", { ...ok, props: "a" }, INSERT_BAD_PROPS],
    ["a prop that is an object", { ...ok, props: { [key]: { [value]: 1 } } }, INSERT_BAD_PROPS],
    ["a prop that is null", { ...ok, props: { [key]: null } }, INSERT_BAD_PROPS],
    ["children null", { ...ok, children: null }, INSERT_BAD_CHILDREN],
    ["children a number", { ...ok, children: 5 }, INSERT_BAD_CHILDREN],
  ])("refuses %s with the route's 400", async (_name, body, error) => {
    const [a, b] = await Promise.all([routed(body), own(body)]);
    expect(a).toEqual({ status: 400, json: { ok: false, error, reason: "invalid-request" } });
    expect(a).toEqual(b);
    // A refusal never names a sent prop or value (#1572).
    expect(JSON.stringify(a.json)).not.toContain(key);
    expect(JSON.stringify(a.json)).not.toContain(value);
  });

  it.each([
    ["a body the route takes", ok],
    ["null props, read as none", { ...ok, props: null }],
    ["a route that is no same-origin path, which the route drops", { ...ok, route: "//elsewhere.example" }],
    ["a route that is no path", { ...ok, route: "nope" }],
    ["a route that is no string", { ...ok, route: 5 }],
    ["no JSON", { raw: "not json" }],
    ["an empty body", { raw: "" }],
    ["a whitespace body", { raw: "  \n" }],
  ])("hands %s on to the route, with the same reply", async (_name, body) => {
    const [a, b] = await Promise.all([routed(body), own(body)]);
    expect(a).toEqual(b);
    expect(a.status).not.toBe(200);
    expect(readFileSync(join(root, APP), "utf8")).toBe(APP_SOURCE);
  });

  it("hands a valid insert to the route byte for byte, which writes it", async () => {
    const r = await routed({ target: H1, where: "after", component: BUTTON, props: { variant: "primary" }, children: "Pay" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, file: APP, imported: false, jsx: '<Button variant="primary">Pay</Button>' });
    expect(readFileSync(join(root, APP), "utf8")).toContain('<Button variant="primary">Pay</Button>');
  });
});
