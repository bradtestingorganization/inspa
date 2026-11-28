/** GET/POST /api/static/handoff: the editor's "Send to engineers" for HTML/CSS projects. gh is never run. */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultRunner, type CommandRunner } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStaticProject } from "../static/project.js";
import { createStaticHandoffRoutes, STATIC_HANDOFF_PATH } from "./static-handoff.js";

let root = "";
let server: Server | null = null;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-static-route-"));
});
afterEach(async () => {
  await new Promise((r) => (server ? server.close(r) : r(undefined)));
  server = null;
  rmSync(root, { recursive: true, force: true });
});

const gh: string[][] = [];
const run: CommandRunner = async (cmd, args, opts) => {
  if (cmd === "gh" || args[0] === "push") {
    gh.push([cmd, ...args]);
    return { code: 0, stdout: "", stderr: "" };
  }
  return defaultRunner(cmd, args, opts);
};

async function serve(projectRoot: string): Promise<string> {
  const route = createStaticHandoffRoutes({ run, screenshot: null })({ appUrl: "http://x", projectRoot, editEnabled: true });
  server = createServer((req, res) => {
    if (!route(req, res, new URL(req.url ?? "/", "http://x").pathname)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const addr = server.address();
  return `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}${STATIC_HANDOFF_PATH}`;
}

describe(STATIC_HANDOFF_PATH, () => {
  it("says a React project is not HTML/CSS", async () => {
    const url = await serve(root);
    expect(await (await fetch(url)).json()).toEqual({ static: false });
  });

  it("lists the pages, writes and commits the package, and asks for the repository before telling anyone", async () => {
    const project = createStaticProject(root, "Acme").path;
    const url = await serve(project);
    expect(await (await fetch(url)).json()).toEqual({ static: true, pages: ["index.html", "pricing.html"] });

    const post = (body: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const refused = await post({ title: "Hero" });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toMatch(/Which repository/);
    expect((await post({})).status).toBe(400);

    const kept = await post({ title: "Hero", noSend: true });
    const body = (await kept.json()) as { rel: string; commit: string; pushed: boolean };
    expect(kept.status).toBe(200);
    expect(body.rel).toMatch(/^handoffs\/\d{4}-\d{2}-\d{2}-hero$/);
    expect(body.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(body.pushed).toBe(false);
    expect(gh).toEqual([]);
  });
});
