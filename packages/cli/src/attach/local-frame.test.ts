import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DevServerStarter } from "@inspa/core";
import { createLocalFrame, LOCAL_FRAME_PATH, type LocalFrame } from "./local-frame.js";
import type { FrameUpdates } from "./frame-updates.js";

const local: FrameUpdates = { via: "local", preview: "https://preview.example.dev", command: "npm run dev", message: "Edits are saved to this folder." };
const redeploy: FrameUpdates = { via: "redeploy", preview: "https://preview.example.dev", message: "No local dev server: it has no dev script." };

/** A starter that never spawns: counts starts and stops. */
function fakeStarter(fail?: Error) {
  const calls = { started: [] as { cwd: string; port: number }[], stopped: 0 };
  const starter: DevServerStarter = async ({ cwd, port }) => {
    calls.started.push({ cwd, port });
    await new Promise((r) => setTimeout(r, 5));
    if (fail) throw fail;
    return { url: `http://127.0.0.1:${port}`, stop: async () => void calls.stopped++ };
  };
  return { starter, calls };
}

let server: Server | undefined;
afterEach(async () => {
  await new Promise((r) => (server ? server.close(r) : r(undefined)));
  server = undefined;
});

/** Serve `frame.handle` and send one request to it. */
async function send(frame: LocalFrame, method: string, path = LOCAL_FRAME_PATH): Promise<{ status: number; body: Record<string, unknown> }> {
  server ??= createServer((req, res) => {
    void frame.handle(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end("{}");
    });
  });
  if (!server.listening) await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method }, (res) => {
      let text = "";
      res.on("data", (c: Buffer) => (text += c.toString()));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text || "{}") as Record<string, unknown> }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("createLocalFrame (#851)", () => {
  it("starts the clone's dev server on request only, once, and says its URL in frameUpdates", async () => {
    const { starter, calls } = fakeStarter();
    const out = vi.fn();
    const frame = createLocalFrame({ cwd: "/clone", frameUpdates: local, startDevServer: starter, port: async () => 4321, out });
    expect(calls.started).toEqual([]);
    expect(frame.frameUpdates()).toEqual(local);
    expect((await send(frame, "GET")).body).toEqual({ running: false });

    const [a, b] = await Promise.all([send(frame, "POST"), send(frame, "POST")]);
    expect(a).toEqual({ status: 200, body: { url: "http://127.0.0.1:4321" } });
    expect(b).toEqual(a);
    expect(calls.started).toEqual([{ cwd: "/clone", port: 4321 }]);
    expect(frame.frameUpdates()).toEqual({ ...local, local: { url: "http://127.0.0.1:4321" } });
    expect((await send(frame, "GET")).body).toEqual({ running: true, url: "http://127.0.0.1:4321" });
    expect(out).toHaveBeenCalledWith(expect.stringContaining("http://127.0.0.1:4321 shows edits at once"));

    await frame.close();
    await frame.close();
    expect(calls.stopped).toBe(1);
    expect(frame.frameUpdates()).toEqual(local);
  });

  it("refuses (409) a preview whose clone can't run a dev server, a dev server, and an app opened directly", async () => {
    for (const [frameUpdates, startDevServer, says] of [
      [redeploy, fakeStarter().starter, "no dev script"],
      [undefined, fakeStarter().starter, "not a deployed preview"],
      [local, undefined, "without the Inspa proxy"],
    ] as const) {
      const frame = createLocalFrame({ cwd: "/clone", frameUpdates, startDevServer, port: async () => 1 });
      const res = await send(frame, "POST");
      expect(res.status).toBe(409);
      expect(String(res.body.error)).toContain(says);
      expect(frame.frameUpdates()).toEqual(frameUpdates);
      await new Promise((r) => server!.close(r));
      server = undefined;
    }
  });

  it("answers 502 with the reason when the start fails, and tries again on the next request", async () => {
    const failing = fakeStarter(new Error("npm run dev exited with code 1"));
    let starter: DevServerStarter = failing.starter;
    const frame = createLocalFrame({ cwd: "/clone", frameUpdates: local, startDevServer: (o) => starter(o), port: async () => 4000 });
    const first = await send(frame, "POST");
    expect(first.status).toBe(502);
    expect(String(first.body.error)).toContain("npm run dev exited with code 1");
    const ok = fakeStarter();
    starter = ok.starter;
    expect((await send(frame, "POST")).status).toBe(200);
    expect(ok.calls.started).toHaveLength(1);
    await frame.close();
    expect(ok.calls.stopped).toBe(1);
  });

  it("stops a server that finishes starting after close, and leaves other paths alone", async () => {
    const { starter, calls } = fakeStarter();
    const frame = createLocalFrame({ cwd: "/clone", frameUpdates: local, startDevServer: starter, port: async () => 4001 });
    const started = frame.start();
    await frame.close();
    await expect(started).rejects.toThrow("stopping");
    expect(calls.stopped).toBe(1);
    expect((await send(frame, "GET", "/api/config")).status).toBe(404);
  });
});
