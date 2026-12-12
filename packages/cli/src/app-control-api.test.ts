// The app's status and restart (#1356, V3-11 SF-8): `GET /api/app/status` says when the dev server stopped, and
// `POST /api/app/restart` starts it again; the answers match @inspa/protocol's `app.status`.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { appStatusCommand, type AppStatus } from "@inspa/protocol";
import { createAppControlApi, type AppControl } from "./app-control-api.js";

let server: Server | undefined;

async function serve(control: AppControl): Promise<string> {
  const api = createAppControlApi(control);
  server = createServer((req, res) => {
    void api(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

describe("app status (#1356)", () => {
  it("says stopped, with how it exited, then running after Restart app", async () => {
    let up = true;
    let exit: AppStatus["exit"];
    const base = await serve({
      managed: () => true,
      running: () => up,
      start: async () => {
        up = true;
        exit = undefined;
        return "http://localhost:5173";
      },
      status: async () => ({ state: up ? "running" : "stopped", managed: true, url: "http://localhost:5173", ...(exit ? { exit } : {}) }),
    });
    const read = async () => {
      const res = await fetch(`${base}/api/app/status`);
      expect(res.status).toBe(200);
      return appStatusCommand.response.parse(await res.json());
    };
    expect(await read()).toEqual({ state: "running", managed: true, url: "http://localhost:5173" });

    // The dev server exits on its own (killed: npm's shell reports 143).
    up = false;
    exit = { code: 143, signal: null, at: new Date().toISOString() };
    expect(await read()).toMatchObject({ state: "stopped", managed: true, exit: { code: 143, signal: null } });

    const restarted = await fetch(`${base}/api/app/restart`, { method: "POST", body: "{}" });
    expect(restarted.status).toBe(200);
    expect(await restarted.json()).toEqual({ ok: true, url: "http://localhost:5173" });
    expect(await read()).toEqual({ state: "running", managed: true, url: "http://localhost:5173" });
  });

  it("answers only GET, and is not served without a status source", async () => {
    const base = await serve({
      managed: () => false,
      running: () => false,
      start: async () => "",
      status: async () => ({ state: "stopped", managed: false, url: "http://localhost:3000" }),
    });
    const post = await fetch(`${base}/api/app/status`, { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET");
    // A server the person started: stopped is reported, and Restart app is refused with the reason.
    expect(appStatusCommand.response.parse(await (await fetch(`${base}/api/app/status`)).json())).toEqual({
      state: "stopped",
      managed: false,
      url: "http://localhost:3000",
    });
    expect((await fetch(`${base}/api/app/restart`, { method: "POST" })).status).toBe(409);

    await new Promise<void>((r) => server!.close(() => r()));
    const bare = await serve({ managed: () => true, running: () => true, start: async () => "" });
    expect((await fetch(`${bare}/api/app/status`)).status).toBe(404);
  });
});
