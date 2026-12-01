import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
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
});
