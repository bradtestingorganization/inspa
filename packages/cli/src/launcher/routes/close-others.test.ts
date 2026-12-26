// Opening a project closes the others, except one whose agent is still working.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import type { LauncherCall, LauncherContext } from "../server.js";
import { closeOthers } from "./devserver.js";
import { routes } from "./home.js";

const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function editor(status: string): Promise<string> {
  const server = createServer((_req, res) => res.end(JSON.stringify({ chats: [{ id: "c1", status }] })));
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

it("stops every other project but one with a run going", async () => {
  const stopped: string[] = [];
  const list = [
    { root: "/opened", editorUrl: await editor("done") },
    { root: "/idle", editorUrl: await editor("done") },
    { root: "/working", editorUrl: await editor("running") },
    { root: "/gone", editorUrl: "http://127.0.0.1:1/" },
  ];
  const launcher = { state: new Map(), onClose: () => undefined, sessions: { list: () => list, stop: async (root: string) => void stopped.push(root) } };
  await closeOthers(launcher as unknown as LauncherContext, "/opened");
  expect(stopped).toEqual(["/idle", "/gone"]);
});

it("leaves the projects that have a tab running, until their tab is closed", async () => {
  const stopped: string[] = [];
  const list = [
    { root: "/opened", editorUrl: await editor("done") },
    { root: "/tab", editorUrl: await editor("done") },
  ];
  const launcher = { state: new Map(), onClose: () => undefined, sessions: { list: () => list, stop: async (root: string) => void stopped.push(root) } };
  const tabs = (paths: unknown) =>
    routes.find((r) => r.path === "/api/launcher/home/tabs")!.handle({ json: async () => ({ paths }), launcher } as unknown as LauncherCall);
  await tabs(["/tab"]);
  await closeOthers(launcher as unknown as LauncherContext, "/opened");
  expect(stopped).toEqual([]);
  await tabs([]);
  await closeOthers(launcher as unknown as LauncherContext, "/opened");
  expect(stopped).toEqual(["/tab"]);
  await expect(tabs("/tab")).rejects.toMatchObject({ status: 400 });
});

it("closes one project from Home, but not under a working agent unless told to", async () => {
  const stopped: string[] = [];
  const list = [
    { root: "/idle", editorUrl: await editor("done") },
    { root: "/working", editorUrl: await editor("running") },
  ];
  const launcher = { state: new Map(), onClose: () => undefined, sessions: { list: () => list, stop: async (root: string) => void stopped.push(root) } };
  const close = (body: unknown) =>
    routes.find((r) => r.path === "/api/launcher/home/close")!.handle({ json: async () => body, launcher } as unknown as LauncherCall);
  await close({ path: "/idle" });
  await expect(close({ path: "/working" })).rejects.toMatchObject({ status: 409 });
  expect(stopped).toEqual(["/idle"]);
  await close({ path: "/working", stop: true });
  expect(stopped).toEqual(["/idle", "/working"]);
  await expect(close({ path: "idle" })).rejects.toMatchObject({ status: 400 });
});
