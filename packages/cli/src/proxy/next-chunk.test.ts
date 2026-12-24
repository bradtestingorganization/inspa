import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { startProxy, type ProxyHandle } from "./index.js";
import { isCutShort } from "./next-chunk.js";

const PUSH = '(self["webpackChunk_N_E"] = self["webpackChunk_N_E"] || []).push([["app/layout"],{\n"./a.js": (() => { eval("1;\\n"); })\n}]);';
const BANNER = '/*\n * ATTENTION: An "eval-source-map" devtool has been used.\n */\n';

let server: Server | undefined;
let proxy: ProxyHandle | undefined;
afterEach(async () => {
  await proxy?.close();
  server?.close();
});

/** A dev server that answers `bodies` one after another, then the last one again. */
async function serve(bodies: string[]) {
  let asked = 0;
  server = http.createServer((_req, res) => {
    const body = bodies[Math.min(asked++, bodies.length - 1)]!;
    res.writeHead(200, { "content-type": "application/javascript; charset=UTF-8", "content-length": Buffer.byteLength(body) }).end(body);
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  proxy = await startProxy({ target: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
  return { get: async (path: string) => (await fetch(proxy!.url + path)).text(), asked: () => asked };
}

describe("a script Next's dev server is still writing", () => {
  it("knows a chunk that was cut short from a whole one, and leaves other scripts alone", () => {
    for (const whole of [PUSH, BANNER + PUSH, `"use strict";\n${BANNER}${PUSH}\n//# sourceMappingURL=layout.js.map\n`]) {
      expect(isCutShort(Buffer.from(whole))).toBe(false);
      expect(isCutShort(Buffer.from(whole.slice(0, whole.indexOf("eval(") + 8)))).toBe(true);
    }
    expect(isCutShort(Buffer.from(""))).toBe(true);
    expect(isCutShort(Buffer.from("/******/ (() => { // webpackBootstrap\n})()\n;"))).toBe(false);
    expect(isCutShort(Buffer.from("(globalThis.TURBOPACK = globalThis.TURBOPACK || []).push([1,"))).toBe(false);
  });

  it("is asked for again until it is whole; anything else is asked for once", async () => {
    const chunk = await serve([PUSH.slice(0, 70), "", PUSH]);
    expect(await chunk.get("/_next/static/chunks/app/layout.js?v=1")).toBe(PUSH);
    expect(chunk.asked()).toBe(3);
    await proxy!.close();
    server!.close();
    const other = await serve([PUSH.slice(0, 70)]);
    expect(await other.get("/app.js")).toBe(PUSH.slice(0, 70));
    expect(other.asked()).toBe(1);
  });
});
