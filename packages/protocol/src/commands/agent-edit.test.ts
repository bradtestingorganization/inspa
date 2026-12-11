import { describe, expect, it } from "vitest";
import { EditEventSchema, EditFailureSchema, EditStreamLineSchema } from "./agent-edit.js";
import { ErrorReplySchema } from "./command.js";
import { findCommand } from "./index.js";

/**
 * The bodies below are shaped as cli `edit-api.ts` (`handleEdit`, `handleNewPrototype`, `runJob`), `api.ts`
 * `postEditPlan` and core `directWriteSupport` build them, and as the UI sends them.
 */
type Method = "GET" | "POST";
const cmd = (method: Method, path: string) => {
  const c = findCommand(method, path);
  if (!c) throw new Error(`no command for ${method} ${path}`);
  return c;
};

const src = "src/billing/InvoiceTable.tsx:42:5";
const selection = { src, component: "InvoiceTable" };
/** A tiny PNG's worth of base64, built at run time. */
const png = Buffer.from("not really a png").toString("base64");
const diff = { file: "src/billing/InvoiceTable.tsx", status: "modified", diff: "@@ -1 +1 @@\n-a\n+b\n", added: 1, removed: 1, line: 42 };
const done = {
  type: "done",
  jobId: "j1",
  files: ["src/billing/InvoiceTable.tsx"],
  diffs: [diff],
  findings: [],
  summary: "Made the header bolder",
  headline: "Bolder header",
  usage: { provider: "fake", model: "fake-1" },
  timing: { queuedAt: "2026-11-28T15:00:00.000Z", mode: "scoped", model: "default", agentStartedMs: 4, doneMs: 90 },
  durationMs: 80,
};

describe("agent edit commands", () => {
  it("are found by method and path", () => {
    const names: Array<[Method, string, string]> = [
      ["POST", "/api/edit-plan", "edit.plan"],
      ["POST", "/api/edit", "edit.run"],
      ["POST", "/api/edit/cancel", "edit.cancel"],
      ["GET", "/api/prototypes", "edit.prototypes"],
      ["POST", "/api/prototypes", "edit.newPrototype"],
      ["POST", "/api/timing/reloaded", "edit.reloaded"],
      ["GET", "/api/direct-support", "edit.directSupport"],
    ];
    for (const [method, path, name] of names) expect(findCommand(method, path)?.name, `${method} ${path}`).toBe(name);
    expect(findCommand("HEAD", "/api/direct-support")?.name).toBe("edit.directSupport");
    expect(findCommand("GET", "/api/edit")).toBeUndefined();
    expect(findCommand("POST", "/api/direct-support")).toBeUndefined();
  });

  it("check an edit request", () => {
    const run = cmd("POST", "/api/edit");
    expect(run.request.safeParse({ selection, prompt: "bolder" }).success).toBe(true);
    const full = {
      selection: { ...selection, also: [{ src: "src/App.tsx:3:1", scope: "component" }], count: 2, rect: { x: 1 } },
      prompt: "make it feel premium",
      fresh: true,
      replaces: "t2",
      images: [{ mediaType: "image/png", data: png, name: "ref.png" }, { ref: "t1/0" }],
      asset: { name: "logo.svg", mediaType: "image/svg+xml", data: png },
      route: "/invoices?state=empty",
      token: { name: "--color-accent", value: "#2b59ff", kind: "color" },
      marks: [
        { kind: "note", text: "here", src, rect: { x: 0, y: 0, width: 10, height: 10 } },
        { n: 2, kind: "arrow" },
      ],
      plan: { steps: ["Raise the header weight"], answers: [{ question: "Which?", answer: "All" }] },
      view: { width: 1280, height: 800, theme: "dark" },
      fromHeldStep: "c4e6a82e-6666-41f7-af7e-efd46dc64e47",
    };
    expect(run.request.safeParse(full).success).toBe(true);
    expect(run.request.safeParse({ selection, prompt: "x", fromHeldStep: "../x" }).success, "not a run id").toBe(false);
    expect(run.request.safeParse({ selection, prompt: "x", fromHeldStep: "" }).success, "blank run id").toBe(false);
    expect(run.request.safeParse({ ...full, marks: null }).success).toBe(true);

    expect(run.request.safeParse({ prompt: "bolder" }).success, "no selection").toBe(false);
    expect(run.request.safeParse({ selection: { src: " " }, prompt: "bolder" }).success, "blank src").toBe(false);
    expect(run.request.safeParse({ selection, prompt: "  " }).success, "blank prompt").toBe(false);
    const also = Array.from({ length: 20 }, (_, i) => ({ src: `src/A.tsx:${i + 1}:1` }));
    expect(run.request.safeParse({ selection: { ...selection, also: also.slice(0, 19) }, prompt: "x" }).success).toBe(true);
    expect(run.request.safeParse({ selection: { ...selection, also }, prompt: "x" }).success, "21 elements").toBe(false);
    const five = Array.from({ length: 5 }, () => ({ ref: "t1/0" }));
    expect(run.request.safeParse({ selection, prompt: "x", images: five }).success, "5 images").toBe(false);
    expect(run.request.safeParse({ selection, prompt: "x", images: [{ mediaType: "image/gif", data: png }] }).success).toBe(false);
    expect(run.request.safeParse({ selection, prompt: "x", images: [{ mediaType: "image/png", data: `data:image/png;base64,${png}` }] }).success).toBe(false);
    expect(run.request.safeParse({ selection, prompt: "x", images: [{ ref: "entry-1" }] }).success).toBe(false);
    const big = "A".repeat(Math.ceil((4 * 1024 * 1024 + 3) / 3) * 4);
    expect(run.request.safeParse({ selection, prompt: "x", images: [{ mediaType: "image/png", data: big }] }).success, "over 4 MB").toBe(false);
    expect(run.request.safeParse({ selection, prompt: "x", asset: { mediaType: "image/svg+xml", data: "A".repeat(2_800_000) } }).success, "over 2 MB").toBe(
      false,
    );
    expect(run.request.safeParse({ selection, prompt: "x", asset: { mediaType: "application/pdf", data: png } }).success).toBe(false);
    expect(run.request.safeParse({ selection, prompt: "x", marks: [{ kind: "circle" }] }).success).toBe(false);
    expect(run.request.safeParse({ selection, prompt: "x", marks: [{ kind: "pen", src: "App.tsx" }] }).success).toBe(false);
    expect(run.request.safeParse({ selection, prompt: "x", marks: Array.from({ length: 21 }, () => ({ kind: "pen" })) }).success).toBe(false);
    expect(run.request.safeParse({ selection, prompt: "x", plan: { steps: [] } }).success).toBe(false);
    expect(run.request.safeParse({ selection, prompt: "x", token: { name: " --space-9 ", value: " 4px " } }).success, "trimmed as core does").toBe(true);
    const badTokens = [
      { name: "space-9", value: "4px" },
      { name: "---x", value: "4px" },
      { name: "--x", value: " " },
      { name: "--x", value: "4px; color: red" },
      { name: "--x", value: "/* hi */" },
    ];
    for (const token of badTokens) expect(run.request.safeParse({ selection, prompt: "x", token }).success, JSON.stringify(token)).toBe(false);
    expect(run.request.safeParse({ selection, prompt: "x", route: "//evil.example/" }).success).toBe(false);
    expect(run.request.safeParse({ selection, prompt: "x", view: { width: 50, height: 800 } }).success).toBe(false);
  });

  it("take the frame's state and its other states on the canvas in an edit's view (#444, RN-11 › Render)", () => {
    const run = cmd("POST", "/api/edit");
    const view = { width: 1280, height: 800, state: "empty", states: ["error", "pin-new-invoice"] };
    expect(run.request.safeParse({ selection, prompt: "x", view }).success).toBe(true);
    expect(run.request.safeParse({ selection, prompt: "x", view: { ...view, state: "Empty!" } }).success).toBe(false);
    expect(run.request.safeParse({ selection, prompt: "x", view: { ...view, states: ["a", "b", "c", "d", "e"] } }).success).toBe(false);
  });

  it("take the routes Used on names in an edit's view: same-origin paths, at most 3 (#444, RN-11 › Render, IN-11)", () => {
    const run = cmd("POST", "/api/edit");
    const view = { width: 1280, height: 800, usedOn: ["/clients", "/invoices/42?tab=items"] };
    expect(run.request.safeParse({ selection, prompt: "x", view }).success).toBe(true);
    for (const bad of ["clients", "//evil.example/x", "/\\evil", "https://evil.example/", "/a\nb"])
      expect(run.request.safeParse({ selection, prompt: "x", view: { ...view, usedOn: [bad] } }).success, bad).toBe(false);
    expect(run.request.safeParse({ selection, prompt: "x", view: { ...view, usedOn: ["/a", "/b", "/c", "/d"] } }).success).toBe(false);
  });

  it("check an edit's JSON answer and its failures", () => {
    const run = cmd("POST", "/api/edit");
    const { type: _t, timing: _ti, usage: _u, summary, ...rest } = done;
    const answer = { ok: true, ...rest, message: summary, history: 2, thread: "t3" };
    expect(run.response.safeParse(answer).success).toBe(true);
    const groups = [
      { file: "src/A.tsx", elements: 2, ok: true, changed: ["src/A.tsx"], summary: "ok", durationMs: 40 },
      { file: "src/B.tsx", elements: 1, ok: false, changed: [], error: "agent failed", durationMs: 30 },
    ];
    expect(run.response.safeParse({ ...answer, groups, partial: true, outOfScope: { reverted: ["x.ts"], kept: [] } }).success).toBe(true);
    expect(run.response.safeParse({ ...answer, partial: false }).success, "partial is only ever true").toBe(false);
    expect(run.response.safeParse({ ...answer, thread: undefined }).success).toBe(false);
    expect(run.response.safeParse({ ...answer, ok: false }).success).toBe(false);

    // Refused before it ran (400, 409, 422), and failed while it ran (499, 504, 500): one shape, also an ErrorReply.
    const refusals = [
      { ok: false, error: "prompt is required", reason: "invalid-request" },
      { ok: false, error: "Another edit is still running. Wait for it to finish or cancel it.", reason: "busy" },
      { ok: false, error: "--color-accent already exists", reason: "token-refused" },
      { ok: false, reason: "stale-source", why: "rev", at: src, error: "The file changed" },
      { ok: false, jobId: "j1", error: "Cancelled from the Inspa UI", reason: "cancelled", files: [], thread: "t3" },
    ];
    for (const r of refusals) {
      expect(EditFailureSchema.safeParse(r).success, r.error).toBe(true);
      expect(ErrorReplySchema.safeParse(r).success, r.error).toBe(true);
    }
    expect(EditFailureSchema.safeParse({ error: "x" }).success).toBe(false);
  });

  it("check each line of the edit stream", () => {
    const lines: unknown[] = [
      { type: "thread", id: "t3" },
      { type: "started", jobId: "j1", root: "/Users/me/ledgerly", selection, prompt: "bolder", agent: "fake", at: "2026-11-28T15:00:00.000Z" },
      {
        type: "context",
        jobId: "j1",
        summary: "<InvoiceTable> src/billing/InvoiceTable.tsx:42 · 12 tokens",
        context: { target: { file: "src/billing/InvoiceTable.tsx", line: 42, column: 5 }, tokens: [] },
      },
      { type: "group", jobId: "j1", index: 0, of: 2, file: "src/A.tsx", elements: 2, state: "queued" },
      { type: "agent-output", jobId: "j1", event: { type: "status", message: "Reading" } },
      { type: "agent-output", jobId: "j1", event: { type: "tool", message: "Read src/A.tsx", tool: "Read" }, group: { index: 0, file: "src/A.tsx" } },
      { type: "agent-output", jobId: "j1", event: { type: "file-changed", message: "Edited", file: "src/A.tsx" } },
      { type: "files-changed", jobId: "j1", files: ["src/A.tsx"] },
      { ...done, history: 0 },
    ];
    for (const line of lines) expect(EditStreamLineSchema.safeParse(line).success, JSON.stringify(line)).toBe(true);
    const error = {
      type: "error",
      jobId: "j1",
      reason: "agent-failed",
      message: "Not signed in",
      agentErrorKind: "auth",
      hint: "Run claude login",
      files: [],
      durationMs: 5,
    };
    expect(EditStreamLineSchema.safeParse(error).success).toBe(true);
    expect(EditEventSchema.safeParse(error).success).toBe(true);

    // The stream's `done` carries `history`; core's event does not need it.
    expect(EditStreamLineSchema.safeParse(done).success).toBe(false);
    expect(EditEventSchema.safeParse(done).success).toBe(true);
    // The two lines the CLI adds are not core events.
    expect(EditEventSchema.safeParse({ type: "thread", id: "t3" }).success).toBe(false);
    expect(
      EditStreamLineSchema.safeParse({ type: "prototype", slug: "billing", file: ".inspa/prototypes/billing.tsx", route: "/__inspa/proto/billing" }).success,
    ).toBe(true);
    expect(EditStreamLineSchema.safeParse({ ...error, reason: "exploded" }).success).toBe(false);
    expect(EditStreamLineSchema.safeParse({ type: "agent-output", jobId: "j1", event: { type: "file-changed", message: "x" } }).success).toBe(false);
    expect(EditStreamLineSchema.safeParse({ type: "group", jobId: "j1", index: 0, of: 1, file: "a", elements: 1, state: "paused" }).success).toBe(false);
  });

  it("keep a draft's import warning on the done line and the JSON answer (#392)", () => {
    // As cli edit-api sends it after a new screen's or a draft's edit whose draft crosses the import boundary.
    const draftImports = {
      findings: [{ file: "src/App.tsx", line: 3, specifier: "../inspa/drafts/welcome/A", rule: "app-imports-draft" }],
      lines: ["src/App.tsx:3 ../inspa/drafts/welcome/A (app-imports-draft: the app imports a draft)"],
      sentence: "The app uses this draft directly, but a draft stays out of the app until it's made real.",
    };
    const line = EditStreamLineSchema.safeParse({ ...done, history: 0, draftImports });
    expect(line.success).toBe(true);
    expect((line.data as { draftImports?: unknown }).draftImports, "the done line keeps draftImports").toEqual(draftImports);

    const run = cmd("POST", "/api/edit");
    const { type: _t, timing: _ti, usage: _u, summary, ...rest } = done;
    const answer = run.response.safeParse({ ok: true, ...rest, message: summary, history: 2, thread: "t3", draftImports });
    expect(answer.success).toBe(true);
    expect((answer.data as { draftImports?: unknown }).draftImports, "the JSON answer keeps draftImports").toEqual(draftImports);

    expect(EditStreamLineSchema.safeParse({ ...done, history: 0, draftImports: { ...draftImports, sentence: undefined } }).success).toBe(false);
  });

  it("check a plan", () => {
    const plan = cmd("POST", "/api/edit-plan");
    expect(plan.request.safeParse({ prompt: "make it premium", selection }).success).toBe(true);
    expect(plan.request.safeParse({ prompt: "make it premium", context: { target: { file: "src/A.tsx", line: 3 } } }).success).toBe(true);
    expect(plan.request.safeParse({ prompt: "make it premium" }).success, "no element").toBe(false);
    expect(plan.request.safeParse({ prompt: "x", selection, n: 27 }).success, "n is still checked").toBe(false);
    const answer = {
      plan: {
        steps: ["Raise the header weight to 600 (--font-weight-strong)"],
        files: ["src/A.tsx"],
        components: ["InvoiceTable"],
        tokens: ["--font-weight-strong"],
        questions: [],
      },
    };
    expect(plan.response.safeParse(answer).success).toBe(true);
    expect(plan.response.safeParse({ plan: { ...answer.plan, steps: [] } }).success).toBe(false);
    expect(plan.response.safeParse({ plan: { steps: ["x"] } }).success).toBe(false);
  });

  it("check cancel and the hot-reload timing", () => {
    const cancel = cmd("POST", "/api/edit/cancel");
    expect(cancel.response.safeParse({ ok: true, cancelled: "j1" }).success).toBe(true);
    expect(cancel.response.safeParse({ ok: true, cancelled: null }).success).toBe(true);
    expect(cancel.response.safeParse({ ok: true }).success).toBe(false);
    const reloaded = cmd("POST", "/api/timing/reloaded");
    expect(reloaded.request.safeParse({}).success).toBe(true);
    expect(reloaded.response.safeParse({ ok: true, recorded: false }).success).toBe(true);
    expect(reloaded.response.safeParse({ ok: true }).success).toBe(false);
  });

  it("check the new screens", () => {
    const list = cmd("GET", "/api/prototypes");
    const proto = { slug: "billing-overview", file: ".inspa/prototypes/billing-overview.tsx", route: "/__inspa/proto/billing-overview" };
    expect(list.response.safeParse({ prototypes: [] }).success).toBe(true);
    expect(
      list.response.safeParse({ prototypes: [{ ...proto, promote: { file: "src/app/billing-overview/page.tsx", route: "/billing-overview" } }] }).success,
    ).toBe(true);
    expect(list.response.safeParse({ prototypes: [proto] }).success, "no promote").toBe(false);
    expect(list.response.safeParse({ prototypes: [{ ...proto, slug: "Billing", promote: { file: "a", route: "/a" } }] }).success).toBe(false);

    const make = cmd("POST", "/api/prototypes");
    expect(make.request.safeParse({ prompt: "A billing overview" }).success).toBe(true);
    const sketch = { mediaType: "image/png", data: png, name: "sketch.png", blocks: [{ n: 1, label: "Header", x: 0, y: 0, w: 100, h: 12 }] };
    expect(make.request.safeParse({ prompt: "A billing overview", name: "Billing", sketch }).success).toBe(true);
    expect(make.request.safeParse({ prompt: " " }).success).toBe(false);
    expect(make.request.safeParse({ prompt: "x", sketch: { ref: "t1/0" } }).success, "a sketch carries its bytes").toBe(false);
    expect(make.request.safeParse({ prompt: "x", sketch: { ...sketch, blocks: [{ n: 0, x: 0, y: 0, w: 1, h: 1 }] } }).success).toBe(false);
    expect(make.request.safeParse({ prompt: "x", sketch: { ...sketch, blocks: [{ n: 1, x: 0, y: 0, w: 101, h: 1 }] } }).success).toBe(false);

    const { type: _t, summary, ...rest } = done;
    const answer = { ok: true, ...rest, message: summary, history: 0, thread: "t4", prototype: proto };
    expect(make.response.safeParse(answer).success).toBe(true);
    expect(make.response.safeParse({ ...answer, prototype: undefined }).success, "a new screen's answer names it").toBe(false);
  });

  it("check direct support", () => {
    const support = cmd("GET", "/api/direct-support");
    expect(support.request.safeParse({ src }).success).toBe(true);
    expect(support.request.safeParse({ src: `${src}#0123456789abcdef.fedcba9876543210` }).success).toBe(true);
    expect(support.request.safeParse({}).success).toBe(false);
    expect(support.request.safeParse({ src: "" }).success).toBe(false);
    expect(support.response.safeParse({ direct: true, via: "css-rule" }).success).toBe(true);
    expect(support.response.safeParse({ direct: false, via: "tailwind", reason: "shared", why: ".card styles other elements too" }).success).toBe(true);
    expect(support.response.safeParse({ direct: null, via: "tailwind" }).success).toBe(true);
    expect(support.response.safeParse({ direct: false, via: "css-rule" }).success, "a refusal says why").toBe(false);
    expect(support.response.safeParse({ direct: true, via: "inline" }).success).toBe(false);
  });
});

describe("screen draft takes (#138)", () => {
  it("asks for one more take of a draft by its slug", () => {
    const create = cmd("POST", "/api/prototypes");
    expect(create.request.safeParse({ prompt: "A settings page", slug: "settings" }).success).toBe(true);
    expect(create.request.safeParse({ prompt: "A settings page", slug: 3 }).success).toBe(false);
  });

  it("picks a take, as cli proposals-api.ts `handlePick` answers it", () => {
    const pick = cmd("POST", "/api/prototypes/pick");
    expect(pick.request.safeParse({ slug: "welcome", take: "B" }).success).toBe(true);
    const reasons = { why: "3 votes to 1", rejected: { A: "too busy", C: "weak on phone" } };
    expect(pick.request.safeParse({ slug: "welcome", take: "B", ...reasons }).success).toBe(true);
    expect(pick.request.safeParse({ slug: "welcome", take: "b" }).success, "one capital letter").toBe(false);
    expect(pick.request.safeParse({ slug: "welcome", take: "B", rejected: { aa: "x" } }).success).toBe(false);
    const files = ["inspa/drafts/welcome/intent.md"];
    const reply = { ok: true, slug: "welcome", take: "B", takes: ["A", "B", "C"], files, message: "Picked take B of welcome", step: 4 };
    expect(pick.response.safeParse(reply).success).toBe(true);
    expect(ErrorReplySchema.safeParse({ ok: false, reason: "no-take", error: "This screen has no take D." }).success).toBe(true);
  });
});

describe("open runs (#1133)", () => {
  const run = cmd("POST", "/api/edit");

  it("take a prompt with no selection when the target kind is open", () => {
    const open = { prompt: "make the invoices table header bold", target: { kind: "open", visible: ["/invoices", "/customers"], focus: "/invoices" } };
    expect(run.request.safeParse(open).success).toBe(true);
    expect(run.request.safeParse({ prompt: "add a footer to every screen", target: { kind: "open" } }).success).toBe(true);
    expect(run.request.safeParse({ prompt: "x" }).success, "no selection and no open target").toBe(false);
    expect(run.request.safeParse({ prompt: "x", target: { kind: "screen" } }).success, "unknown kind").toBe(false);
    expect(run.request.safeParse({ prompt: "x", target: { kind: "open", focus: "//evil.example/" } }).success, "focus off-origin").toBe(false);
    expect(run.request.safeParse({ prompt: " ", target: { kind: "open" } }).success, "blank prompt").toBe(false);
  });

  it("stream the plan as an event, after started and before the edit", () => {
    const plan = { type: "plan", jobId: "j1", screens: ["*"], items: [{ file: "src/App.tsx", screen: "*", why: "footer on every screen" }] };
    expect(EditEventSchema.safeParse(plan).success).toBe(true);
    expect(EditStreamLineSchema.safeParse(plan).success).toBe(true);
    expect(EditEventSchema.safeParse({ ...plan, items: [] }).success, "a plan names a file").toBe(false);
    expect(EditEventSchema.safeParse({ ...plan, items: [{ screen: "/invoices" }] }).success, "each item has a file").toBe(false);
  });
});
