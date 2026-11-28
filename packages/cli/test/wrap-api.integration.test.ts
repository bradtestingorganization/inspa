/**
 * Integration tests for Wrap in stack (#367): `POST /api/wrap` on the real Inspa server with a
 * design session, on a temp git copy of examples/ledgerly. No agent runs.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentAdapter } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer } from "../src/index.js";
import { useLedgerlyRepo } from "./fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const PAGE = "src/billing/InvoicesPage.tsx";

let dir: string;
let server: InspaServer | undefined;
let agentRuns = 0;
const agent: AgentAdapter = {
  name: "never",
  run: async () => {
    agentRuns++;
    throw new Error("the agent must not run for a wrap");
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

// examples/ledgerly committed once per file, copied per test (#432).
const invoicesRepo = useLedgerlyRepo("inspa-wrap-api-");

beforeEach(async () => {
  dir = invoicesRepo();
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
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const headers = () => ({ "content-type": "application/json", origin: new URL(server!.url).origin });
const post = (path: string, body: unknown = {}) =>
  fetch(new URL(path, server!.url), { method: "POST", headers: headers(), body: JSON.stringify(body) });
const get = (path: string) => fetch(new URL(path, server!.url), { headers: headers() });

describe("wrap in stack API (#367)", () => {
  it("wraps New invoice + Export in one flex div with a gap token, as one inspector step that undo reverts", async () => {
    const original = read(PAGE);
    const exp = loc(PAGE, '<Button variant="secondary">Export</Button>');
    const neu = loc(PAGE, "<Button>New invoice</Button>");
    const res = await post("/api/wrap", {
      items: [
        { src: neu, rect: { x: 600, y: 20, width: 110, height: 36 } },
        { src: exp, rect: { x: 500, y: 20, width: 92, height: 36 } },
      ],
      route: "/",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, file: PAGE, files: [PAGE], tag: "div", count: 2, direction: "row", gap: "--space-2", message: "Wrap 2 elements in <div>", step: 1 });
    const after = read(PAGE);
    expect(after).toContain(
      [
        '            <div style={{ display: "flex", flexDirection: "row", gap: "var(--space-2)" }}>',
        '              <Button variant="secondary">Export</Button>',
        "              <Button>New invoice</Button>",
        "            </div>",
      ].join("\n"),
    );
    // The answer's src is the new container.
    expect(body.src).toBe(loc(PAGE, '<div style={{ display: "flex"'));
    expect(agentRuns).toBe(0);
    const s = (await (await get("/api/session")).json()) as { session: { steps: Array<{ kind: string; prompt?: string; files?: string[] }> } };
    expect(s.session.steps).toHaveLength(2);
    expect(s.session.steps[1]).toMatchObject({ kind: "inspector", prompt: "Wrap 2 elements in <div>", files: [PAGE] });

    expect((await post("/api/undo")).status).toBe(200);
    expect(read(PAGE)).toBe(original);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("refuses non-siblings, a single element and bad requests, changing nothing", async () => {
    const exp = loc(PAGE, '<Button variant="secondary">Export</Button>');
    const notSib = await post("/api/wrap", { items: [{ src: exp }, { src: loc(PAGE, "<Card>") }] });
    expect(notSib.status).toBe(422);
    expect(await notSib.json()).toMatchObject({ ok: false, reason: "not-siblings" });
    const one = await post("/api/wrap", { items: [{ src: exp }] });
    expect(one.status).toBe(422);
    expect(await one.json()).toMatchObject({ reason: "too-few" });
    const files = await post("/api/wrap", { items: [{ src: exp }, { src: "src/App.tsx:3:3" }] });
    expect(await files.json()).toMatchObject({ reason: "different-files" });
    expect((await post("/api/wrap", { items: "x" })).status).toBe(400);
    expect(git("status", "--porcelain")).toBe("");
    expect(agentRuns).toBe(0);
  });
});
