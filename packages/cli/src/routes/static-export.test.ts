/** GET/POST /api/static/export: Export → Zip (and the other targets) for HTML/CSS projects (#381). */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { EXPORT_TARGETS, readZip } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStaticProject } from "../static/project.js";
import { createStaticExportRoutes, STATIC_EXPORT_PATH } from "./static-export.js";

let root = "";
let server: Server | null = null;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-static-export-"));
});
afterEach(async () => {
  await new Promise((r) => (server ? server.close(r) : r(undefined)));
  server = null;
  rmSync(root, { recursive: true, force: true });
});

async function serve(projectRoot: string | undefined): Promise<string> {
  const route = createStaticExportRoutes({ appUrl: "http://x", ...(projectRoot ? { projectRoot } : {}), editEnabled: true });
  server = createServer((req, res) => {
    if (!route(req, res, new URL(req.url ?? "/", "http://x").pathname)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const addr = server.address();
  return `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}${STATIC_EXPORT_PATH}`;
}

const post = (url: string, body?: string) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, ...(body !== undefined ? { body } : {}) });

describe(STATIC_EXPORT_PATH, () => {
  it("lists the served targets for an HTML/CSS project, and none for a React one", async () => {
    const project = createStaticProject(root, "Acme").path;
    expect(await (await fetch(await serve(project))).json()).toEqual({ static: true, targets: [...EXPORT_TARGETS] });
    await new Promise((r) => server!.close(r));
    expect(await (await fetch(await serve(root))).json()).toEqual({ static: false, targets: [] });
  });

  it("downloads the site as a zip named after the folder: the template's pages and styles, no partials or runtime", async () => {
    const url = await serve(createStaticProject(root, "Acme").path);
    for (const body of [undefined, "{}", JSON.stringify({ target: "zip" })]) {
      const res = await post(url, body);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/zip");
      expect(res.headers.get("content-disposition")).toBe('attachment; filename="acme.zip"');
      expect(JSON.parse(decodeURIComponent(res.headers.get("x-inspa-export-warnings") ?? ""))).toEqual([]);
      const zip = Buffer.from(await res.arrayBuffer());
      expect(res.headers.get("content-length")).toBe(String(zip.length));
      const entries = readZip(zip);
      expect(entries.map((e) => e.path)).toEqual(["index.html", "pricing.html", "styles/base.css", "styles/components.css", "styles/tokens.css"]);
      const index = entries.find((e) => e.path === "index.html")!.data.toString("utf8");
      expect(index).not.toMatch(/<html-include/);
      expect(index).toMatch(/<header/);
    }
  });

  it("adds the shared sections as web components for target web-components", async () => {
    const url = await serve(createStaticProject(root, "Acme").path);
    const res = await post(url, JSON.stringify({ target: "web-components" }));
    expect(res.status).toBe(200);
    const paths = readZip(Buffer.from(await res.arrayBuffer())).map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining(["index.html", "styles/tokens.css", "components/index.js", "components/site-header.js"]));
  });

  it("refuses an unknown target, a body that is not JSON, other methods and a project that is not HTML/CSS", async () => {
    const url = await serve(createStaticProject(root, "Acme").path);
    const unknown = await post(url, JSON.stringify({ target: "figma-QX9" }));
    expect(unknown.status).toBe(400);
    const error = ((await unknown.json()) as { error: string }).error;
    expect(error).toMatch(/Unknown export target/);
    expect(error).not.toMatch(/QX9/);
    expect((await post(url, "{not json")).status).toBe(400);
    expect((await fetch(url, { method: "PUT", body: "{}" })).status).toBe(405);
    await new Promise((r) => server!.close(r));
    expect((await post(await serve(root), "{}")).status).toBe(409);
    await new Promise((r) => server!.close(r));
    expect((await post(await serve(undefined), "{}")).status).toBe(404);
  });
});
