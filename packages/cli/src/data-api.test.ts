// DA-4: the data routes with the fake agent (INSPA_AGENT=fake behaviour, injected): status, generate, regenerate.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { FakeAgent } from "@inspa/core";
import { afterEach, describe, expect, it } from "vitest";
import { createDataApi } from "./data-api.js";

const TYPES = `export interface Invoice { id: string; customer: string; amountCents: number; status: "Paid" | "Overdue" }\n`;
const API = `import type { Invoice } from "./types"; export const list = () => fetch("/api/invoices").then((r) => r.json() as Promise<Invoice[]>);`;

let root: string;
let server: Server | null = null;
afterEach(async () => {
  delete process.env.INSPA_FAKE_BAD_FIXTURE;
  if (server?.listening) await new Promise<void>((r) => (server!.closeAllConnections(), server!.close(() => r())));
  rmSync(root, { recursive: true, force: true });
});

async function setUp(agent: (() => FakeAgent | null) | undefined, files: Record<string, string> = { "src/types.ts": TYPES, "src/api.ts": API }) {
  root = mkdtempSync(path.join(tmpdir(), "inspa-data-api-"));
  for (const [n, t] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, n)), { recursive: true });
    writeFileSync(path.join(root, n), t);
  }
  const handler = createDataApi({ root, ...(agent ? { agent } : { agent: () => null }) });
  server = http.createServer((req, res) => void handler(req, res).then((done) => done || (res.writeHead(404), res.end())));
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (p: string, body?: unknown) => {
    const res = await fetch(base + p, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads whatever the route answered
    return { status: res.status, json: (await res.json()) as Record<string, any> };
  };
}
const until = async (f: () => Promise<boolean>) => {
  for (let i = 0; i < 100; i++) {
    if (await f()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timed out");
};

describe("/api/data", () => {
  it("status before anything: no layout, every call missing, agent known", async () => {
    const call = await setUp(() => new FakeAgent());
    const { status, json } = await call("/api/data/status");
    expect(status).toBe(200);
    expect(json).toMatchObject({ layout: false, outOfDate: 0, missingAgent: false, run: null });
    expect(json.endpoints).toEqual([
      { key: "GET api.invoices", fixtures: { data: false, empty: false, error: false }, from: null, sample: false, outOfDate: false, handEdited: false },
    ]);
  });

  it("generate runs the fake agent in the background and the status shows the result", async () => {
    const call = await setUp(() => new FakeAgent());
    const g = await call("/api/data/generate", { endpoints: ["GET api.invoices"] });
    expect(g.status).toBe(200);
    expect(g.json.runId).toMatch(/^data-/);
    await until(async () => (await call("/api/data/status")).json.run?.state === "done");
    const s = (await call("/api/data/status")).json;
    expect(s.run).toMatchObject({ runId: g.json.runId, written: ["GET api.invoices"], failed: [], usage: { provider: "fake" } });
    expect(s.endpoints[0]).toMatchObject({
      key: "GET api.invoices",
      fixtures: { data: true, empty: true, error: true },
      from: "agent-run",
      sample: true,
      outOfDate: false,
    });
    expect(existsSync(path.join(root, "inspa/fixtures/data/GET api.invoices.json"))).toBe(true);
  });

  it("a bad first fixture is retried once inside the run", async () => {
    process.env.INSPA_FAKE_BAD_FIXTURE = "1";
    const call = await setUp(() => new FakeAgent());
    await call("/api/data/generate", {});
    await until(async () => (await call("/api/data/status")).json.run?.state === "done");
    expect((await call("/api/data/status")).json.run).toMatchObject({ failed: [], written: ["GET api.invoices"] });
  });

  it("no agent: 409 no-agent and nothing is written", async () => {
    const call = await setUp(undefined);
    const g = await call("/api/data/generate", {});
    expect(g.status).toBe(409);
    expect(g.json).toMatchObject({ error: "no-agent", reason: "no-agent", imported: [] });
    expect(existsSync(path.join(root, "inspa/fixtures"))).toBe(false);
    expect((await call("/api/data/status")).json.missingAgent).toBe(true);
  });

  it("mode mocks imports the repo's mocks synchronously, with no agent needed", async () => {
    const mock = JSON.stringify([{ id: "i1", customer: "Acme", amountCents: 5, status: "Paid" }]);
    const call = await setUp(undefined, { "src/types.ts": TYPES, "src/api.ts": API, "src/__mocks__/invoices.json": mock });
    const g = await call("/api/data/generate", { mode: "mocks" });
    expect(g.json).toMatchObject({ imported: ["GET api.invoices"] });
    const s = (await call("/api/data/status")).json;
    expect(s.endpoints[0]).toMatchObject({ from: "repo-mock", sample: true });
    // auto with a mock covering everything needs no agent either.
    expect((await call("/api/data/generate", {})).status).toBe(200);
  });

  it("regenerate: a hand-edited fixture is listed, not touched, until confirmed", async () => {
    const call = await setUp(() => new FakeAgent());
    await call("/api/data/generate", {});
    await until(async () => (await call("/api/data/status")).json.run?.state === "done");
    const file = path.join(root, "inspa/fixtures/data/GET api.invoices.json");
    writeFileSync(file, JSON.stringify([{ id: "mine", customer: "Me", amountCents: 1, status: "Paid" }]));
    expect((await call("/api/data/status")).json.endpoints[0].handEdited).toBe(true);
    const r = await call("/api/data/regenerate", { keys: ["GET api.invoices"] });
    expect(r.json.needsConfirm).toMatchObject([{ key: "GET api.invoices", current: [{ id: "mine" }] }]);
    expect(JSON.parse(readFileSync(file, "utf8"))[0].id).toBe("mine");
    const ok = await call("/api/data/regenerate", { keys: ["GET api.invoices"], confirm: true });
    expect(ok.json.needsConfirm).toEqual([]);
    await until(async () => (await call("/api/data/status")).json.run?.runId === ok.json.runId && (await call("/api/data/status")).json.run?.state === "done");
    expect(JSON.parse(readFileSync(file, "utf8"))[0].id).not.toBe("mine");
  });

  it("refuses a bad body with 400 and a wrong method with 405", async () => {
    const call = await setUp(() => new FakeAgent());
    expect((await call("/api/data/generate", { mode: "magic" })).status).toBe(400);
    expect((await call("/api/data/regenerate", { keys: [] })).status).toBe(400);
    const res = await fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/data/generate`);
    expect(res.status).toBe(405);
  });
});
