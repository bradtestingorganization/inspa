/**
 * #1285: `GET /api/text` for a static literal answers fast on its first call, while the server is busy with other
 * screens. On a hosted runner app-rsc's first lookup took over 10 s; it must answer in under 1 s, and say in
 * `Server-Timing` how long the lookup itself took, so a slow answer in the editor or the compat harness shows whether
 * the time went to the lookup or to waiting before it.
 *
 * Keep this the first lookup of its file: the first test is the cold one.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EditApiOptions } from "../edit-api.js";
import { createTextEditApi, textServerTiming } from "./text-edit.js";

const PAGE = `export default function Page() {
  return (
    <main>
      <h1 className="title">Orders</h1>
      <p>{"Every order, newest first"}</p>
    </main>
  );
}
`;

const OTHER = (n: number) => `export default function Screen${n}() {
  return <section><h2>Screen ${n}</h2><p>Body ${n}</p></section>;
}
`;

let root: string;
let server: Server;
let base: string;
/** Requests that stand for the app's other screens still loading: held open until the end. */
const held: ServerResponse[] = [];

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-text-speed-"));
  mkdirSync(path.join(root, "app", "orders"), { recursive: true });
  writeFileSync(path.join(root, "app", "page.tsx"), PAGE);
  for (let n = 1; n <= 4; n++) writeFileSync(path.join(root, "app", "orders", `s${n}.tsx`), OTHER(n));
  const handle = createTextEditApi({ root } as EditApiOptions);
  server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    if (p === "/slow-screen") return void held.push(res); // compiling: never answers while the test runs
    if (!handle(req, res, p)) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const res of held) res.destroy();
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

const lookup = async (src: string, text?: string) => {
  const q = `src=${encodeURIComponent(src)}${text !== undefined ? `&text=${encodeURIComponent(text)}` : ""}`;
  const t0 = performance.now();
  const res = await fetch(`${base}/api/text?${q}`);
  const body = (await res.json()) as Record<string, unknown>;
  return { ms: performance.now() - t0, status: res.status, timing: res.headers.get("server-timing"), body };
};

describe("GET /api/text speed (#1285)", () => {
  it("answers a static literal in under 1 s on the first call, while other screens are loading", async () => {
    // Other screens loading: requests the server holds open, and lookups for the other screens' text at the same time.
    const agent = new http.Agent({ keepAlive: false });
    const loading = Array.from({ length: 6 }, () => {
      const req = http.get(`${base}/slow-screen`, { agent });
      req.on("error", () => undefined);
      return req;
    });
    const others = Array.from({ length: 4 }, (_, i) => lookup(`app/orders/s${i + 1}.tsx:2:19`, `Screen ${i + 1}`));
    const first = await lookup("app/page.tsx:4:7", "Orders");
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ editable: true, text: "Orders", kind: "jsx-text", at: "app/page.tsx:4" });
    expect(first.ms).toBeLessThan(1000);
    // The server says how long the lookup itself took.
    const dur = Number(/dur=([\d.]+)/.exec(first.timing ?? "")?.[1]);
    expect(first.timing).toMatch(/^text;/);
    expect(dur).toBeGreaterThanOrEqual(0);
    expect(dur).toBeLessThan(1000);
    for (const o of await Promise.all(others)) expect(o.body).toMatchObject({ editable: true });
    for (const r of loading) r.destroy();
    agent.destroy();
  });

  it("answers a string literal and a refusal with the same timing header", async () => {
    const literal = await lookup("app/page.tsx:5:7", "Every order, newest first");
    expect(literal.body).toMatchObject({ editable: true, form: "string-literal" });
    expect(literal.timing).toMatch(/^text;desc="text lookup";dur=\d+\.\d(, loop;desc="longest event loop delay";dur=\d+\.\d)?$/);
    const missing = await lookup("app/page.tsx:40:1");
    expect(missing.body).toMatchObject({ editable: false, reason: "not-found" });
    expect(missing.timing).toMatch(/^text;/);
  });
  it("says when the server's event loop was held up before the lookup", async () => {
    await lookup("app/page.tsx:4:7", "Orders"); // starts a fresh window
    await new Promise((r) => setTimeout(r, 50));
    const until = Date.now() + 400;
    while (Date.now() < until) {
      /* the server is busy: nothing else runs */
    }
    const after = await lookup("app/page.tsx:4:7", "Orders");
    const loop = Number(/loop;[^,]*dur=([\d.]+)/.exec(after.timing ?? "")?.[1]);
    expect(loop).toBeGreaterThanOrEqual(300);
  });
});

describe("textServerTiming", () => {
  it("rounds to a tenth of a millisecond and never goes negative", () => {
    expect(textServerTiming(12.345)).toBe('text;desc="text lookup";dur=12.3');
    expect(textServerTiming(-1)).toBe('text;desc="text lookup";dur=0.0');
    expect(textServerTiming(3, 2500.04)).toBe('text;desc="text lookup";dur=3.0, loop;desc="longest event loop delay";dur=2500.0');
    expect(textServerTiming(3, Number.NaN)).toBe('text;desc="text lookup";dur=3.0');
  });
});
