/**
 * Integration tests for Unwrap (#491): `POST /api/unwrap` (after `POST /api/wrap`) on the real Inspa server with a
 * design session, on a temp git copy of examples/ledgerly. No agent runs.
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
const invoices = fileURLToPath(new URL("../../../examples/ledgerly/", import.meta.url));
const PAGE = "src/billing/InvoicesPage.tsx";

let dir: string;
let server: InspaServer | undefined;
let agentRuns = 0;
const agent: AgentAdapter = {
  name: "never",
  run: async () => {
    agentRuns++;
    throw new Error("the agent must not run for an unwrap");
  },
};

const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
const read = (f: string) => readFileSync(join(dir, f), "utf8");
/** `file:line:col` of the first `needle` in `file`. */
function loc(file: string, needle: string): string {
  const lines = read(file).split(/\r?\n/);
  const i = lines.findIndex((l) => l.includes(needle));
  return `${file}:${i + 1}:${lines[i]!.indexOf(needle) + 1}`;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-unwrap-api-"));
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

describe("unwrap API (#491)", () => {
  it("unwraps the stack wrapping the two invoice buttons as one inspector step: byte for byte the original, and undo restores the stack", async () => {
    const original = read(PAGE);
    const wrapped = await post("/api/wrap", {
      items: [{ src: loc(PAGE, '<Button variant="secondary">Export</Button>') }, { src: loc(PAGE, "<Button>New invoice</Button>") }],
      route: "/",
    });
    expect(wrapped.status).toBe(200);
    const stack = ((await wrapped.json()) as { src: string }).src;
    const afterWrap = read(PAGE);

    const res = await post("/api/unwrap", { src: stack, route: "/" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, file: PAGE, files: [PAGE], tag: "div", count: 2, fragment: false, message: "Unwrap <div>", step: 2 });
    expect(read(PAGE)).toBe(original);
    // The answer's src is the first kept child, to select.
    expect(body.src).toBe(loc(PAGE, '<Button variant="secondary">Export</Button>'));
    expect(agentRuns).toBe(0);
    const s = (await (await get("/api/session")).json()) as { session: { steps: Array<{ kind: string; prompt?: string; files?: string[] }> } };
    expect(s.session.steps).toHaveLength(3);
    expect(s.session.steps[2]).toMatchObject({ kind: "inspector", prompt: "Unwrap <div>", files: [PAGE] });

    expect((await post("/api/undo")).status).toBe(200);
    expect(read(PAGE)).toBe(afterWrap);
  });

  it("refuses a component instance, a stale location and bad requests, changing nothing", async () => {
    const card = await post("/api/unwrap", { src: loc(PAGE, "<Card>") });
    expect(card.status).toBe(422);
    expect(await card.json()).toMatchObject({ ok: false, reason: "component" });
    const stale = await post("/api/unwrap", { src: `${PAGE}:999:1` });
    expect(stale.status).toBe(422);
    expect(await stale.json()).toMatchObject({ reason: "not-found" });
    expect((await post("/api/unwrap", { src: 3 })).status).toBe(400);
    expect((await get("/api/unwrap")).status).toBe(405);
    expect(git("status", "--porcelain")).toBe("");
    expect(agentRuns).toBe(0);
  });
});
