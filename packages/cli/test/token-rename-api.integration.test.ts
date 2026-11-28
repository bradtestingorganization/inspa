/**
 * Integration tests for Rename a token (#454): `GET`/`POST /api/tokens/rename` on the
 * real Inspa server with a design session, on a temp git copy of examples/invoices. No agent runs.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentAdapter } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer } from "../src/index.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const invoices = fileURLToPath(new URL("../../../examples/invoices/", import.meta.url));
const TOKENS = "src/tokens.css";

let dir: string;
let server: InspaServer | undefined;
let agentRuns = 0;
const agent: AgentAdapter = {
  name: "never",
  run: async () => {
    agentRuns++;
    throw new Error("the agent must not run to rename a token");
  },
};

const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
const read = (f: string) => readFileSync(join(dir, f), "utf8");
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-token-rename-api-"));
  cpSync(invoices, dir, {
    recursive: true,
    filter: (src) => !/[\\/](node_modules|dist)([\\/]|$)/.test(src.slice(invoices.length - 1)),
  });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  agentRuns = 0;
  const session = createSessionState(dir);
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://localhost:5999/",
    port: 0,
    edit: { root: dir, agent, session },
    api: async (req, res) => session.handle(req, res),
  });
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const headers = () => ({ "content-type": "application/json", origin: new URL(server!.url).origin });
const post = (path: string, body: unknown = {}) =>
  fetch(new URL(path, server!.url), { method: "POST", headers: headers(), body: JSON.stringify(body) });
const get = (path: string) => fetch(new URL(path, server!.url), { headers: headers() });

describe("token rename API (#454)", () => {
  it("previews, then renames the definition and every reference as one `tokens` step that undo reverts", async () => {
    const before = git("ls-files", "-s");
    const originals = new Map<string, string>();
    const preview = await get("/api/tokens/rename?from=--color-accent&to=--color-brand");
    expect(preview.status).toBe(200);
    const plan = (await preview.json()) as { files: string[]; changes: Array<{ file: string; after: string }>; truncated: boolean };
    expect(plan.truncated).toBe(false);
    expect(plan.files).toEqual(expect.arrayContaining([TOKENS, "src/tokens.json", "src/components/Button.css"]));
    expect(plan.changes.every((c) => !c.after.includes("--color-accent"))).toBe(true);
    for (const f of plan.files) originals.set(f, read(f));
    expect(git("status", "--porcelain")).toBe("");

    const res = await post("/api/tokens/rename", { from: "--color-accent", to: "--color-brand" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; files: string[]; step: number; message: string };
    expect(body).toMatchObject({ ok: true, files: plan.files, step: 1 });
    expect(body.message).toBe(`Design system: renamed --color-accent → --color-brand (${plan.files.length} files)`);
    expect(read(TOKENS)).toContain("  --color-brand: #2b59ff;");
    expect(read(TOKENS)).toContain("  --color-accent-hover: #1f47e0;"); // a longer name is untouched
    expect(JSON.parse(read("src/tokens.json"))).toMatchObject({ "color-brand": "#2b59ff", "color-accent-hover": "#1f47e0" });
    expect(read("src/components/Button.css")).toContain("var(--color-brand)");
    expect(git("diff", "--name-only").trim().split("\n").sort()).toEqual([...plan.files].sort());
    const s = (await (await get("/api/session")).json()) as { session: { steps: Array<{ kind: string; files?: string[] }> } };
    expect(s.session.steps[1]!.kind).toBe("tokens");
    expect([...(s.session.steps[1]!.files ?? [])].sort()).toEqual([...plan.files].sort());
    expect(agentRuns).toBe(0);

    expect((await post("/api/undo")).status).toBe(200);
    for (const [f, text] of originals) expect(read(f)).toBe(text);
    expect(git("status", "--porcelain")).toBe("");
    expect(git("ls-files", "-s")).toBe(before);
  });

  it("refuses bad, unknown and taken names, changing nothing", async () => {
    expect((await post("/api/tokens/rename", { from: "--color-accent", to: "brand" })).status).toBe(400);
    expect((await post("/api/tokens/rename", { from: "--color-accent", to: "--color-accent" })).status).toBe(400);
    const taken = await post("/api/tokens/rename", { from: "--color-accent", to: "--color-ink" });
    expect(taken.status).toBe(422);
    expect(await taken.json()).toMatchObject({ ok: false, reason: "taken" });
    expect((await get("/api/tokens/rename?from=--color-nope&to=--color-x")).status).toBe(422);
    expect((await fetch(new URL("/api/tokens/rename", server!.url), { method: "PUT", headers: headers() })).status).toBe(405);
    expect(git("status", "--porcelain")).toBe("");
  });
});
