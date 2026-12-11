// The Cloud bundle calls the editor host makes (#953 part 2): the paths and shapes the daemon serves for #1062.
import { describe, expect, it } from "vitest";
import { createApi } from "../api.js";

type Seen = { url: string; method: string; body: unknown };

function server(answer: (url: string) => { status: number; body: unknown }) {
  const seen: Seen[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const { status, body } = answer(url);
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return { api: createApi("", fetchImpl), seen };
}

const bundle = { apiVersion: 1, version: "2.0.1", code: "export default () => {}", signature: "c2ln" };

describe("Cloud bundle client (#953, #1062)", () => {
  it("fetches the bundle from GET /api/cloud/bundle as the daemon passes it on", async () => {
    const { api, seen } = server(() => ({ status: 200, body: bundle }));
    expect(await api.getCloudBundle!()).toEqual(bundle);
    expect(seen).toEqual([{ url: "/api/cloud/bundle", method: "GET", body: undefined }]);
  });

  it("rejects when the daemon can't reach Cloud, so the editor goes offline", async () => {
    const { api } = server(() => ({ status: 502, body: { error: "Can't reach inspa Cloud" } }));
    await expect(api.getCloudBundle!()).rejects.toThrow();
  });

  it("reads and writes the on-disk cache", async () => {
    let cached: unknown = null;
    const { api, seen } = server((url) => (url.endsWith("/cache") ? { status: 200, body: { bundle: cached } } : { status: 404, body: {} }));
    expect(await api.readCloudBundleCache!()).toBeNull();
    await api.writeCloudBundleCache!(bundle);
    cached = bundle;
    expect(await api.readCloudBundleCache!()).toEqual(bundle);
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(["GET /api/cloud/bundle/cache", "POST /api/cloud/bundle/cache", "GET /api/cloud/bundle/cache"]);
    expect(seen[1]!.body).toEqual(bundle);
  });
});
