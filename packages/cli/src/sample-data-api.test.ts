/* eslint-disable @typescript-eslint/no-explicit-any -- a test reads whatever the routes and the page answered */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import type { AgentAdapter } from "@inspa/core";
import { afterEach, describe, expect, it } from "vitest";
import { createSampleHandler } from "./proxy/sample-data.js";
import { createSampleDataApi, SAMPLE_PATH } from "./sample-data-api.js";
import { savedDataStates } from "./data-state-api.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0)) f();
});

/** An app that lists customers from a backend that isn't there, with Inspa's API and proxy part in front of `backend`. */
async function setup(planOpen?: AgentAdapter["planOpen"]) {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-sample-"));
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "package.json"), "{}");
  writeFileSync(
    path.join(root, "src", "a.ts"),
    `interface Customer { id: string; name: string; email: string } export const all = () => fetch("http://localhost:9/v1/customers").then((r) => r.json() as Promise<Customer[]>);`,
  );
  const api = createSampleDataApi({ root, ...(planOpen ? { agent: () => ({ name: "claude", planOpen }) as unknown as AgentAdapter } : {}) });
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

/** The status once the AI has ended. */
async function ended(url: string): Promise<any> {
  for (;;) {
    const s = (await (await fetch(url + SAMPLE_PATH)).json()) as any;
    if (s.writing?.state !== "writing") return s;
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("sample data the person's AI writes", () => {
  it("shows its records on the pages once it is done, says who wrote them, and can go back", async () => {
    const prompts: string[] = [];
    const { url, act, ask } = await setup(async (_task, prompt) => {
      prompts.push(prompt);
      return '[{"name":"Fern & Co"}]';
    });
    const first = async () => ((await (await ask("GET", "/v1/customers", undefined, String(Math.random()))).json()) as any[])[0].name;
    expect(await act({ action: "write" })).toMatchObject({ ok: false }); // nothing to write into yet
    expect(await act({})).toMatchObject({ agent: "claude", writtenBy: null, writing: null });
    const was = await first();
    expect(await act({ action: "write", about: " flowers " })).toMatchObject({ writing: { state: "writing" } });
    expect(await ended(url)).toMatchObject({ writtenBy: { agent: "claude", about: "flowers" }, writing: { state: "done", done: 1, total: 1 } });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("flowers");
    expect(await first()).toBe("Fern & Co");
    expect(await act({ action: "back" })).toMatchObject({ writtenBy: null });
    expect(await first()).toBe(was);
  });

  it("reads what the code never describes", async () => {
    const asked: string[] = [];
    const { root, url, act } = await setup(async (_task, prompt) => {
      const keys = [...prompt.matchAll(/"key": "([^"]+)"/g)].map((m) => m[1]!);
      asked.push(...keys);
      return keys.length ? JSON.stringify(Object.fromEntries(keys.map((k) => [k, { pets: [{ id: 1, name: "Rex" }] }]))) : "[]";
    });
    await act({});
    await fetch(`${url}/__inspa/sample/saw?p=/`, { method: "POST", body: JSON.stringify({ type: "inspa:sample", on: true, used: ["/api/pets"], failed: [] }) });
    await act({ action: "write" });
    expect(await ended(url)).toMatchObject({ writing: { state: "done" } });
    expect(asked).toEqual(["GET api.pets"]);
    const model = JSON.parse(readFileSync(path.join(root, ".inspa", "sample-data", "model.json"), "utf8"));
    expect(model.shapes[0].key).toBe("GET api.pets");
  });

  it("keeps nothing when it is stopped", async () => {
    const { url, act } = await setup(
      (_task, _prompt, { signal }) => new Promise((_, no) => signal!.addEventListener("abort", () => no(new Error("aborted")), { once: true })),
    );
    await act({});
    await act({ action: "write" });
    expect(await act({ action: "stop" })).toMatchObject({ writing: { state: "stopped" } });
    expect(await ended(url)).toMatchObject({ on: true, writtenBy: null, writing: { state: "stopped" } });
  });

  it("says why it couldn't, and leaves the data that is there", async () => {
    const { url, act } = await setup(async () => {
      throw new Error("You're out of credit");
    });
    await act({});
    await act({ action: "write" });
    expect(await ended(url)).toMatchObject({ on: true, writtenBy: null, writing: { state: "failed", error: "You're out of credit" } });
  });

  it("needs an AI", async () => {
    const { act } = await setup();
    expect(await act({})).toMatchObject({ agent: null });
    expect(await act({ action: "write" })).toMatchObject({ ok: false, error: "Connect an AI in Settings first." });
  });
});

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
    expect(savedDataStates(root).map((s) => s.label)).toEqual(["Empty", "A little data", "Lots of data"]);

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
  function page(script: string, net: (url: string, init?: any) => Promise<Response>, text = "") {
    const told: any[] = [];
    const w: any = {
      location: new URL("http://localhost:5000/"),
      document: { baseURI: "http://localhost:5000/", body: { innerText: text } },
      navigator: { sendBeacon: () => false },
      history: { pushState: () => {}, replaceState: () => {} },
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

  it("says when the page itself says it has nothing", async () => {
    const { handler } = await setup();
    const net = async () => Response.json([]);
    expect(page(handler.script(), net, "Projects\nNo projects yet").told.at(-1)?.bare).toBe(true);
    expect(page(handler.script(), net, "Projects\nApollo\nGemini").told.at(-1)?.bare ?? false).toBe(false);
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
