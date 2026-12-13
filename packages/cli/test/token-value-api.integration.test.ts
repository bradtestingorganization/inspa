/**
 * Integration tests for Edit a token's value (#423): `POST /api/tokens/value` on the
 * real Inspa server with a design session, on a temp git copy of examples/ledgerly. No agent runs.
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
const TOKENS = "src/tokens.css";

let dir: string;
let server: InspaServer | undefined;
let agentRuns = 0;
const agent: AgentAdapter = {
  name: "never",
  run: async () => {
    agentRuns++;
    throw new Error("the agent must not run to edit a token");
  },
};

const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
const read = (f: string) => readFileSync(join(dir, f), "utf8");
// examples/ledgerly committed once per file, copied per test (#432).
const invoicesRepo = useLedgerlyRepo("inspa-token-value-api-");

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

describe("token value API (#423)", () => {
  it("changes one line of the tokens file as a `tokens` step that undo reverts", async () => {
    const original = read(TOKENS);
    const res = await post("/api/tokens/value", { name: "--color-accent", value: "#ff3366" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      name: "--color-accent",
      value: "#ff3366",
      previous: "#2b59ff",
      tokensFile: TOKENS,
      message: "Changed token accent",
      step: 1,
    });
    const diff = git("diff", "--numstat");
    expect(diff.trim()).toBe(`1\t1\t${TOKENS}`);
    expect(read(TOKENS)).toContain("  --color-accent: #ff3366;");
    const s = (await (await get("/api/session")).json()) as { session: { steps: Array<{ kind: string; files?: string[] }> } };
    // #1937: History's title names the token; the values are the step's before and after, for the detail view.
    expect(s.session.steps[1]).toMatchObject({
      kind: "tokens",
      prompt: "Changed token accent",
      tokens: ["--color-accent"],
      before: "#2b59ff",
      after: "#ff3366",
      files: [TOKENS],
    });
    expect(agentRuns).toBe(0);

    expect((await post("/api/undo")).status).toBe(200);
    expect(read(TOKENS)).toBe(original);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("refuses bad and unknown tokens, changing nothing", async () => {
    expect((await post("/api/tokens/value", { name: "color", value: "#fff" })).status).toBe(400);
    expect((await post("/api/tokens/value", { name: "--color-accent", value: "red; --x: 1" })).status).toBe(400);
    const missing = await post("/api/tokens/value", { name: "--color-nope", value: "#fff" });
    expect(missing.status).toBe(422);
    expect(await missing.json()).toMatchObject({ ok: false, reason: "not-found" });
    expect((await get("/api/tokens/value")).status).toBe(405);
    expect(git("status", "--porcelain")).toBe("");
  });

  it("with mode: dark, changes only the dark block's declaration (one Undo); no mode is unchanged", async () => {
    const original = read(TOKENS);
    const modes = await get("/api/tokens/modes?name=--color-accent");
    expect(modes.status).toBe(200);
    expect(await modes.json()).toEqual({
      name: "--color-accent",
      modes: [
        { mode: "base", value: "#2b59ff", file: TOKENS, line: 17 },
        { mode: "dark", value: "#5b7cff", file: TOKENS, line: 64 },
      ],
    });
    const res = await post("/api/tokens/value", { name: "--color-accent", value: "#8899ff", mode: "dark" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      mode: "dark",
      previous: "#5b7cff",
      tokensFile: TOKENS,
      message: "Changed token accent (dark)",
      step: 1,
    });
    const s = (await (await get("/api/session")).json()) as { session: { steps: unknown[] } };
    expect(s.session.steps).toHaveLength(2);
    expect(s.session.steps[1]).toMatchObject({ kind: "tokens", prompt: "Changed token accent (dark)", before: "#5b7cff", after: "#8899ff" });
    expect(git("diff", "--numstat").trim()).toBe(`1\t1\t${TOKENS}`);
    expect(read(TOKENS)).toContain("  --color-accent: #2b59ff;");
    expect(read(TOKENS)).toContain("  --color-accent: #8899ff;");
    expect((await post("/api/undo")).status).toBe(200);
    // Undo restores through git, which may write CRLF on a Windows checkout: compare the text.
    const undone = read(TOKENS);
    expect(undone.replace(/\r\n/g, "\n")).toBe(original);
    const bad = await post("/api/tokens/value", { name: "--color-accent", value: "#fff", mode: "no such mode" });
    expect(bad.status).toBe(400);
    const none = await post("/api/tokens/value", { name: "--color-accent", value: "#fff", mode: "ocean" });
    expect(none.status).toBe(422);
    expect(await none.json()).toMatchObject({ ok: false, reason: "no-mode" });
    expect(read(TOKENS)).toBe(undone);
  });
});
