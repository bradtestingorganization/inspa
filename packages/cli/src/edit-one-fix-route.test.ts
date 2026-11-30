// RN-10 one fix through the daemon (#443, master doc › E11 › RN-10: "The agent tries one fix itself first"): `POST
// /api/edit { oneFix: true }` sends a failed step back to the agent once with the error before the failure card. A fix
// that works lands as the run's one step (no failure card); one that fails too reaches the card with `triedFix: true`,
// the files back as they were. Without `oneFix`, the first failure is the card.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentAdapter, EditTask } from "@inspa/core";
import { RunEventSchema, runEditCommand, type DaemonEvent } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEditApi } from "./edit-api.js";
import { createEventBus } from "./event-bus.js";

const TABLE = `export function InvoiceTable() {
  return (
    <table className="invoice-table">
      <tbody />
    </table>
  );
}
`;
const REL = "src/InvoiceTable.tsx";
const TABLE_EL = { src: `${REL}:3:5`, component: "InvoiceTable", tag: "table" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;
let server: Server;
let base: string;
let seen: DaemonEvent[];
let agent: AgentAdapter & { tasks: EditTask[] };
let stop: () => void;

/** Each call writes the table's class (an announced write); a call given an error throws it after writing. */
function scripted(calls: Array<{ cls: string; fails?: string }>): AgentAdapter & { tasks: EditTask[] } {
  const tasks: EditTask[] = [];
  return {
    name: "scripted",
    tasks,
    async run(task, opts) {
      tasks.push(task);
      const call = calls[tasks.length - 1]!;
      const abs = path.join(opts.cwd, REL);
      const now = await readFile(abs, "utf8");
      await opts.beforeWrite?.(REL);
      await writeFile(abs, now.replace(/className=[^>]*>/, `className=${call.cls}>`));
      await opts.afterWrite?.(REL);
      opts.onEvent?.({ type: "file-changed", message: `Edited ${REL}`, file: REL });
      await new Promise((r) => setTimeout(r, 60));
      if (call.fails) throw new Error(call.fails);
      return { changedFiles: [REL], summary: "tinted", announced: true };
    },
  };
}

const post = (p: string, body: unknown) =>
  fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function until<T>(get: () => T | undefined, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

const ended = () => seen.find((e) => e.type === "run.state" && (e.state === "failed" || e.state === "landed"));

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-one-fix-route-"));
  repo = path.join(dir, "repo");
  await mkdir(path.join(repo, "src"), { recursive: true });
  await writeFile(path.join(repo, REL), TABLE);
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const events = createEventBus();
  seen = [];
  stop = events.subscribe((f) => void seen.push(f.event));
  const handle = createEditApi({ root: repo, agent: () => agent, events });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!handle(req, res, url.pathname)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  stop();
  if (server?.listening) await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe("POST /api/edit { oneFix } (#443, RN-10)", () => {
  it("the command takes oneFix", () => {
    expect(runEditCommand.request.safeParse({ selection: TABLE_EL, prompt: "tint", oneFix: true }).success).toBe(true);
    expect(runEditCommand.request.safeParse({ selection: TABLE_EL, prompt: "tint", oneFix: "yes" }).success).toBe(false);
  });

  it("a fix that works lands as the one step: no failure card, two agent calls, the second told the error", async () => {
    agent = scripted([{ cls: "{broken.", fails: "TypeError: broken is not defined" }, { cls: '"invoice-table tinted"' }]);
    const res = await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table", oneFix: true });
    expect(res.status).toBe(200);
    const end = await until(ended);
    expect(end).toMatchObject({ type: "run.state", state: "landed" });
    expect(seen.some((e) => e.type === "run.state" && e.state === "failed")).toBe(false);
    expect(agent.tasks).toHaveLength(2);
    expect(agent.tasks[1]!.prompt).toContain("TypeError: broken is not defined");
    expect(await readFile(path.join(repo, REL), "utf8")).toContain('className="invoice-table tinted"');
  });

  it("a fix that fails too reaches the failure card with triedFix, the file back as it was", async () => {
    agent = scripted([
      { cls: "{broken.", fails: "TypeError: broken is not defined" },
      { cls: "{still.", fails: "TypeError: still is not defined" },
    ]);
    await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table", oneFix: true });
    const failed = await until(ended);
    expect(RunEventSchema.safeParse(failed).success).toBe(true);
    if (failed.type !== "run.state" || failed.state !== "failed" || !failed.failure) throw new Error("no failure card");
    expect(failed.failure).toMatchObject({
      triedFix: true,
      error: { message: "The scripted agent's fix failed too: TypeError: still is not defined" },
      choices: ["fix", "undo-step", "retry-from-last-good"],
      ref: `refs/inspa/held-steps/${failed.runId}`,
    });
    expect(agent.tasks).toHaveLength(2);
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(TABLE);
  });

  it("without oneFix the first failure is the card: one call, triedFix false", async () => {
    agent = scripted([{ cls: "{broken.", fails: "TypeError: broken is not defined" }, { cls: '"x"' }]);
    await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table" });
    const failed = await until(ended);
    if (failed.type !== "run.state" || !failed.failure) throw new Error("no failure card");
    expect(failed.failure.triedFix).toBe(false);
    expect(agent.tasks).toHaveLength(1);
  });
});
