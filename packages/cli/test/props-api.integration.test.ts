/**
 * Integration tests for instance props (#212): `GET /api/props` and `POST /api/prop-edit` on the
 * real Inspa server with a design session, on a temp git copy of examples/invoices. No agent runs.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentAdapter } from "@inspa/core";
import { createSessionState, startInspaServer, type InspaServer } from "../src/index.js";
import { useInvoicesRepo } from "./fixtures/invoices-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const PAGE = "src/billing/InvoicesPage.tsx";

let dir: string;
let server: InspaServer | undefined;
let agentRuns = 0;
const agent: AgentAdapter = {
  name: "never",
  run: async () => {
    agentRuns++;
    throw new Error("the agent must not run for a prop edit");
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

// examples/invoices committed once per file, copied per test (#432).
const invoicesRepo = useInvoicesRepo("inspa-props-api-");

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

describe("instance props API (#212)", () => {
  it("changes one call site's prop as an `inspector` session step that undo reverts", async () => {
    const src = loc(PAGE, '<Button variant="secondary">Export</Button>');
    const original = read(PAGE);
    expect(await (await get(`/api/props?src=${encodeURIComponent(src)}`)).json()).toMatchObject({
      tag: "Button",
      props: [{ name: "variant", kind: "string", value: "secondary" }],
      spreads: [],
      src,
    });

    const res = await post("/api/prop-edit", { src, name: "variant", value: { kind: "string", value: "primary" }, expect: "secondary" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { files: string[]; diffs: Array<{ diff: string }>; message: string; step: number };
    expect(body).toMatchObject({ ok: true, file: PAGE, files: [PAGE], message: '<Button> variant: "secondary" → "primary"', step: 1 });
    expect(read(PAGE)).toBe(original.replace('<Button variant="secondary">Export', '<Button variant="primary">Export'));
    // Only that line changed: the other secondary button is untouched.
    expect(read(PAGE)).toContain('<Button variant="secondary">Try again</Button>');
    expect(agentRuns).toBe(0);

    const s = (await (await get("/api/session")).json()) as { session: { cur: number; steps: Array<{ kind: string; prompt?: string; files?: string[] }> } };
    expect(s.session.steps[1]).toMatchObject({ kind: "inspector", prompt: '<Button> variant: "secondary" → "primary"', files: [PAGE] });

    const added = await post("/api/prop-edit", { src: loc(PAGE, "<Button>New invoice</Button>"), name: "disabled", value: { kind: "boolean", value: true }, expect: null });
    expect(added.status).toBe(200);
    expect(read(PAGE)).toContain("<Button disabled>New invoice</Button>");

    expect((await post("/api/undo")).status).toBe(200);
    expect((await post("/api/undo")).status).toBe(200);
    expect(read(PAGE)).toBe(original);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("refuses unchanged, stale and bad requests, changing nothing", async () => {
    const src = loc(PAGE, '<Button variant="secondary">Export</Button>');
    const same = await post("/api/prop-edit", { src, name: "variant", value: { kind: "string", value: "secondary" } });
    expect(same.status).toBe(422);
    expect(await same.json()).toMatchObject({ ok: false, reason: "unchanged" });
    const stale = await post("/api/prop-edit", { src, name: "variant", value: { kind: "string", value: "primary" }, expect: "ghost" });
    expect(stale.status).toBe(422);
    expect(await stale.json()).toMatchObject({ reason: "stale" });
    const missing = await post("/api/prop-edit", { src: `${PAGE}:1:1`, name: "variant", value: { kind: "string", value: "primary" } });
    expect(missing.status).toBe(422);
    expect(await missing.json()).toMatchObject({ reason: "not-found" });

    expect((await post("/api/prop-edit", { src, name: "variant" })).status).toBe(400);
    expect((await post("/api/prop-edit", { src, value: { kind: "remove" } })).status).toBe(400);
    expect((await get("/api/props")).status).toBe(400);
    expect(git("status", "--porcelain")).toBe("");
    expect(agentRuns).toBe(0);
  });
});
