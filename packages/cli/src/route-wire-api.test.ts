import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverRoutes, EditHistory } from "@inspa/core";
import { starterFiles } from "./launcher/starter.js";
import { createRouteWireApi } from "./route-wire-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const APP = `import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Invoices } from "./pages/Invoices";

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/invoices" element={<Invoices />} />
      </Routes>
    </BrowserRouter>
  );
}
`;

let dir: string;
let server: Server;
let base: string;
let session: SessionState;
let history: EditHistory;

async function put(rel: string, text: string) {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text);
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-route-wire-api-"));
  await put("src/App.tsx", APP);
  await put("src/pages/Invoices.tsx", "export function Invoices() {\n  return null;\n}\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  history = new EditHistory();
  const api = createRouteWireApi({ root: dir, session, history });
  server = createServer((req, res) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    if (!api(req, res, p) && !session.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

const post = (body: unknown) =>
  fetch(base + "/api/routes/add", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("POST /api/routes/add (SR-5, #1141)", () => {
  it("adds the route as one session step that discovery reads back, and undo restores the router file byte for byte", async () => {
    // A page the designer just made (not committed yet: it is not part of the route step).
    await put("src/pages/Pricing.tsx", "export function Pricing() {\n  return null;\n}\n");
    const before = await readFile(path.join(dir, "src/App.tsx"));
    const res = await post({ route: "/pricing", file: "src/pages/Pricing.tsx", component: "Pricing" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { step: number };
    expect(body).toMatchObject({ ok: true, changed: true, router: "react-router", file: "src/App.tsx", message: "Added the route /pricing to src/App.tsx" });
    expect(discoverRoutes(dir).routes.find((r) => r.path === "/pricing")?.page?.file).toBe("src/pages/Pricing.tsx");
    const s = await session.ensure();
    expect(s.checkpoints[body.step]).toMatchObject({ kind: "insert", route: "/pricing", summary: "Added the route /pricing to src/App.tsx" });
    expect(history.last()?.prompt).toBe("Route /pricing: draws Pricing (src/pages/Pricing.tsx)");

    const undo = await session.act("undo");
    expect(undo.status).toBe(200);
    expect((await readFile(path.join(dir, "src/App.tsx"))).equals(before)).toBe(true);
    expect(discoverRoutes(dir).routes.some((r) => r.path === "/pricing")).toBe(false);
  });

  it("refuses a duplicate (409), an unnamed param (400) and a bad body (400), writing nothing", async () => {
    const dup = await post({ route: "/invoices", file: "src/pages/Invoices.tsx", component: "Invoices" });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toMatchObject({ ok: false, reason: "duplicate" });
    const unnamed = await post({ route: "/invoices/:", file: "src/pages/Invoices.tsx", component: "Invoices" });
    expect(unnamed.status).toBe(400);
    expect(await unnamed.json()).toMatchObject({ ok: false, reason: "unnamed-param" });
    const bad = await post({ route: "/x" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ ok: false, reason: "invalid" });
    const outside = await post({ route: "/x", file: "../x.tsx", component: "X" });
    expect(outside.status).toBe(400);
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP);
    expect((await fetch(base + "/api/routes/add")).status).toBe(405);
  });

  it("refuses a hand-rolled router (422 no-router)", async () => {
    await put("src/App.tsx", 'export function App() {\n  return <a href="/invoices">Invoices</a>;\n}\n');
    await put("src/views/Pricing.tsx", "export function Pricing() {\n  return null;\n}\n");
    await rm(path.join(dir, "src/pages"), { recursive: true });
    const res = await post({ route: "/pricing", file: "src/views/Pricing.tsx", component: "Pricing" });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ ok: false, reason: "no-router" });
  });

  it("gives a new project its first page as one step, and Undo leaves it with none", async () => {
    const starter = starterFiles("Client portal", "client-portal");
    git(dir, "rm", "-rq", "--cached", ".");
    await rm(path.join(dir, "src"), { recursive: true });
    for (const [file, text] of Object.entries(starter)) await put(file, text);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "starter");
    const ask = (body?: object) =>
      fetch(`${base}/api/routes/first`, body ? { method: "POST", body: JSON.stringify(body) } : {}).then(async (r) => [r.status, await r.json()] as const);
    expect((await ask())[1].pages).toHaveLength(4);
    expect((await ask({ page: "nope" }))[0]).toBe(400);
    expect(await ask({ page: "dashboard" })).toMatchObject([
      200,
      { ok: true, route: "/", file: "src/pages/Home.tsx", message: "Added the first page, Dashboard" },
    ]);
    expect(discoverRoutes(dir).routes.map((r) => r.path)).toEqual(["/"]);
    expect((await ask())[1].pages).toEqual([]);
    expect((await ask({ page: "dashboard" }))[0]).toBe(409);
    expect((await fetch(`${base}/api/session/undo`, { method: "POST", body: "{}" })).status).toBe(200);
    expect(discoverRoutes(dir)).toMatchObject({ routes: [], emptyRouter: "src/App.tsx" });
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(starter["src/App.tsx"]);
  });
});
