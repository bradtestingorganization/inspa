/**
 * Chain editing (#207): the real server remembers completed edits and hands them to the
 * agent with the next prompt (newest first, capped), forgets them on `fresh: true`, and
 * forgets an undone step. FakeAgent on a temp git copy of examples/ledgerly.
 */
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, firstJsxLine, MAX_HISTORY_BYTES, historyStepSize, type EditTask, type RunOptions } from "@inspa/core";
import { NDJSON, startInspaServer, type InspaServer } from "../src/index.js";
import { useLedgerlyRepo } from "./fixtures/ledgerly-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const FILE = "src/billing/InvoiceTable.tsx";

let dir: string;
let server: InspaServer | undefined;
let line: number;

/** The FakeAgent, recording every task it gets. */
class RecordingAgent extends FakeAgent {
  readonly tasks: EditTask[] = [];
  override run(task: EditTask, opts: RunOptions) {
    this.tasks.push(structuredClone(task));
    return super.run(task, opts);
  }
}

// examples/ledgerly committed once per file, copied per test (#432).
const invoicesRepo = useLedgerlyRepo("inspa-history-api-");

beforeEach(() => {
  pad = 0;
  dir = invoicesRepo();
  line = firstJsxLine(readFileSync(join(dir, FILE), "utf8"));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function serve(agent: RecordingAgent) {
  server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0, edit: { root: dir, agent } });
}

function post(path: string, body: unknown = {}, accept?: string) {
  return fetch(new URL(path, server!.url), {
    method: "POST",
    headers: { "content-type": "application/json", origin: new URL(server!.url).origin, ...(accept ? { accept } : {}) },
    body: JSON.stringify(body),
  });
}

let pad = 0;
/** Each FakeAgent edit must change the file to count as a step, so every prompt sets a new padding. */
async function edit(prompt: string, extra: Record<string, unknown> = {}) {
  const text = `${prompt}\n- padding: ${++pad}px`;
  const res = await post("/api/edit", { selection: { src: `${FILE}:${line}:5`, component: "InvoiceTable" }, prompt: text, ...extra });
  expect(res.status).toBe(200);
  return (await res.json()) as { ok: boolean; message: string; history: number };
}

describe("chain editing (#207)", () => {
  it("the second edit's task carries the first edit's prompt, element, summary and diff", async () => {
    const agent = new RecordingAgent();
    await serve(agent);
    const first = await edit("bigger");
    expect(first.history).toBe(0);
    const second = await edit("a bit less");
    expect(second.history).toBe(1);
    expect(second.message).toMatch(/\(with 1 earlier step\)$/);

    expect(agent.tasks[0]!.history).toBeUndefined();
    const [step] = agent.tasks[1]!.history!;
    expect(step).toMatchObject({
      prompt: "bigger\n- padding: 1px",
      src: `${FILE}:${line}:5`,
      component: "InvoiceTable",
      files: [FILE],
      summary: first.message,
    });
    expect(step!.diff).toContain(`--- ${FILE}`);
    expect(step!.diff).toContain('+'); // the added line
    expect(step!.diff).toContain('data-inspa-edit="a"');
    expect(step!.diff).toContain('padding: "1px"');

    await edit("now even less");
    expect(agent.tasks[2]!.history!.map((s) => s.prompt)).toEqual(["a bit less\n- padding: 2px", "bigger\n- padding: 1px"]);
  });

  it("caps the history at ~4 KB, newest first", async () => {
    const agent = new RecordingAgent();
    await serve(agent);
    const long = "x".repeat(390);
    for (let i = 0; i < 14; i++) await edit(`${i} ${long}`);
    const history = agent.tasks.at(-1)!.history!;
    expect(history.reduce((n, s) => n + historyStepSize(s), 0)).toBeLessThanOrEqual(MAX_HISTORY_BYTES);
    expect(history.length).toBeLessThan(13);
    expect(history[0]!.prompt.startsWith("12 ")).toBe(true);
  });

  it("fresh: true starts over, and an undone step is forgotten", async () => {
    const agent = new RecordingAgent();
    await serve(agent);
    await edit("one");
    await edit("two");
    expect((await post("/api/undo")).status).toBe(200);
    await edit("three");
    expect(agent.tasks[2]!.history!.map((s) => s.prompt)).toEqual(["one\n- padding: 1px"]);
    await edit("four", { fresh: true });
    expect(agent.tasks[3]!.history).toBeUndefined();
  });

  it("streams the history count on done", async () => {
    const agent = new RecordingAgent();
    await serve(agent);
    await edit("one");
    const res = await post("/api/edit", { selection: { src: `${FILE}:${line}:5` }, prompt: "two\n- padding: 99px" }, NDJSON);
    const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l) as { type: string; history?: number });
    expect(events.at(-1)).toMatchObject({ type: "done", history: 1 });
  });
});
