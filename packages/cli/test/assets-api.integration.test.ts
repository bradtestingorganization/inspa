/**
 * Integration tests for asset drop (#296): `GET/POST /api/assets` and `POST /api/edit` with an
 * `asset` on the real Inspa server with a design session and the FakeAgent, on a temp git
 * copy of examples/ledgerly.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, firstJsxLine } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer } from "../src/index.js";
import { useLedgerlyRepo } from "./fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const FILE = "src/billing/InvoiceTable.tsx";
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>';
const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64");

let dir: string;
let server: InspaServer | undefined;
let line: number;

const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
const read = (f: string) => readFileSync(join(dir, f), "utf8");

// examples/ledgerly committed once per file, copied per test (#432).
const invoicesRepo = useLedgerlyRepo("inspa-assets-api-");

beforeEach(async () => {
  dir = invoicesRepo();
  line = firstJsxLine(read(FILE));
  const session = createSessionState(dir);
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://localhost:5999/",
    port: 0,
    edit: { root: dir, agent: new FakeAgent(), session },
    api: async (req, res) => session.handle(req, res),
  });
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const headers = () => ({ "content-type": "application/json", origin: new URL(server!.url).origin });
const post = (path: string, body: unknown) =>
  fetch(new URL(path, server!.url), { method: "POST", headers: headers(), body: JSON.stringify(body) });
const get = (path: string) => fetch(new URL(path, server!.url), { headers: headers() });

type Steps = { session: { cur: number; steps: Array<{ kind: string; prompt?: string; summary?: string; files?: string[] }> } };

describe("asset drop API (#296)", () => {
  it("reports the assets folder (default src/assets, then config)", async () => {
    expect(await (await get("/api/assets")).json()).toEqual({ folder: "src/assets", source: "default", kind: "bundled" });
    writeFileSync(join(dir, "inspa.config.json"), JSON.stringify({ assets: "public/icons" }));
    expect(await (await get("/api/assets")).json()).toEqual({ folder: "public/icons", source: "config", kind: "public" });
  });

  it("Add writes the file under a new name, never overwrites, and is its own session step", async () => {
    const r1 = await post("/api/assets", { name: "My Logo.svg", mediaType: "image/svg+xml", data: b64(SVG) });
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({ ok: true, path: "src/assets/my-logo.svg", folder: { folder: "src/assets" } });
    expect(read("src/assets/my-logo.svg")).toBe(SVG);

    const r2 = await post("/api/assets", { name: "my logo.svg", mediaType: "image/svg+xml", data: b64(SVG.replace("r=\"6\"", "r=\"4\"")) });
    expect(await r2.json()).toMatchObject({ ok: true, path: "src/assets/my-logo-2.svg" });
    expect(read("src/assets/my-logo.svg")).toBe(SVG);

    const s = (await (await get("/api/session")).json()) as Steps;
    expect(s.session.steps.at(-1)).toMatchObject({ kind: "manual", files: ["src/assets/my-logo-2.svg"] });
  });

  it("rejects an SVG with a script or event handler, and a file over 2 MB", async () => {
    const bad = await post("/api/assets", { name: "x.svg", mediaType: "image/svg+xml", data: b64('<svg onload="alert(1)"></svg>') });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/event handler/);
    const script = await post("/api/edit", {
      selection: { src: `${FILE}:${line}:5` },
      prompt: "use it",
      asset: { name: "x.svg", mediaType: "image/svg+xml", data: b64("<svg><script>alert(1)</script></svg>") },
    });
    expect(script.status).toBe(400);
    expect(((await script.json()) as { error: string }).error).toMatch(/<script>/);
    const big = await post("/api/assets", { name: "big.png", mediaType: "image/png", data: b64(Buffer.alloc(2 * 1024 * 1024 + 1)) });
    expect(big.status).toBe(400);
    expect(((await big.json()) as { error: string }).error).toMatch(/at most 2\.0 MB/);
    expect(existsSync(join(dir, "src/assets"))).toBe(false);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("Use here adds the file and runs the agent edit with its path: both are in the step, the session diff and Undo", async () => {
    const res = await post("/api/edit", {
      selection: { src: `${FILE}:${line}:5`, component: "InvoiceTable" },
      prompt: "Use the new asset here",
      asset: { name: "Star.svg", mediaType: "image/svg+xml", data: b64(SVG) },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { files: string[]; message: string };
    expect(body.files.sort()).toEqual([FILE, "src/assets/star.svg"].sort());
    expect(body.message).toContain('data-inspa-asset="src/assets/star.svg"');
    expect(read("src/assets/star.svg")).toBe(SVG);
    expect(read(FILE)).toContain('data-inspa-asset="src/assets/star.svg"');

    const s = (await (await get("/api/session")).json()) as Steps;
    expect(s.session.steps.at(-1)).toMatchObject({ kind: "prompt", prompt: "Use the new asset here" });
    expect(s.session.steps.at(-1)!.files!.sort()).toEqual([FILE, "src/assets/star.svg"].sort());

    // The session handoff's file list (the PR's files) has both.
    const d = (await (await get("/api/session/diff?exclude=")).json()) as { diffs: Array<{ file: string; status: string }> };
    expect(d.diffs.map((x) => x.file).sort()).toEqual([FILE, "src/assets/star.svg"].sort());

    expect((await post("/api/undo", {})).status).toBe(200);
    expect(existsSync(join(dir, "src/assets/star.svg"))).toBe(false);
    expect(git("status", "--porcelain")).toBe("");
  });
});
