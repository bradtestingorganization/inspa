import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDataWorker } from "./data-worker.js";
import { clientSource } from "./index.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function project(withFixtures: boolean): { root: string; worker: string } {
  const root = mkdtempSync(join(tmpdir(), "inspa-dw-"));
  dirs.push(root);
  const worker = join(root, "sw.bundle.js");
  writeFileSync(worker, "/* worker */");
  if (withFixtures) {
    mkdirSync(join(root, "inspa", "fixtures", "data"), { recursive: true });
    writeFileSync(join(root, "inspa", "fixtures", "data", "GET api.invoices.json"), "[1]");
  }
  return { root, worker };
}

function call(dw: ReturnType<typeof createDataWorker>, url: string, headers: Record<string, string> = {}) {
  const out = { status: 0, headers: {} as Record<string, unknown>, body: "" };
  const res = {
    writeHead: (s: number, h: Record<string, unknown>) => ((out.status = s), (out.headers = h)),
    end: (b?: string | Buffer) => void (out.body = b ? String(b) : ""),
  } as unknown as ServerResponse;
  const handled = dw.serve({ url, method: "GET", headers } as unknown as IncomingMessage, res);
  return { handled, ...out };
}

describe("the daemon's data worker", () => {
  it("offers no worker without new-layout fixtures or without the built file, so those frames are as before", () => {
    const none = project(false);
    expect(createDataWorker(none.root, none.worker).meta()).toBeNull();
    const some = project(true);
    expect(createDataWorker(some.root, null).meta()).toBeNull();
    expect(createDataWorker(some.root, join(some.root, "missing.js")).meta()).toBeNull();
    expect(clientSource("/p")).not.toContain("dataWorker");
  });

  it("serves the worker with scope `/`, and the fixtures only to this session's token, with an ETag", () => {
    const { root, worker } = project(true);
    const dw = createDataWorker(root, worker);
    const meta = dw.meta()!;
    expect(meta).toMatch(/^\/__inspa\/data\/sw\.js\?t=[0-9a-f]{32}$/);
    expect(clientSource("/p", meta)).toContain(`"dataWorker":"${meta}"`);

    const sw = call(dw, meta);
    expect(sw).toMatchObject({ handled: true, status: 200, body: "/* worker */" });
    expect(sw.headers["Service-Worker-Allowed"]).toBe("/");

    expect(call(dw, "/__inspa/data/fixtures").status).toBe(403);
    expect(call(dw, "/__inspa/data/fixtures", { "x-inspa-token": "other" }).status).toBe(403);
    const token = meta.split("t=")[1]!;
    const ok = call(dw, "/__inspa/data/fixtures", { "x-inspa-token": token });
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body).entries[0].stem).toBe("GET api.invoices");
    expect(call(dw, "/__inspa/data/fixtures", { "x-inspa-token": token, "if-none-match": String(ok.headers.ETag) }).status).toBe(304);

    expect(call(dw, "/__inspa/client.js").handled).toBe(false);
  });

  it("passes a call through to the Live URL (DA-6): server side, only its host, answers marked, none without a Live URL", async () => {
    const { root, worker } = project(true);
    const dw = createDataWorker(root, worker);
    const token = dw.meta()!.split("t=")[1]!;
    const asked: string[] = [];
    const live = createServer((req, res) => {
      asked.push(req.url ?? "");
      res.writeHead(req.url === "/api/missing" ? 404 : 200, { "content-type": "application/json" }).end(JSON.stringify([{ id: "live" }]));
    });
    await new Promise<void>((r) => live.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(live.address() as { port: number }).port}`;
    const get = (p: string, headers: Record<string, string> = { "x-inspa-token": token }) =>
      new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve) => {
        const out = { status: 0, headers: {} as Record<string, unknown>, body: "" };
        const res = {
          writeHead: (s: number, h: Record<string, unknown>) => ((out.status = s), (out.headers = h)),
          end: (b?: string | Buffer) => resolve({ ...out, body: b ? String(b) : "" }),
        } as unknown as ServerResponse;
        dw.serve({ url: `/__inspa/data/live?p=${encodeURIComponent(p)}`, method: "GET", headers } as unknown as IncomingMessage, res);
      });
    try {
      expect((await get("/api/invoices?x=1")).status).toBe(404); // no Live URL yet
      mkdirSync(join(root, ".inspa"), { recursive: true });
      writeFileSync(join(root, ".inspa", "settings.json"), JSON.stringify({ schemaVersion: 1, liveUrl: base }));
      const ok = await get("/api/invoices?x=1");
      expect(ok).toMatchObject({ status: 200, body: '[{"id":"live"}]' });
      expect(ok.headers["x-inspa-live"]).toBe("1");
      expect(asked).toEqual(["/api/invoices?x=1"]);
      expect((await get("/api/missing")).status).toBe(404);
      expect((await get("//evil.test/x")).status).toBe(400);
      expect((await get("/api/x", { "x-inspa-token": "other" })).status).toBe(403);
      const fixtures = call(dw, "/__inspa/data/fixtures", { "x-inspa-token": token });
      expect(JSON.parse(fixtures.body).live).toBe(base);
    } finally {
      live.close();
    }
  });
});
