import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDataFixtureApi } from "./data-fixture-api.js";

const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach((c) => c()));

async function start(): Promise<{ root: string; post: (body: unknown) => Promise<{ status: number; json: Record<string, unknown> }> }> {
  const root = mkdtempSync(join(tmpdir(), "inspa-df-"));
  const api = createDataFixtureApi({ root });
  const server: Server = createServer((req, res) => void api(req, res).then((h) => h || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => (server.close(), rmSync(root, { recursive: true, force: true })));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/data/fixture`;
  return {
    root,
    post: async (body) => {
      const r = await fetch(url, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as Record<string, unknown> };
    },
  };
}

describe("POST /api/data/fixture (DA-6)", () => {
  it("writes the fixture by hand and says so in the manifest", async () => {
    const { root, post } = await start();
    const ok = await post({ key: "GET api.invoices", body: [{ id: 1 }, { id: 2 }] });
    expect(ok).toEqual({ status: 200, json: { ok: true, file: "inspa/fixtures/data/GET api.invoices.json" } });
    expect(JSON.parse(readFileSync(join(root, "inspa/fixtures/data/GET api.invoices.json"), "utf8"))).toEqual([{ id: 1 }, { id: 2 }]);
    const manifest = JSON.parse(readFileSync(join(root, "inspa/fixtures/_manifest.json"), "utf8"));
    expect(manifest.endpoints["GET api.invoices"]).toEqual({ from: "hand" });
  });

  it("writes a status as an envelope, into the state asked for", async () => {
    const { root, post } = await start();
    expect((await post({ key: "GET api.invoices", state: "error", status: 500, body: { message: "down" } })).status).toBe(200);
    expect(JSON.parse(readFileSync(join(root, "inspa/fixtures/error/GET api.invoices.json"), "utf8"))).toEqual({ status: 500, body: { message: "down" } });
  });

  it("refuses a key that is no fixture's, a path out of the folder, a bad state or status, and malformed JSON", async () => {
    const { post } = await start();
    for (const bad of [
      { key: "../../x", body: 1 },
      { key: "GET api/invoices", body: 1 },
      { key: "GET api.invoices", state: "../x", body: 1 },
      { key: "GET api.invoices", status: 99, body: 1 },
      { key: "GET api.invoices" },
    ]) {
      expect((await post(bad)).status).toBe(400);
    }
    expect((await post("{nope")).status).toBe(400);
  });
});
