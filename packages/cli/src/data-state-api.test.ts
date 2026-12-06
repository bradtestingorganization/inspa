import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDataStateApi } from "./data-state-api.js";

const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach((c) => c()));

async function start(): Promise<{
  root: string;
  save: (body: unknown) => Promise<{ status: number; json: Record<string, unknown> }>;
  states: () => Promise<unknown>;
}> {
  const root = mkdtempSync(join(tmpdir(), "inspa-ds-"));
  mkdirSync(join(root, "inspa/fixtures/data"), { recursive: true });
  writeFileSync(join(root, "inspa/fixtures/data/GET api.invoices.json"), "[]");
  const api = createDataStateApi({ root });
  const server: Server = createServer((req, res) => void api(req, res).then((h) => h || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => (server.close(), rmSync(root, { recursive: true, force: true })));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/data`;
  return {
    root,
    save: async (body) => {
      const r = await fetch(`${base}/save-state`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as Record<string, unknown> };
    },
    states: async () => (await fetch(`${base}/states`)).json(),
  };
}

describe("POST /api/data/save-state (DA-7)", () => {
  it("writes the collections into a new state folder, from: hand, and the state is listed", async () => {
    const { root, save, states } = await start();
    const ok = await save({ name: "three-invoices", files: [{ key: "GET api.invoices", body: [{ id: 1 }, { id: 2 }, { id: 3 }] }] });
    expect(ok).toEqual({ status: 200, json: { ok: true, state: "three-invoices", files: ["inspa/fixtures/three-invoices/GET api.invoices.json"] } });
    expect(JSON.parse(readFileSync(join(root, "inspa/fixtures/three-invoices/GET api.invoices.json"), "utf8"))).toHaveLength(3);
    expect(JSON.parse(readFileSync(join(root, "inspa/fixtures/_manifest.json"), "utf8")).endpoints["GET api.invoices"]).toEqual({ from: "hand" });
    expect(await states()).toEqual({ states: [{ id: "three-invoices", label: "Three invoices" }] });
    expect((await save({ name: "three-invoices", files: [{ key: "GET api.invoices", body: [] }] })).status).toBe(409);
  });

  it("refuses a path out of the folder, an engine state name, bad keys and statuses, and malformed JSON", async () => {
    const { root, save } = await start();
    const good = { key: "GET api.invoices", body: [] };
    for (const bad of [
      { name: "../evil", files: [good] },
      { name: "a/b", files: [good] },
      { name: "Upper", files: [good] },
      { name: "data", files: [good] },
      { name: "signed-out", files: [good] },
      { name: "ok", files: [] },
      { name: "ok", files: [{ key: "../../x", body: 1 }] },
      { name: "ok", files: [{ key: "GET api/invoices", body: 1 }] },
      { name: "ok", files: [{ key: "GET api.invoices", body: 1, status: 99 }] },
      { name: "ok", files: [{ key: "GET api.invoices" }] },
      "{oops",
    ]) {
      expect((await save(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect(existsSync(join(root, "inspa/evil"))).toBe(false);
    expect(existsSync(join(root, "inspa/fixtures/ok"))).toBe(false);
  });

  it("lists Signed out when the manifest has auth", async () => {
    const { root, states } = await start();
    writeFileSync(join(root, "inspa/fixtures/_manifest.json"), JSON.stringify({ version: 1, auth: { user: { id: 1 } } }));
    expect(await states()).toEqual({ states: [{ id: "signed-out", label: "Signed out" }] });
  });
});
