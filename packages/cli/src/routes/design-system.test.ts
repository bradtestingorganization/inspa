/**
 * GET/POST /api/design-system (#1509, DS-1): "Publish design system" builds the site on Ledgerly locally, through the
 * real server and its guard, and rebuilding after a token change picks up the new value.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readTokenModel, setTokenValueInCss, tokenGroup } from "@inspa/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startInspaServer, type InspaServer } from "../server.js";
import { DESIGN_SYSTEM_DIR } from "./design-system.js";

const fakeUi = fileURLToPath(new URL("../../test/fixtures/fake-ui/", import.meta.url));
const LEDGERLY = fileURLToPath(new URL("../../../../examples/ledgerly/", import.meta.url));

let root: string;
let server: InspaServer;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "inspa-ds-route-"));
  cpSync(LEDGERLY, root, { recursive: true, filter: (src) => !/node_modules|[\\/]\.inspa|[\\/]dist/.test(src) });
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:5173/", port: 0, projectRoot: root, fileWatch: false });
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

interface Reply {
  ok?: boolean;
  built?: boolean;
  dir?: string;
  files?: string[];
  error?: string;
}

function send(method: string, path: string): Promise<{ status: number; json: Reply }> {
  const headers = { host: `127.0.0.1:${server.port}`, "content-type": "application/json", "x-inspa-token": server.token };
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port: server.port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, json: text ? (JSON.parse(text) as Reply) : {} }));
    });
    req.on("error", fail);
    req.end(method === "POST" ? "{}" : undefined);
  });
}

describe("/api/design-system (#1509)", () => {
  it("builds the site on Ledgerly: tokens, every component and its Used on screens", async () => {
    expect((await send("GET", "/api/design-system")).json).toEqual({ built: false, dir: DESIGN_SYSTEM_DIR, files: [] });
    const built = await send("POST", "/api/design-system");
    expect(built.status).toBe(200);
    expect(built.json.ok).toBe(true);
    expect(built.json.files).toContain("index.html");
    expect(built.json.files).toContain("tokens.html");
    expect(built.json.files!.some((f) => f.startsWith("components/"))).toBe(true);
    const index = readFileSync(join(root, DESIGN_SYSTEM_DIR, "index.html"), "utf8");
    expect(index).toContain("Used on");
    const after = await send("GET", "/api/design-system");
    expect(after.json.built).toBe(true);
    expect(after.json.files).toEqual([...built.json.files!].sort());
  });

  it("rebuilding after a token change shows the new value", async () => {
    await send("POST", "/api/design-system");
    const token = readTokenModel(root).find((t) => tokenGroup(t) === "color" && t.format !== "json")!;
    const file = join(root, token.file);
    writeFileSync(file, setTokenValueInCss(readFileSync(file, "utf8"), token.name, "#abcdef"));
    expect(readFileSync(join(root, DESIGN_SYSTEM_DIR, "tokens.html"), "utf8")).not.toContain("#abcdef");
    await send("POST", "/api/design-system");
    expect(readFileSync(join(root, DESIGN_SYSTEM_DIR, "tokens.html"), "utf8")).toContain("#abcdef");
  });
});
