import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createFixtureFetch, installFixtureFetch } from "./register.js";

function fixtures(files: Record<string, unknown>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "inspa-reg-"));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), JSON.stringify(content));
  }
  return dir;
}
const passthrough = () => vi.fn(async () => new Response("real", { status: 200 })) as unknown as typeof fetch;

describe("fixture fetch", () => {
  const dir = fixtures({
    "data/GET api.invoices.json": [{ id: 1 }],
    "error/GET api.invoices.json": { status: 500, body: { error: "boom" } },
    "data/GET api.slow.json": { delay: 60, body: "ok" },
    "loading/GET api.invoices.json": { body: [] },
  });

  it("answers any host from the fixture, and passes unmatched requests through", async () => {
    const real = passthrough();
    const f = createFixtureFetch({ dir, fetch: real });
    const res = await f("https://api.ledgerly.example/api/invoices?x=1");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ id: 1 }]);
    expect(real).not.toHaveBeenCalled();
    expect(await (await f("https://other.example/nothing")).text()).toBe("real");
    expect(real).toHaveBeenCalledTimes(1);
  });

  it("honours status (state from options or the x-inspa-state header)", async () => {
    const real = passthrough();
    const res = await createFixtureFetch({ dir, state: "error", fetch: real })("https://a.test/api/invoices");
    expect(res.status).toBe(500);
    const viaHeader = await createFixtureFetch({ dir, fetch: real })("https://a.test/api/invoices", { headers: { "x-inspa-state": "error" } });
    expect(viaHeader.status).toBe(500);
  });

  it("honours delay", async () => {
    const t = Date.now();
    await createFixtureFetch({ dir, fetch: passthrough() })("https://a.test/api/slow");
    expect(Date.now() - t).toBeGreaterThanOrEqual(50);
  });

  it("holds in the loading state until aborted", async () => {
    const ac = new AbortController();
    const p = createFixtureFetch({ dir, state: "loading", fetch: passthrough() })("https://a.test/api/invoices", { signal: ac.signal });
    const settled = vi.fn();
    p.then(settled, settled);
    await new Promise((r) => setTimeout(r, 40));
    expect(settled).not.toHaveBeenCalled();
    ac.abort();
    await expect(p).rejects.toBeDefined();
  });

  it("does nothing without INSPA_DATA_FIXTURES, and without the new layout passes through", async () => {
    const before = globalThis.fetch;
    expect(installFixtureFetch({})).toBe(false);
    expect(globalThis.fetch).toBe(before);
    const real = passthrough();
    const empty = mkdtempSync(path.join(tmpdir(), "inspa-reg-empty-"));
    expect(await (await createFixtureFetch({ dir: empty, fetch: real })("https://a.test/api/invoices")).text()).toBe("real");
  });
});

describe("fixture fetch: writes (DA-7)", () => {
  it("keeps a process-wide in-memory copy: a server-side POST shows in the next GET, the files stay as they were", async () => {
    const dir = fixtures({ "data/GET api.invoices.json": [{ id: 1 }] });
    const real = passthrough();
    const f = createFixtureFetch({ dir, fetch: real });
    const made = await f("https://a.test/api/invoices", { method: "POST", body: JSON.stringify({ n: 1 }) });
    expect([made.status, await made.json()]).toEqual([201, { n: 1, id: 2 }]);
    expect(await (await f("https://a.test/api/invoices")).json()).toEqual([{ id: 1 }, { n: 1, id: 2 }]);
    expect((await f("https://a.test/api/invoices/2", { method: "DELETE" })).status).toBe(204);
    expect(await (await f("https://a.test/api/invoices")).json()).toEqual([{ id: 1 }]);
    expect(await (await createFixtureFetch({ dir, fetch: real })("https://a.test/api/invoices")).json()).toEqual([{ id: 1 }]);
    expect(real).not.toHaveBeenCalled();
  });
});
