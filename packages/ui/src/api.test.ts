import { describe, expect, it, vi } from "vitest";
import { ApiError, createApi, describeEvent, parseFindings, parseSession, resolveAppUrl, type EditStreamEvent, type InspaApi } from "./api.js";

const res = (status: number, body: unknown) =>
  new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("createApi", () => {
  it("GETs /api/config", async () => {
    const f = vi.fn(async () => res(200, { appUrl: "http://localhost:5173" }));
    const api = createApi("", f as unknown as typeof fetch);
    await expect(api.getConfig()).resolves.toEqual({ appUrl: "http://localhost:5173" });
    expect(f).toHaveBeenCalledWith("/api/config", undefined);
  });

  it("POSTs { selection, prompt } as JSON to /api/edit", async () => {
    const f = vi.fn(async () => res(200, { ok: true }));
    const api = createApi("http://x", f as unknown as typeof fetch);
    const selection = { src: "a.tsx:1:1" } as never;
    await api.edit({ selection, prompt: "make it blue" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://x/api/edit");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ selection, prompt: "make it blue" });
  });

  it("GETs /api/usages?component= and returns the count", async () => {
    const f = vi.fn(async () => res(200, { component: "Button", uses: 4 }));
    const api = createApi("", f as unknown as typeof fetch);
    await expect(api.usages!("Button")).resolves.toBe(4);
    expect(f).toHaveBeenCalledWith("/api/usages?component=Button", undefined);
  });

  it("throws ApiError with the server's error message", async () => {
    const api = createApi("", (async () => res(500, { error: "agent crashed" })) as unknown as typeof fetch);
    const err = await api.edit({ selection: {} as never, prompt: "x" }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe("agent crashed");
    expect(err.status).toBe(500);
  });
});

describe("createApi().getTokens", () => {
  it("GETs /api/tokens and keeps only well-formed tokens", async () => {
    const f = vi.fn(async () =>
      res(200, {
        files: ["src/tokens.css"],
        tokens: [{ name: "--color-accent", value: "#2b59ff", file: "src/tokens.css", extra: 1 }, { name: 3 }, null],
      }),
    );
    const api = createApi("", f as unknown as typeof fetch);
    await expect(api.getTokens!()).resolves.toEqual({
      files: ["src/tokens.css"],
      tokens: [{ name: "--color-accent", value: "#2b59ff", file: "src/tokens.css" }],
    });
    expect(f).toHaveBeenCalledWith("/api/tokens", undefined);
  });

  it("throws the server's error", async () => {
    const api = createApi("", (async () => res(500, { error: "Invalid inspa.config.json" })) as unknown as typeof fetch);
    await expect(api.getTokens!()).rejects.toThrow("Invalid inspa.config.json");
  });
});

describe("resolveAppUrl", () => {
  const failing: InspaApi = { getConfig: async () => Promise.reject(new Error("no server")), edit: vi.fn() };

  it("prefers /api/config", async () => {
    const api: InspaApi = { getConfig: async () => ({ appUrl: "http://a:1" }), edit: vi.fn() };
    expect(await resolveAppUrl(api, "?app=http://b:2")).toBe("http://a:1");
  });
  it("falls back to ?app=", async () => {
    expect(await resolveAppUrl(failing, "?app=http%3A%2F%2Flocalhost%3A5173")).toBe("http://localhost:5173");
  });
  it("rejects non-http ?app= values", async () => {
    expect(await resolveAppUrl(failing, "?app=javascript:alert(1)")).toBeNull();
    expect(await resolveAppUrl(failing, "")).toBeNull();
  });
});

const ndjson = (events: unknown[], split = 7) => {
  const text = events.map((e) => JSON.stringify(e)).join("\n") + "\n";
  const bytes = new TextEncoder().encode(text);
  // Deliver in small chunks so lines are split across reads.
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += split) c.enqueue(bytes.slice(i, i + split));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "application/x-ndjson; charset=utf-8" } });
};

describe("createApi().edit streaming", () => {
  it("asks for NDJSON, passes each event to onEvent and returns the done event", async () => {
    const events = [
      { type: "started", jobId: "j" },
      { type: "context", jobId: "j", summary: "<A> a.tsx:1" },
      { type: "agent-output", jobId: "j", event: { type: "status", message: "working" } },
      { type: "files-changed", jobId: "j", files: ["a.tsx"] },
      {
        type: "done",
        jobId: "j",
        files: ["a.tsx"],
        diffs: [{ file: "a.tsx", status: "modified", diff: "@@ -1 +1 @@\n-a\n+b", added: 1, removed: 1, line: 1 }],
        findings: [{ file: "a.tsx", line: 1, kind: "color", value: "#00f" }],
        summary: "Made it blue",
        durationMs: 5,
      },
    ];
    const f = vi.fn(async () => ndjson(events));
    const seen: EditStreamEvent[] = [];
    const r = await createApi("", f as unknown as typeof fetch).edit({ selection: {} as never, prompt: "x" }, { onEvent: (e) => seen.push(e) });
    expect(seen.map((e) => e.type)).toEqual(events.map((e) => e.type));
    expect(r).toMatchObject({ ok: true, message: "Made it blue", files: ["a.tsx"], diffs: [{ file: "a.tsx", added: 1 }] });
    expect(r.findings).toEqual([{ file: "a.tsx", line: 1, kind: "color", value: "#00f" }]);
    const init = (f.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).accept).toContain("application/x-ndjson");
  });

  it("throws the error event's message", async () => {
    const f = async () => ndjson([{ type: "started" }, { type: "error", reason: "timeout", message: "too slow", files: [] }]);
    const err = await createApi("", f as unknown as typeof fetch)
      .edit({ selection: {} as never, prompt: "x" })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe("too slow");
    expect(err.reason).toBe("timeout");
    expect(err.files).toEqual([]);
  });

  it("throws if the stream ends without a done/error event", async () => {
    const f = async () => ndjson([{ type: "started" }]);
    const err = await createApi("", f as unknown as typeof fetch)
      .edit({ selection: {} as never, prompt: "x" })
      .catch((e) => e);
    expect(err.status).toBe(502);
  });

  it("treats a 200 JSON { ok: false } as a failure", async () => {
    const err = await createApi("", (async () => res(200, { ok: false, error: "nope" })) as unknown as typeof fetch)
      .edit({ selection: {} as never, prompt: "x" })
      .catch((e) => e);
    expect(err.message).toBe("nope");
  });

  it("cancelEdit POSTs /api/edit/cancel", async () => {
    const f = vi.fn(async () => res(200, { ok: true }));
    await createApi("", f as unknown as typeof fetch).cancelEdit!();
    expect(f).toHaveBeenCalledWith("/api/edit/cancel", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
  });
});

describe("describeEvent", () => {
  it("turns events into one line of progress", () => {
    expect(describeEvent({ type: "started" })).toBe("Starting your agent…");
    expect(describeEvent({ type: "agent-output", event: { type: "tool", message: "Edit a.tsx" } })).toBe("Edit a.tsx");
    expect(describeEvent({ type: "files-changed", files: [] })).toBeNull();
    expect(describeEvent({ type: "done" })).toBeNull();
  });
});

describe("createApi().undo", () => {
  it("POSTs JSON to /api/undo and returns the files put back", async () => {
    const f = vi.fn(async () => res(200, { ok: true, files: ["a.tsx", 3], restored: ["a.tsx"], removed: [] }));
    await expect(createApi("", f as unknown as typeof fetch).undo!()).resolves.toEqual({ files: ["a.tsx"] });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/undo");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
  });

  it("throws ApiError with the 409 reason and conflicting files", async () => {
    const f = async () => res(409, { ok: false, error: "Can't undo: a.tsx changed", reason: "conflict", files: ["a.tsx"] });
    const err = await createApi("", f as unknown as typeof fetch).undo!().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, reason: "conflict", files: ["a.tsx"], message: "Can't undo: a.tsx changed" });
  });
});

describe("designer notes (#299)", () => {
  it("POSTs add/update/delete/sync as JSON and returns the notes", async () => {
    const note = { id: "a", n: 1, src: "src/A.tsx:1:1", text: "hi" };
    const f = vi.fn(async () => res(200, { ok: true, note, notes: [note, { bad: true }] }));
    const api = createApi("", f as unknown as typeof fetch);
    await expect(api.addNote!({ src: "src/A.tsx:1:1", text: "hi", route: "/" })).resolves.toEqual([note]);
    await api.updateNote!("a", "yo");
    await api.deleteNote!("a");
    await api.syncNotes!(["src/A.tsx:1:1"], "/");
    const calls = f.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([u, i]) => [u, i.method, (i.headers as Record<string, string>)["content-type"], JSON.parse(i.body as string)])).toEqual([
      ["/api/session/notes", "POST", "application/json", { src: "src/A.tsx:1:1", text: "hi", route: "/" }],
      ["/api/session/notes/update", "POST", "application/json", { id: "a", text: "yo" }],
      ["/api/session/notes/delete", "POST", "application/json", { id: "a" }],
      ["/api/session/notes/sync", "POST", "application/json", { present: ["src/A.tsx:1:1"], route: "/" }],
    ]);
  });

  it("rejects with the server's error", async () => {
    const api = createApi("", (async () => res(400, { error: "A note needs some text." })) as unknown as typeof fetch);
    await expect(api.addNote!({ src: "src/A.tsx:1:1", text: "" })).rejects.toThrow("A note needs some text.");
  });
});

describe("parseSession check (RN-12)", () => {
  it("keeps a step's check pass when it holds together and drops one that doesn't", async () => {
    const { stepOf } = await import("./editor2/EditorHost.js");
    const result = { attempt: 1, passed: true, findings: [], rendered: true, score: { tokens: 3, components: 0, raw: 1, share: 0.75 }, durationMs: 500 };
    const check = { result, retried: false, marked: false };
    const parsed = parseSession({
      id: "s",
      cur: 3,
      steps: [
        { n: 1, kind: "prompt", check, at: "" },
        // A retry with no first look, and a score with a share but no values: both malformed, both dropped.
        { n: 2, kind: "prompt", check: { result, retried: true, marked: false }, at: "" },
        {
          n: 3,
          kind: "prompt",
          check: { result: { ...result, score: { tokens: 0, components: 0, raw: 0, share: 1 } }, retried: false, marked: false },
          at: "",
        },
      ],
    });
    expect(parsed!.steps[0]!.check).toEqual(check);
    expect(parsed!.steps[1]!).not.toHaveProperty("check");
    expect(parsed!.steps[2]!).not.toHaveProperty("check");
    expect(stepOf(parsed!.steps[0]!).check).toEqual(check);
    expect(stepOf(parsed!.steps[1]!)).not.toHaveProperty("check");
  });
});

describe("parseSession also (#509)", () => {
  it("keeps a multi-select step's other elements so History can show '+N more'", async () => {
    const { stepElements } = await import("./History.js");
    const parsed = parseSession({
      id: "s",
      cur: 2,
      steps: [
        {
          n: 1,
          kind: "prompt",
          src: "src/A.tsx:3:5",
          component: "Button",
          also: [
            { src: "src/A.tsx:9:5", component: "Button" },
            { src: "src/B.tsx:1:1" },
            { component: "X" },
            null,
            "src/C.tsx:1:1",
            { src: "src/D.tsx:2:2", component: 7 },
          ],
          at: "",
        },
        { n: 2, kind: "prompt", src: "src/A.tsx:3:5", also: "nope", at: "" },
      ],
    });
    expect(parsed!.steps[0]!.also).toEqual([{ src: "src/A.tsx:9:5", component: "Button" }, { src: "src/B.tsx:1:1" }, { src: "src/D.tsx:2:2" }]);
    expect(parsed!.steps[1]!).not.toHaveProperty("also");
    expect(stepElements(parsed!.steps[0]!)!.text).toContain("+3 more");
  });
});

describe("parseSession runs and checks (#879, #444)", () => {
  it("keeps a step's run id and its check result, and drops malformed ones", () => {
    const passed = { attempt: 1, passed: true, findings: [], rendered: true, score: { tokens: 2, components: 0, raw: 0, share: 1 }, durationMs: 300 };
    const failed = { ...passed, passed: false, findings: [{ kind: "off-token", message: "#d92d20 is not a token", blocking: true }] };
    const ok = { result: passed, retried: false, marked: false };
    const marked = { result: failed, retried: false, marked: true };
    const parsed = parseSession({
      id: "s",
      cur: 3,
      steps: [
        { n: 1, kind: "prompt", runId: "job-1", check: ok, at: "" },
        { n: 2, kind: "prompt", runId: "job-1", check: marked, at: "" },
        { n: 3, kind: "inspector", runId: 7, check: { result: "nope" }, at: "" },
      ],
    });
    expect(parsed!.steps[0]).toMatchObject({ runId: "job-1", check: ok });
    expect(parsed!.steps[1]).toMatchObject({ runId: "job-1", check: marked });
    expect(parsed!.steps[2]).not.toHaveProperty("runId");
    expect(parsed!.steps[2]).not.toHaveProperty("check");
  });
});

describe("parseFindings (#1203)", () => {
  it("keeps a client-boundary finding's message when it is a string, drops it otherwise", () => {
    const base = { file: "app/page.tsx", line: 3, kind: "client-boundary", value: "useState" };
    expect(parseFindings([{ ...base, message: 'add "use client"' }])).toEqual([{ ...base, message: 'add "use client"' }]);
    const [dropped] = parseFindings([{ ...base, message: 42 }])!;
    expect(dropped).toEqual(base);
    expect(dropped).not.toHaveProperty("message");
    expect(parseFindings([{ file: "a", line: 1, kind: "color", value: "#fff" }])).toEqual([{ file: "a", line: 1, kind: "color", value: "#fff" }]);
  });
});
