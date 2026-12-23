/* eslint-disable @typescript-eslint/no-explicit-any -- a test reads whatever the routes and the page answered */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { createSampleHandler } from "./proxy/sample-data.js";
import { createSampleDataApi, SAMPLE_PATH } from "./sample-data-api.js";
import { savedDataStates } from "./data-state-api.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0)) f();
});

/** An app that lists customers from a backend that isn't there, with Inspa's API and proxy part in front of `backend`. */
async function setup() {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-sample-"));
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "package.json"), "{}");
  writeFileSync(
    path.join(root, "src", "a.ts"),
    `interface Customer { id: string; name: string; email: string } export const all = () => fetch("http://localhost:9/v1/customers").then((r) => r.json() as Promise<Customer[]>);`,
  );
  const api = createSampleDataApi({ root });
  const handler = createSampleHandler(root);
  const backend: string[] = [];
  const server: Server = createServer(async (req, res) => {
    if (await api(req, res)) return;
    if (req.url!.startsWith("/__inspa/") && handler.serve(req, res)) return;
    if (handler.hold(req, res, req.url!)) return;
    backend.push(`${req.method} ${req.url}`);
    res.end("real");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => (server.close(), rmSync(root, { recursive: true, force: true })));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const act = async (body: object) => (await fetch(url + SAMPLE_PATH, { method: "POST", body: JSON.stringify(body) })).json() as Promise<any>;
  const ask = (m: string, path: string, body?: string, c = "one") =>
    fetch(`${url}/__inspa/sample?${new URLSearchParams({ m, u: `http://localhost:9${path}`, c, s: "" })}`, { method: "POST", ...(body ? { body } : {}) });
  return { root, url, act, ask, handler, backend };
}

describe("sample data", () => {
  it("fills from the app's own code, keeps it out of the project's files, and answers its requests", async () => {
    const { root, url, act, ask } = await setup();
    expect((await ask("GET", "/v1/customers")).status).toBe(404); // off: nothing is answered
    expect(await act({})).toMatchObject({ ok: true, on: true });
    await fetch(`${url}/__inspa/sample/saw?p=%2Fcustomers`, { method: "POST", body: '{"on":true,"used":["/v1/customers"]}' });
    expect(((await (await fetch(url + SAMPLE_PATH)).json()) as any).pages).toEqual({ "/customers": { on: true, used: ["/v1/customers"] } });
    expect(readFileSync(path.join(root, ".inspa/sample-data/model.json"), "utf8")).toContain("v1.customers");
    expect(readFileSync(path.join(root, ".inspa/.gitignore"), "utf8")).toContain("*");
    const list = (await (await ask("GET", "/v1/customers")).json()) as { id: string; name: string }[];
    expect(list.length).toBeGreaterThan(5);
    expect(savedDataStates(root).map((s) => s.label)).toEqual(["Empty", "Lots of data"]);

    const { tables } = (await (await fetch(`${url}${SAMPLE_PATH}?rows`)).json()) as any;
    expect(tables[0].id).toBe("customer");
    await act({ action: "edit", thing: "customer", i: 0, values: { name: "My customer" } });
    expect(((await (await ask("GET", "/v1/customers")).json()) as any)[0].name).toBe("My customer");
    await act({ action: "new" });
    expect(((await (await ask("GET", "/v1/customers")).json()) as any)[0].name).not.toBe("My customer");
    await act({ action: "back" });
    expect(((await (await ask("GET", "/v1/customers")).json()) as any)[0].name).toBe("My customer");
  }, 60_000);

  it("never lets a write through to a real backend while it is on", async () => {
    const { url, act, backend } = await setup();
    const write = () => fetch(`${url}/v1/customers`, { method: "POST", body: '{"name":"New Co"}', headers: { "content-type": "application/json" } });
    await write();
    expect(backend).toEqual(["POST /v1/customers"]);
    await act({});
    expect((await write()).status).toBeLessThan(300);
    expect(backend).toHaveLength(1);
    await act({ action: "off" });
    await write();
    expect(backend).toHaveLength(2);
  }, 60_000);
});

describe("the page's script", () => {
  /** Runs the script in a made-up page whose network answers `net`, and returns that page's fetch and what it told the editor. */
  function page(script: string, net: (url: string, init?: any) => Promise<Response>) {
    const told: any[] = [];
    const w: any = {
      location: new URL("http://localhost:5000/"),
      document: { baseURI: "http://localhost:5000/" },
      navigator: { sendBeacon: () => false },
      parent: { postMessage: (m: any) => told.push(m) },
      addEventListener: (type: string, f: () => void) => type === "load" && f(),
      setTimeout: (f: () => void) => (f(), 0),
      performance: { timeOrigin: 0 },
      HTMLFormElement: class {},
      EventTarget,
      Headers,
      Request,
      Response,
      fetch: net,
    };
    vm.runInNewContext(script, { window: w, URL, URLSearchParams, Promise, TypeError, clearTimeout: () => {} });
    return { w, told };
  }

  it("says when the app's data is missing, and not when a tracker or a sign-in check fails", async () => {
    const { handler } = await setup();
    const { w, told } = page(handler.script(), async (url) => {
      if (url.includes("/me")) return Response.json({ error: "Sign in" }, { status: 401 });
      throw new TypeError("Failed to fetch");
    });
    await w.fetch("https://www.google-analytics.com/g/collect").catch(() => {});
    await w.fetch("http://localhost:9/v1/me");
    expect(told.at(-1).failed).toEqual([]);
    await w.fetch("http://localhost:9/v1/customers").catch(() => {});
    expect(told.at(-1).failed).toEqual(["/v1/customers"]);
  });

  it("sends no data request anywhere but to Inspa while it is on", async () => {
    const { handler, act } = await setup();
    await act({});
    const asked: string[] = [];
    const { w, told } = page(handler.script(), async (url) => (String(url).startsWith("/__inspa/sample/saw") || asked.push(String(url)), Response.json([])));
    await w.fetch("http://localhost:9/v1/customers");
    await w.fetch("http://localhost:9/v1/customers", { method: "POST", body: "{}" });
    await w.fetch("https://www.google-analytics.com/g/collect", { method: "POST" });
    expect(w.navigator.sendBeacon("http://localhost:9/log")).toBe(true);
    expect(asked).toHaveLength(2);
    expect(asked.every((u) => u.startsWith("http://localhost:5000/__inspa/sample?"))).toBe(true);
    expect(told.at(-1).used).toEqual(["/v1/customers"]);
  }, 60_000);
});
