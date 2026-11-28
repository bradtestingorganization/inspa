/**
 * Integration tests for POST /api/edit (#9): the real Inspa server, the real
 * runEdit job, the FakeAgent, on a temp git copy of examples/invoices.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, firstJsxLine, isEditRunning, type AgentAdapter, type EditEvent, type RunOptions } from "@inspa/core";
import { NDJSON, parseEditRequest, startInspaServer, type InspaServer } from "../src/index.js";
import { useInvoicesRepo } from "./fixtures/invoices-repo.js";

const fakeUi = fileURLToPath(new URL("./fixtures/fake-ui/", import.meta.url));
const FILE = "src/billing/InvoiceTable.tsx";

let dir: string;
let server: InspaServer | undefined;
let line: number;

// examples/invoices committed once per file, copied per test (#432).
const invoicesRepo = useInvoicesRepo("inspa-edit-api-");

beforeEach(() => {
  dir = invoicesRepo();
  line = firstJsxLine(readFileSync(join(dir, FILE), "utf8"));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function serve(agent: AgentAdapter | (() => AgentAdapter) = new FakeAgent(), timeoutMs?: number) {
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://localhost:5999/",
    port: 0,
    edit: { root: dir, agent, ...(timeoutMs === undefined ? {} : { timeoutMs }) },
  });
  return server;
}

function post(body: unknown, accept?: string, path = "/api/edit", signal?: AbortSignal) {
  return fetch(new URL(path, server!.url), {
    method: "POST",
    ...(signal ? { signal } : {}),
    // Same Origin as the UI the server serves: what a browser sends (#145).
    headers: { "content-type": "application/json", origin: new URL(server!.url).origin, ...(accept ? { accept } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function readNdjson(res: Response): Promise<EditEvent[]> {
  const text = await res.text();
  return text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as EditEvent);
}

const selection = () => ({
  src: `${FILE}:${line}:5`,
  component: "InvoiceTable",
  // Extra overlay fields are ignored by the server.
  rect: { x: 0, y: 0, width: 1, height: 1 },
  label: "x",
});

/** Waits until aborted. */
class HangingAgent implements AgentAdapter {
  readonly name = "hanging";
  run(_t: unknown, opts: RunOptions): Promise<never> {
    opts.onEvent?.({ type: "status", message: "thinking…" });
    return new Promise((_, reject) =>
      opts.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))),
    );
  }
}

describe("POST /api/edit", () => {
  it("runs the fake agent on the selected element and returns JSON", async () => {
    await serve();
    const res = await post({ selection: selection(), prompt: "make the table denser" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, files: [FILE] });
    expect(body.message).toContain("FakeAgent");
    // #127: a unified diff per changed file, against the pre-edit state.
    expect(body.diffs).toMatchObject([{ file: FILE, status: "modified", line }]);
    expect(body.diffs[0].diff).toMatch(/^@@ .*\n[\s\S]*\+.*data-inspa-edit="a"/);
    // #117: the guardrail flags the fake agent's raw fallback colour (not a project token).
    expect(body.findings).toEqual([expect.objectContaining({ file: FILE, line, kind: "color", value: "#fde68a" })]);
    const src = readFileSync(join(dir, FILE), "utf8");
    expect(src.split("\n")[line - 1]).toContain('data-inspa-edit="a"');
  });

  it("streams NDJSON events from started to done", async () => {
    await serve();
    const res = await post({ selection: selection(), prompt: "make it pop" }, NDJSON);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain(NDJSON);
    const events = await readNdjson(res);
    const types = events.map((e) => e.type);
    // #256: the first line names the prompt-thread entry.
    expect(events[0]).toMatchObject({ type: "thread", id: expect.stringMatching(/^t\d+$/) });
    expect(types[1]).toBe("started");
    expect(types).toContain("context");
    expect(types).toContain("agent-output");
    expect(types.slice(-2)).toEqual(["files-changed", "done"]);
    const ctx = events.find((e) => e.type === "context");
    expect(ctx && ctx.type === "context" && ctx.context.target).toMatchObject({ file: FILE, line, component: "InvoiceTable" });
    // The project's tokens reach the agent.
    expect(ctx && ctx.type === "context" && ctx.context.tokens?.length).toBeGreaterThan(0);
    const done = events.at(-1)!;
    expect(done.type === "done" && done.files).toEqual([FILE]);
    expect(done.type === "done" && done.findings?.map((f) => f.value)).toEqual(["#fde68a"]);
  });

  it("rejects bad requests with 400", async () => {
    await serve();
    expect((await post("not json")).status).toBe(400);
    expect((await post({ prompt: "x" })).status).toBe(400);
    expect((await post({ selection: { src: `${FILE}:1` }, prompt: "  " })).status).toBe(400);
    const res = await post({ selection: { src: `${FILE}:1` } }, NDJSON);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, reason: "invalid-request", error: "prompt is required" });
  });

  it("maps a selection outside the project to 400 invalid-request", async () => {
    await serve();
    const res = await post({ selection: { src: "../../etc/passwd:1" }, prompt: "x" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, reason: "invalid-request" });
  });

  it("only accepts POST", async () => {
    await serve();
    expect((await fetch(new URL("/api/edit", server!.url))).status).toBe(405);
  });

  it("answers 409 while another edit runs, and cancels it via /api/edit/cancel", async () => {
    await serve(new HangingAgent());
    const first = post({ selection: selection(), prompt: "slow" });
    // Wait until the job is running.
    for (let i = 0; i < 100; i++) {
      const r = await post({ selection: selection(), prompt: "again" });
      if (r.status === 409) {
        expect(await r.json()).toMatchObject({ ok: false, reason: "busy" });
        break;
      }
      await new Promise((ok) => setTimeout(ok, 20));
      if (i === 99) throw new Error("never saw 409");
    }
    const cancel = await post({}, undefined, "/api/edit/cancel");
    expect(await cancel.json()).toMatchObject({ ok: true });
    expect(cancel.status).toBe(200);
    const res = await first;
    expect(res.status).toBe(499);
    expect(await res.json()).toMatchObject({ ok: false, reason: "cancelled" });
    // Free again: a new streamed edit starts; closing the stream (a UI reload, #266) leaves it
    // running, and /api/edit/cancel stops it.
    const ac = new AbortController();
    const again = await post({ selection: selection(), prompt: "x" }, NDJSON, "/api/edit", ac.signal);
    expect(again.status).toBe(200);
    const reader = again.body!.getReader();
    const first1 = new TextDecoder().decode((await reader.read()).value);
    expect(JSON.parse(first1.split("\n")[0]!)).toMatchObject({ type: "thread" });
    expect(isEditRunning(dir)).toBe(true);
    ac.abort();
    await new Promise((ok) => setTimeout(ok, 300));
    expect(isEditRunning(dir)).toBe(true);
    expect((await post({}, undefined, "/api/edit/cancel")).status).toBe(200);
    for (let i = 0; i < 200 && isEditRunning(dir); i++) await new Promise((ok) => setTimeout(ok, 20));
    expect(isEditRunning(dir)).toBe(false);
  }, 30_000);

  it("reports an agent timeout as 504", async () => {
    await serve(new HangingAgent(), 100);
    const res = await post({ selection: selection(), prompt: "slow" });
    expect(res.status).toBe(504);
    expect(await res.json()).toMatchObject({ ok: false, reason: "timeout" });
  });

  it("reports a failing agent as 500 with its message", async () => {
    await serve({
      name: "broken",
      run: async () => {
        throw new Error("model unavailable");
      },
    });
    const res = await post({ selection: selection(), prompt: "x" });
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toMatchObject({ ok: false, reason: "agent-failed" });
    expect(body.error).toContain("model unavailable");
  });

  it("reports an unknown INSPA_AGENT as 500 without crashing the server", async () => {
    await serve(() => {
      throw new Error('Unknown INSPA_AGENT "nope"');
    });
    const res = await post({ selection: selection(), prompt: "x" });
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("Unknown INSPA_AGENT");
    expect((await fetch(new URL("/api/health", server!.url))).status).toBe(200);
  });

  it("is off when the server has no edit root", async () => {
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://localhost:5999/", port: 0 });
    expect((await post({ selection: selection(), prompt: "x" })).status).toBe(404);
    expect(await (await fetch(new URL("/api/config", server.url))).json()).toEqual({ appUrl: "http://localhost:5999/", edit: false });
  });
});

describe("parseEditRequest", () => {
  it("keeps the app route the edit was made on (#264), only when it is a path", () => {
    const req = (route: unknown) => parseEditRequest(JSON.stringify({ selection: { src: "a.tsx:1:1" }, prompt: "x", route }));
    expect(req("/invoices?state=empty").route).toBe("/invoices?state=empty");
    expect(req("//evil.example").route).toBeUndefined();
    expect(req("javascript:alert(1)").route).toBeUndefined();
    expect(req(5).route).toBeUndefined();
  });

  it("keeps only src, component, usage and props", () => {
    expect(
      parseEditRequest(JSON.stringify({ selection: { src: "a.tsx:1:1", component: "A", props: { x: 1 }, rect: {}, tag: "td" }, prompt: " hi " })),
    ).toEqual({ selection: { src: "a.tsx:1:1", component: "A", props: { x: 1 } }, prompt: "hi" });
  });

  it("keeps the designer's scope choice (#118) and drops bad values", () => {
    const sel = { src: "a.tsx:3:1", component: "Button", usage: "a.tsx:3:1", scope: "instance", definition: "b.tsx:1:1", uses: 4 };
    expect(parseEditRequest(JSON.stringify({ selection: sel, prompt: "x" })).selection).toEqual(sel);
    const bad = { src: "a.tsx:3:1", scope: "everything", definition: 7, uses: -1 };
    expect(parseEditRequest(JSON.stringify({ selection: bad, prompt: "x" })).selection).toEqual({ src: "a.tsx:3:1" });
  });

  it("keeps drawn marks (#734), renumbered and cleaned, and refuses bad ones", () => {
    const req = (marks: unknown) => parseEditRequest(JSON.stringify({ selection: { src: "a.tsx:1:1" }, prompt: "x", marks }));
    expect(
      req([
        { n: 7, kind: "box", src: "src/T.tsx:15:11", component: "T", tag: "th", rect: { x: 1.4, y: 2, width: 30, height: 40 }, extra: 1 },
        { kind: "note", text: "  more\n room  ", src: "" },
      ]).marks,
    ).toEqual([
      { n: 1, kind: "box", src: "src/T.tsx:15:11", component: "T", tag: "th", rect: { x: 1, y: 2, width: 30, height: 40 } },
      { n: 2, kind: "note", text: "more room" },
    ]);
    expect(req(undefined).marks).toBeUndefined();
    expect(() => req("x")).toThrow(/marks must be an array/);
    expect(() => req([{ kind: "laser" }])).toThrow(/kind/);
    expect(() => req([{ kind: "box", src: "not a location" }])).toThrow(/file:line:col/);
    expect(() => req(Array.from({ length: 21 }, () => ({ kind: "box" })))).toThrow(/at most 20/);
  });
});

describe("shared component: this instance vs the component (#118)", () => {
  const PAGE = "src/billing/InvoicesPage.tsx";
  const BUTTON = "src/components/Button.tsx";

  it("GET /api/usages counts JSX uses, 400 on a bad name, GET only", async () => {
    await serve();
    const res = await fetch(new URL("/api/usages?component=Button", server!.url));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ component: "Button", uses: 4 });
    expect((await fetch(new URL("/api/usages?component=../x", server!.url))).status).toBe(400);
    expect((await fetch(new URL("/api/usages", server!.url))).status).toBe(400);
    expect((await post({}, undefined, "/api/usages")).status).toBe(405);
  });

  it("'this instance' edits the call site, not Button.tsx, and the agent context says so", async () => {
    await serve();
    const useLine = readFileSync(join(dir, PAGE), "utf8").split("\n").findIndex((l) => l.includes("<Button>New invoice")) + 1;
    const buttonBefore = readFileSync(join(dir, BUTTON), "utf8");
    const res = await post(
      {
        selection: {
          src: `${PAGE}:${useLine}:13`,
          component: "Button",
          usage: `${PAGE}:${useLine}:13`,
          scope: "instance",
          definition: `${BUTTON}:10:10`,
          uses: 4,
        },
        prompt: "make it green",
      },
      NDJSON,
    );
    const events = await readNdjson(res);
    const done = events.at(-1)!;
    expect(done.type === "done" && done.files).toEqual([PAGE]);
    expect(readFileSync(join(dir, BUTTON), "utf8")).toBe(buttonBefore);
    const ctx = events.find((e) => e.type === "context");
    expect(ctx && ctx.type === "context" && ctx.context.scope).toMatchObject({ kind: "instance", definition: `${BUTTON}:10:10`, uses: 4 });
    expect(ctx && ctx.type === "context" && ctx.summary).toContain("this instance");
  });
});

describe("multi-select: one prompt across several elements (#257)", () => {
  const PAGE = "src/billing/InvoicesPage.tsx";

  it("parseEditRequest keeps selection.also and rejects bad shapes", () => {
    const sel = { src: "a.tsx:3:1", component: "Button", also: [{ src: "a.tsx:4:1", component: "Button", usage: "a.tsx:4:1", rect: {} }] };
    expect(parseEditRequest(JSON.stringify({ selection: sel, prompt: "x" })).selection).toEqual({
      src: "a.tsx:3:1",
      component: "Button",
      also: [{ src: "a.tsx:4:1", component: "Button", usage: "a.tsx:4:1" }],
    });
    expect(() => parseEditRequest(JSON.stringify({ selection: { src: "a.tsx:1:1", also: "b" }, prompt: "x" }))).toThrow(/array/);
    expect(() => parseEditRequest(JSON.stringify({ selection: { src: "a.tsx:1:1", also: [{}] }, prompt: "x" }))).toThrow(/src/);
    const many = Array.from({ length: 20 }, (_, i) => ({ src: `a.tsx:${i + 2}:1` }));
    expect(() => parseEditRequest(JSON.stringify({ selection: { src: "a.tsx:1:1", also: many }, prompt: "x" }))).toThrow(/at most 20/);
  });

  it("Plan first (#736): carries out an approved plan as one edit; a bad plan is a 400", async () => {
    expect(parseEditRequest(JSON.stringify({ selection: { src: "a.tsx:3:1" }, prompt: "x", plan: { steps: ["1. Bolder", " "] } })).plan).toEqual({
      steps: ["Bolder"],
    });
    expect(() => parseEditRequest(JSON.stringify({ selection: { src: "a.tsx:3:1" }, prompt: "x", plan: { steps: [] } }))).toThrow(/Bad plan/);
    await serve();
    const plan = { steps: ["Bolder header", "Accent links"], answers: [{ question: "Every screen?", answer: "Only here" }] };
    const res = await post({ selection: selection(), prompt: "make this page feel more premium", plan });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, files: [FILE] });
    expect(body.message).toContain("(following a 2-step plan with 1 answer)");
    const bad = await post({ selection: selection(), prompt: "x", plan: { steps: "nope" } });
    expect(bad.status).toBe(400);
  });

  it("parseEditRequest keeps a Select matching count (#445) of 2..20, drops anything else", () => {
    const count = (n: unknown) => parseEditRequest(JSON.stringify({ selection: { src: "a.tsx:3:1", count: n }, prompt: "x" })).selection.count;
    expect(count(12)).toBe(12);
    expect(count(1)).toBeUndefined();
    expect(count(21)).toBeUndefined();
    expect(count(2.5)).toBeUndefined();
    expect(count("12")).toBeUndefined();
  });

  it("edits every selected call site in one job and one session step", async () => {
    await serve();
    const lines = readFileSync(join(dir, PAGE), "utf8").split("\n");
    const exportLine = lines.findIndex((l) => l.includes('<Button variant="secondary">Export')) + 1;
    const newLine = lines.findIndex((l) => l.includes("<Button>New invoice")) + 1;
    const site = (l: number) => `${PAGE}:${l}:13`;
    const res = await post(
      {
        selection: {
          src: site(newLine),
          component: "Button",
          usage: site(newLine),
          scope: "instance",
          also: [{ src: site(exportLine), component: "Button", usage: site(exportLine) }],
        },
        prompt: "same padding on all of these",
      },
      NDJSON,
    );
    const events = await readNdjson(res);
    const done = events.at(-1)!;
    expect(done.type).toBe("done");
    expect(done.type === "done" && done.files).toEqual([PAGE]);
    const after = readFileSync(join(dir, PAGE), "utf8").split("\n");
    expect(after[newLine - 1]).toContain('data-inspa-edit="a"');
    expect(after[exportLine - 1]).toContain('data-inspa-edit="a"');
    const ctx = events.find((e) => e.type === "context");
    expect(ctx && ctx.type === "context" && ctx.context.also?.map((a) => a.target.line)).toEqual([exportLine]);
    expect(ctx && ctx.type === "context" && ctx.summary).toContain("+1 more element");
    // One job: a single started/done pair (the session makes it one step; see e2e/multi-select.spec.ts).
    expect(events.filter((e) => e.type === "started" || e.type === "done")).toHaveLength(2);
  });

  it("refuses an extra element outside the project", async () => {
    await serve();
    const res = await post({ selection: { src: `${PAGE}:33:13`, also: [{ src: "../etc/passwd:1:1" }] }, prompt: "x" });
    expect(res.status).toBe(400);
  });
});

describe("POST /api/edit with reference images (#269)", () => {
  const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").toString("base64");

  it("validates images: type, count and size", () => {
    const base = { selection: { src: "a.tsx:1:1" }, prompt: "like this" };
    expect(parseEditRequest(JSON.stringify({ ...base, images: [{ mediaType: "image/png", data: PNG, name: "m.png" }] })).images).toEqual([
      { mediaType: "image/png", data: PNG, name: "m.png" },
    ]);
    expect(parseEditRequest(JSON.stringify({ ...base, images: [{ ref: "t3/0" }] })).images).toEqual([{ ref: "t3/0" }]);
    expect(parseEditRequest(JSON.stringify(base)).images).toBeUndefined();
    expect(() => parseEditRequest(JSON.stringify({ ...base, images: [{ mediaType: "image/gif", data: PNG }] }))).toThrow(/PNG, JPEG or WebP/);
    expect(() => parseEditRequest(JSON.stringify({ ...base, images: [{ mediaType: "image/png", data: "not base64!" }] }))).toThrow(/base64/);
    expect(() => parseEditRequest(JSON.stringify({ ...base, images: Array(5).fill({ mediaType: "image/png", data: PNG }) }))).toThrow(/at most 4/);
    const big = "A".repeat(Math.ceil(((4 * 1024 * 1024 + 3) * 4) / 3));
    expect(() => parseEditRequest(JSON.stringify({ ...base, images: [{ mediaType: "image/png", data: big }] }))).toThrow(/too large .* at most 4 MB/);
  });

  it("passes the images to the agent, shows them in the thread, and a ref sends them again", async () => {
    const seen: number[] = [];
    const fake = new FakeAgent();
    const agent: AgentAdapter = {
      name: "fake",
      run: (task, opts) => {
        seen.push(task.images?.length ?? 0);
        if (task.images) expect(task.images[0]).toEqual({ mediaType: "image/png", data: PNG, name: "m.png" });
        return fake.run(task, opts);
      },
    };
    const s = await serve(agent);
    const res = await post({ selection: selection(), prompt: "like this", images: [{ mediaType: "image/png", data: PNG, name: "m.png" }] }, NDJSON);
    const events = await readNdjson(res);
    const done = events.find((e) => e.type === "done") as Extract<EditEvent, { type: "done" }>;
    // #738: an image prompt also gets the component inventory.
    expect(done.summary).toMatch(/\(with 1 reference image\) \(with \d+ components\)$/);
    expect(events.some((e) => e.type === "agent-output" && e.event.message === "FakeAgent: received 1 image")).toBe(true);

    const thread = (await (await fetch(new URL("/api/session/thread", s.url))).json()) as {
      entries: Array<{ id: string; images?: Array<{ ref: string; url?: string }> }>;
    };
    const img = thread.entries[0]!.images![0]!;
    expect(img.ref).toBe(`${thread.entries[0]!.id}/0`);
    const bytes = await fetch(new URL(img.url!, s.url));
    expect(bytes.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await bytes.arrayBuffer()).toString("base64")).toBe(PNG);

    // Retry / Edit and rerun send the image by reference.
    const again = await post({ selection: selection(), prompt: "like this", images: [{ ref: img.ref }] });
    expect(again.status).toBe(200);
    expect(seen).toEqual([1, 1]);
    const gone = await post({ selection: selection(), prompt: "like this", images: [{ ref: "t99/0" }] });
    expect(gone.status).toBe(400);
    expect(((await gone.json()) as { error: string }).error).toMatch(/no longer available/);
    // Nothing of the image lands in the project.
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" })).not.toMatch(/\.png|\.webp|\.jpe?g/);
  });
});
