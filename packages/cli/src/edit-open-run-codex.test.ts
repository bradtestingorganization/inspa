// Open runs on Codex (OP-5, #1448): `POST /api/edit` with nothing selected (`target: { kind: "open" }`) on a copy of the
// demo app (ledgerly), with the agent set to OpenAI Codex replaying recorded-format streams (no real agent): the read-only
// plan turn (fixtures/codex-sdk-0.167.0-open-plan.jsonl), then the scoped edit (codex-sdk-0.167.0-open-edit.jsonl,
// whose file change the stub makes on disk when it replays it). The stream is the plan, then the edit; no refusal.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { OpenAIAgent, type CodexEvent, type CodexLike, type CodexThreadOptions } from "@inspa/core";
import { createEditApi } from "./edit-api.js";
import { createSessionState } from "./session-state.js";

const LEDGERLY = fileURLToPath(new URL("../../../examples/ledgerly", import.meta.url));
const FIXTURES = fileURLToPath(new URL("../../core/src/agent/fixtures/", import.meta.url));
const EDITED = "src/billing/InvoicesPage.tsx";
const LINE = "// Codex: bold invoices table header";
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A fixture's events with `__CWD__` replaced by `cwd`. */
function fixture(name: string, cwd: string): CodexEvent[] {
  return readFileSync(path.join(FIXTURES, name), "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l.replaceAll("__CWD__", cwd.replaceAll("\\", "/"))) as CodexEvent);
}

/** Codex replaying the plan fixture on a read-only thread and the edit fixture on a workspace-write one. */
function codexReplay(repo: string) {
  const threads: CodexThreadOptions[] = [];
  const codex: CodexLike = {
    startThread: (options) => {
      threads.push(options);
      const events = fixture(options.sandboxMode === "read-only" ? "codex-sdk-0.167.0-open-plan.jsonl" : "codex-sdk-0.167.0-open-edit.jsonl", repo);
      return {
        runStreamed: async () => ({
          events: (async function* () {
            for (const ev of events) {
              // The recorded file change happened on disk before Codex reported it.
              if (ev.type === "item.completed" && ev.item.type === "file_change") appendFileSync(path.join(repo, EDITED), `${LINE}\n`);
              yield ev;
            }
          })(),
        }),
      };
    },
  };
  return { codex, threads };
}

let dir: string;
let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

describe("POST /api/edit with nothing selected, agent OpenAI Codex (OP-5)", () => {
  it("streams the plan, then the edit of the planned file; no refusal", async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-open-run-codex-"));
    const repo = path.join(dir, "repo");
    await cp(LEDGERLY, repo, { recursive: true, filter: (src) => !src.includes("node_modules") && !src.includes(`${path.sep}.inspa`) });
    await writeFile(path.join(repo, ".gitignore"), ".inspa/\nnode_modules/\n");
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "t@example.com");
    git(repo, "config", "user.name", "T");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "init");
    const { codex, threads } = codexReplay(repo);
    const agent = new OpenAIAgent({ codex });
    const state = createSessionState(repo, { resume: false });
    const handle = createEditApi({ root: repo, agent: () => agent, session: state });
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      if (!handle(req, res, url.pathname) && !state.handle(req, res)) res.writeHead(404).end();
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const res = await fetch(`${base}/api/edit`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/x-ndjson" },
      body: JSON.stringify({ prompt: "make the invoices table header bold", target: { kind: "open", visible: ["/invoices"], focus: "/invoices" } }),
    });
    expect(res.status).toBe(200);
    const lines = (await res.text())
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as { type: string; [k: string]: unknown });
    const types = lines.map((l) => l.type);

    // No refusal: the run's first step is the plan, and it ends done with the planned file.
    expect(
      lines.find((l) => l.type === "error"),
      JSON.stringify(lines.at(-1)),
    ).toBeUndefined();
    expect(types.slice(0, 4)).toEqual(["thread", "started", "context", "plan"]);
    expect(lines.find((l) => l.type === "plan")).toMatchObject({ screens: ["/invoices"], items: [{ file: EDITED, screen: "/invoices" }] });
    const firstEdit = lines.findIndex((l) => l.type === "agent-output" && (l.event as { type?: string })?.type === "file-changed");
    expect(firstEdit, types.join(",")).toBeGreaterThan(types.indexOf("plan"));
    expect(lines.at(-1)).toMatchObject({ type: "done", files: [EDITED] });
    expect(await readFile(path.join(repo, EDITED), "utf8")).toContain(LINE);
    expect(git(repo, "status", "--porcelain", "--", "src")).toBe(`M ${EDITED}`);

    // The plan turn was read-only; the edit ran in Codex's workspace-write sandbox, told the plan's files.
    expect(threads.map((t) => t.sandboxMode)).toEqual(["read-only", "workspace-write"]);
  });
});
