// Opening a project closes the others, except one whose agent is still working.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import type { LauncherContext } from "../server.js";
import { closeOthers } from "./devserver.js";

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
