/**
 * Integration tests for Detach instance (#495): `POST /api/detach` on the real Inspa server with a design
 * session, on a temp git copy of examples/invoices. No agent runs.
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
const PAGE = "src/billing/InvoicesPage.tsx";

let dir: string;
let server: InspaServer | undefined;
let agentRuns = 0;
const agent: AgentAdapter = {
  name: "never",
  run: async () => {
    agentRuns++;
    throw new Error("the agent must not run for a detach");
  },
};

const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
const read = (f: string) => readFileSync(join(dir, f), "utf8");
/** `file:line:col` of the `nth` (1-based) `needle` in `file`. */
function loc(file: string, needle: string, nth = 1): string {
  const lines = read(file).split(/\r?\n/);
  let i = -1;
  for (let k = 0; k < nth; k++) i = lines.findIndex((l, j) => j > i && l.includes(needle));
  return `${file}:${i + 1}:${lines[i]!.indexOf(needle) + 1}`;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "inspa-detach-api-"));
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

describe("detach API (#495)", () => {
  it("inlines one StateMessage as plain JSX in one inspector step; the other usage keeps the component; undo restores it", async () => {
    const original = read(PAGE);
    const res = await post("/api/detach", { src: loc(PAGE, "<StateMessage", 2), route: "/" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, file: PAGE, files: [PAGE], tag: "StateMessage", componentFile: "src/components/StateMessage.tsx", message: "Detach <StateMessage>", step: 1 });
    const after = read(PAGE);
    expect(after).toContain(`<div className="state-message state-message--neutral" role="status">`);
    expect(after).toContain(`<p className="state-message__title">No invoices yet</p>`);
    // The error state's StateMessage is untouched and still imported.
    expect(after).toContain(`<StateMessage\n            tone="danger"`);
    expect(after).toContain(`import { StateMessage } from "../components/StateMessage.js";`);
    expect(after).toContain(`import "../components/StateMessage.css";`);
    expect(body.src).toBe(loc(PAGE, `<div className="state-message state-message--neutral"`));
    expect(read("src/components/StateMessage.tsx")).toBe(readFileSync(join(invoices, "src/components/StateMessage.tsx"), "utf8"));
    expect(agentRuns).toBe(0);
    const s = (await (await get("/api/session")).json()) as { session: { steps: Array<{ kind: string; prompt?: string; files?: string[] }> } };
    expect(s.session.steps[1]).toMatchObject({ kind: "inspector", prompt: "Detach <StateMessage>", files: [PAGE] });

    expect((await post("/api/undo")).status).toBe(200);
    expect(read(PAGE)).toBe(original);
  });

  it("refuses what it can't inline safely, a stale location and bad requests, changing nothing", async () => {
    const card = await post("/api/detach", { src: loc(PAGE, "<Card>") });
    expect(card.status).toBe(422);
    const cardBody = (await card.json()) as { reason: string; error: string };
    expect(cardBody.reason).toBe("spread");
    expect(cardBody.error).toMatch(/Prompt the agent/);
    const pill = await post("/api/detach", { src: loc("src/billing/InvoiceTable.tsx", "<StatusPill") });
    expect(pill.status).toBe(422);
    expect(await pill.json()).toMatchObject({ reason: "local" });
    const div = await post("/api/detach", { src: loc(PAGE, '<div className="invoice-summary">') });
    expect(await div.json()).toMatchObject({ reason: "not-instance" });
    const stale = await post("/api/detach", { src: `${PAGE}:999:1` });
    expect(stale.status).toBe(422);
    expect(await stale.json()).toMatchObject({ reason: "not-found" });
    expect((await post("/api/detach", { src: 3 })).status).toBe(400);
    expect((await get("/api/detach")).status).toBe(405);
    expect(git("status", "--porcelain")).toBe("");
    expect(agentRuns).toBe(0);
  });
});
