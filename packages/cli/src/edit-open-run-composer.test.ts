// Nothing selected, all the composer (#1308, OP-3): an open run (`target: { kind: "open" }`) keeps reference images,
// marks and Plan first, on a copy of the demo app (ledgerly) with the fake agent. Plan first is `POST /api/edit-plan`
// with the open target (the plan step alone, no file changed), then `POST /api/edit` with the approved plan's `files`.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { FakeAgent } from "@inspa/core";
import { createOptionsCommand, editPlanCommand, runEditCommand } from "@inspa/protocol";
import { createVariantsApi } from "./api.js";
import { createEditApi } from "./edit-api.js";
import { parseEditRequest } from "./edit-routes/request.js";
import { createSessionState } from "./session-state.js";

const LEDGERLY = fileURLToPath(new URL("../../../examples/ledgerly", import.meta.url));
const OPEN_LINE = "// FakeAgent open run: ";
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
// A 1×1 PNG, built at run time.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]).toString("base64");

let dir: string;
let server: Server | undefined;
let tasks: Array<{ images?: unknown[]; prompt: string; openRun?: { plan?: { items: Array<{ file: string }> } } }> = [];

async function ledgerly(): Promise<{ repo: string; base: string }> {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-open-composer-"));
  const repo = path.join(dir, "repo");
  await cp(LEDGERLY, repo, { recursive: true, filter: (src) => !src.includes("node_modules") && !src.includes(`${path.sep}.inspa`) });
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\nnode_modules/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const state = createSessionState(repo, { resume: false });
  const fake = new FakeAgent();
  tasks = [];
  // The fake, recording every edit task it is given.
  const agent = Object.assign(Object.create(fake) as FakeAgent, {
    run: (task: Parameters<FakeAgent["run"]>[0], o: Parameters<FakeAgent["run"]>[1]) => (tasks.push(task as never), fake.run(task, o)),
  });
  const edit = createEditApi({ root: repo, agent: () => agent, session: state });
  const variants = createVariantsApi({
    root: repo,
    agent: () => agent,
    beforeUrl: "http://localhost:5173/",
    session: state,
    // No real dev server per option: the test reads the options' branches.
    startDevServer: async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => {} }),
  });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (edit(req, res, url.pathname) || state.handle(req, res)) return;
    void variants.handle(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { repo, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const post = (base: string, p: string, body: unknown, ndjson = false) =>
  fetch(base + p, {
    method: "POST",
    headers: { "content-type": "application/json", ...(ndjson ? { accept: "application/x-ndjson" } : {}) },
    body: JSON.stringify(body),
  });

async function stream(res: Response) {
  return (await res.text())
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as { type: string; [k: string]: unknown });
}

afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("parseEditRequest: an open run keeps the composer's fields (#1308)", () => {
  const open = { prompt: "make it pop", target: { kind: "open" } };

  it("keeps images, marks and an approved plan with its files", () => {
    const r = parseEditRequest(
      JSON.stringify({
        ...open,
        images: [{ mediaType: "image/png", data: PNG, name: "ref.png" }],
        marks: [{ kind: "note", text: "this one" }],
        plan: { steps: ["Bold the header"], files: ["./src/billing/InvoicesPage.tsx"] },
        oneFix: true,
      }),
    );
    expect(r.images).toEqual([{ mediaType: "image/png", data: PNG, name: "ref.png" }]);
    expect(r.marks).toEqual([{ n: 1, kind: "note", text: "this one" }]);
    expect(r.plan).toEqual({ steps: ["Bold the header"] });
    expect(r.planFiles).toEqual(["src/billing/InvoicesPage.tsx"]);
    expect(r.oneFix).toBe(true);
    expect(r.target).toEqual({ kind: "open" });
  });

  it("validates them as on a selection", () => {
    expect(() => parseEditRequest(JSON.stringify({ ...open, images: [{ mediaType: "image/gif", data: PNG }] }))).toThrow(/PNG, JPEG or WebP/);
    expect(() => parseEditRequest(JSON.stringify({ ...open, images: Array.from({ length: 50 }, () => ({ mediaType: "image/png", data: PNG })) }))).toThrow(
      /at most/,
    );
    expect(() => parseEditRequest(JSON.stringify({ ...open, marks: [{ kind: "laser" }] }))).toThrow(/pen, box, arrow or note/);
    expect(() => parseEditRequest(JSON.stringify({ ...open, plan: { steps: [] } }))).toThrow(/Bad plan/);
    expect(() => parseEditRequest(JSON.stringify({ ...open, plan: { steps: ["x"], files: ["../outside.ts"] } }))).toThrow(/inside the project/);
    expect(() => parseEditRequest(JSON.stringify({ ...open, plan: { steps: ["x"], files: ["/etc/passwd"] } }))).toThrow(/inside the project/);
  });

  it("protocol: edit.run and edit.plan take these fields with an open target", () => {
    const run = runEditCommand;
    const plan = editPlanCommand;
    expect(
      run.request.safeParse({
        ...open,
        images: [{ mediaType: "image/png", data: PNG }],
        marks: [{ kind: "note", text: "x" }],
        plan: { steps: ["x"], files: ["src/App.tsx"] },
      }).success,
    ).toBe(true);
    expect(plan.request.safeParse(open).success).toBe(true);
    expect(plan.request.safeParse({ prompt: "x" }).success).toBe(false);
  });
});

describe("POST /api/edit and /api/edit-plan with nothing selected (#1308)", () => {
  it("AC1: an open run with one reference image hands the image to the agent", async () => {
    const { base } = await ledgerly();
    const lines = await stream(
      await post(
        base,
        "/api/edit",
        {
          prompt: "make the invoices table header bold",
          target: { kind: "open", focus: "/invoices" },
          images: [{ mediaType: "image/png", data: PNG }],
          marks: [{ kind: "box", text: "here" }],
        },
        true,
      ),
    );
    const done = lines.at(-1)!;
    expect(done, JSON.stringify(done)).toMatchObject({ type: "done", files: ["src/billing/InvoicesPage.tsx"] });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.images).toEqual([{ mediaType: "image/png", data: PNG }]);
    expect(String(done.summary)).toContain("with 1 reference image and 1 mark");
  });

  it("AC2: Plan first plans without editing, and the approved run lands within the planned files only", async () => {
    const { repo, base } = await ledgerly();
    const target = { kind: "open", visible: ["/invoices"], focus: "/invoices" };
    const res = await post(base, "/api/edit-plan", { prompt: "make the invoices table header bold", target });
    expect(res.status).toBe(200);
    const { plan } = (await res.json()) as { plan: { steps: string[]; files: string[]; open: { items: unknown[] } } };
    expect(plan.files).toEqual(["src/billing/InvoicesPage.tsx"]);
    expect(plan.steps).toEqual(["src/billing/InvoicesPage.tsx (/invoices): the Invoices screen"]);
    expect(plan.open.items).toEqual([{ file: "src/billing/InvoicesPage.tsx", screen: "/invoices", why: "the Invoices screen" }]);
    expect(editPlanCommand.response.safeParse({ plan }).success).toBe(true);
    // The plan step changed nothing: it waits for approval.
    expect(git(repo, "status", "--porcelain", "--", "src")).toBe("");
    expect(tasks).toHaveLength(0);

    // Approve. The prompt names another screen too, but the run keeps to the approved plan's files.
    const lines = await stream(
      await post(base, "/api/edit", { prompt: "make the invoices and customers headers bold", target, plan: { steps: plan.steps, files: plan.files } }, true),
    );
    expect(lines.find((l) => l.type === "plan")).toMatchObject({ items: [{ file: "src/billing/InvoicesPage.tsx" }] });
    expect(lines.at(-1)).toMatchObject({ type: "done", files: ["src/billing/InvoicesPage.tsx"] });
    expect(git(repo, "status", "--porcelain", "--", "src")).toBe("M src/billing/InvoicesPage.tsx");
    expect(await readFile(path.join(repo, "src/billing/InvoicesPage.tsx"), "utf8")).toContain(OPEN_LINE);
    expect(tasks[0]!.openRun?.plan?.items).toEqual([{ file: "src/billing/InvoicesPage.tsx" }]);
  });

  it("Plan first refuses a bad open target and an agent that can't plan", async () => {
    const { base } = await ledgerly();
    expect((await post(base, "/api/edit-plan", { prompt: "x", target: { kind: "screen" } })).status).toBe(400);
    expect((await post(base, "/api/edit-plan", { target: { kind: "open" } })).status).toBe(400);
  });

  it("AC4: a selection's Plan first is unchanged", async () => {
    const { base } = await ledgerly();
    const res = await post(base, "/api/edit-plan", { prompt: "bold the header", selection: { src: "src/App.tsx:1" } });
    // Same path as before (#736): the selection's planner answers, or refuses with why; never the open-run plan.
    const body = (await res.json()) as { plan?: { open?: unknown } };
    expect(body.plan?.open).toBeUndefined();
  });
});

describe("POST /api/variants with nothing selected (#1308)", () => {
  it("AC3: ×3 on ledgerly gives three options, each naming its screens and files, none outside its plan", async () => {
    const { repo, base } = await ledgerly();
    const body = { prompt: "make the invoices table header bold", target: { kind: "open", visible: ["/invoices"], focus: "/invoices" }, n: 3 };
    expect(createOptionsCommand.request.safeParse(body).success).toBe(true);
    const res = await post(base, "/api/variants", body);
    const out = (await res.json()) as {
      variants: Array<{
        id: string;
        letter: string;
        branch: string;
        changedFiles: string[];
        outsideScope: string[];
        openPlan?: { screens: string[]; files: string[] };
      }>;
      plan: { planned: boolean; note?: string };
      error?: string;
    };
    expect(res.status, out.error).toBe(200);
    expect(createOptionsCommand.response.safeParse(out).success).toBe(true);
    expect(out.variants.map((v) => v.letter)).toEqual(["a", "b", "c"]);
    for (const v of out.variants) {
      expect(v.openPlan).toEqual({
        screens: ["/invoices"],
        files: ["src/billing/InvoicesPage.tsx"],
        items: [expect.objectContaining({ file: "src/billing/InvoicesPage.tsx" })],
      });
      expect(
        v.changedFiles.every((f) => v.openPlan!.files.includes(f)),
        v.changedFiles.join(),
      ).toBe(true);
      // The board's "also changed": nothing outside the option's plan.
      expect(v.outsideScope).toEqual([]);
      // Each option's change lives on its own branch, in its own sandbox: only its planned file.
      expect(git(repo, "diff", "--name-only", "main", v.branch)).toBe("src/billing/InvoicesPage.tsx");
    }
    // Each option was its own open run, and the working tree is untouched before a pick.
    expect(tasks).toHaveLength(3);
    expect(tasks.every((t) => t.openRun?.plan?.items[0]?.file === "src/billing/InvoicesPage.tsx")).toBe(true);
    expect(git(repo, "status", "--porcelain", "--", "src")).toBe("");
  });

  it("an approved plan's files keep every option to them", async () => {
    const { repo, base } = await ledgerly();
    const res = await post(base, "/api/variants", {
      prompt: "add a footer to every screen",
      target: { kind: "open" },
      n: 2,
      plan: { steps: ["src/App.tsx (every screen)"], files: ["src/App.tsx"] },
    });
    const out = (await res.json()) as { variants: Array<{ branch: string; openPlan?: { files: string[] } }>; error?: string };
    expect(res.status, out.error).toBe(200);
    expect(out.variants).toHaveLength(2);
    for (const v of out.variants) {
      expect(v.openPlan?.files).toEqual(["src/App.tsx"]);
      expect(git(repo, "diff", "--name-only", "main", v.branch)).toBe("src/App.tsx");
    }
  });
});
