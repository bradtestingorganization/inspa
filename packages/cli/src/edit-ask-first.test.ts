// Ask first through the product (#142): `POST /api/edit` with a real design session and real git, the fake agent
// plus five more files it writes (6 in all, over the default `maxFiles` of 5). The run does not land: no session
// step, the working tree as before, the step held on `refs/inspa/runs/<id>`. `POST /api/runs/approve` lands it as a
// step; `POST /api/runs/reject` drops it and leaves the files alone. A one-file edit lands as before.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, type AgentAdapter, writeAgentControls } from "@inspa/core";
import { createEditApi } from "./edit-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const CARD = `export function Card() {
  return (
    <section>
      <h2>Card</h2>
      <p className="lede">plain</p>
    </section>
  );
}
`;
const REL = "src/Card.tsx";
const LEDE = { src: `${REL}:5:7`, component: "Card", tag: "p", text: "plain" };
const EXTRA = Array.from({ length: 5 }, (_, i) => `src/parts/Part${i}.tsx`);

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;
let server: Server;
let base: string;
let state: SessionState;

/** The fake agent's edit, plus five new files when `wide` is on. */
let wide = true;
const fake = new FakeAgent();
const agent: AgentAdapter = {
  name: "fake",
  run: async (task, o) => {
    const r = await fake.run(task, o);
    if (!wide) return r;
    for (const f of EXTRA) {
      await mkdir(path.dirname(path.join(repo, f)), { recursive: true });
      await writeFile(path.join(repo, f), `export const ${path.basename(f, ".tsx")} = 1;\n`);
      o.onEvent?.({ type: "file-changed", message: `Wrote ${f}`, file: f });
    }
    return { ...r, changedFiles: [...(r.changedFiles ?? []), ...EXTRA] };
  },
};

type Held = { id: string; ref: string; reasons: string[]; maxFiles: number };
const status = () => git(repo, "status", "--porcelain", "--untracked-files=all");
/** The session steps the edits made (step 0 is the tree before the first one). */
const steps = async () =>
  ((await (await fetch(`${base}/api/session`)).json()) as { session: { steps: Array<{ n: number }> } | null }).session?.steps.filter((s) => s.n > 0).length ??
  0;
const post = async (route: string, body: object) => {
  const res = await fetch(`${base}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const edit = () =>
  post("/api/edit", { selection: LEDE, prompt: "make it pop" }) as Promise<{
    status: number;
    body: { ok: boolean; files?: string[]; needsApproval?: Held; message?: string };
  }>;

beforeEach(async () => {
  wide = true;
  dir = await mkdtemp(path.join(tmpdir(), "inspa-ask-first-"));
  repo = path.join(dir, "repo");
  await mkdir(path.join(repo, "src"), { recursive: true });
  await writeFile(path.join(repo, REL), CARD);
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  writeAgentControls(repo, { visualOnly: true, approval: { maxFiles: 5 } });
  state = createSessionState(repo, { resume: false });
  const handle = createEditApi({ root: repo, agent: () => agent, session: state });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!handle(req, res, url.pathname) && !state.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  if (server?.listening) await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe("ask first (#142) through POST /api/edit", () => {
  it("a 6-file run is held: no step until approve, then the step is there", async () => {
    const before = await steps();
    const res = await edit();
    expect(res.status).toBe(200);
    expect(res.body.files).toHaveLength(6);
    // Five new code files: new logic too (Visual only, #239, is on by default).
    expect(res.body.needsApproval).toMatchObject({ reasons: ["files", "behaviour"], maxFiles: 5 });
    expect(res.body.message).toContain("Held for your approval");
    const id = res.body.needsApproval!.id;

    expect(await steps()).toBe(before);
    expect(status()).toBe("");
    expect(git(repo, "rev-parse", `refs/inspa/runs/${id}`)).toMatch(/^[0-9a-f]{40}$/);
    const held = (await (await fetch(`${base}/api/runs/held`)).json()) as { runs: Array<{ id: string; files: string[]; step?: unknown }> };
    expect(held.runs.map((r) => r.id)).toEqual([id]);
    expect(held.runs[0]!.files).toHaveLength(6);
    expect(held.runs[0]!.step).toBeUndefined();

    const ok = await post("/api/runs/approve", { id });
    expect(ok).toMatchObject({ status: 200, body: { ok: true, id } });
    expect(ok.body.files).toHaveLength(6);
    expect(await steps()).toBe(before + 1);
    const session = (await (await fetch(`${base}/api/session`)).json()) as {
      session: { cur: number; steps: Array<{ kind: string; prompt?: string; files?: string[] }> };
    };
    expect(session.session.steps.at(-1)).toMatchObject({ kind: "prompt", prompt: "make it pop" });
    expect(ok.body.step).toBe(session.session.cur);
    expect(await readFile(path.join(repo, REL), "utf8")).not.toBe(CARD);
    for (const f of EXTRA) expect(existsSync(path.join(repo, f))).toBe(true);
    expect(((await (await fetch(`${base}/api/runs/held`)).json()) as { runs: unknown[] }).runs).toEqual([]);
    expect((await post("/api/runs/approve", { id })).status).toBe(404);
  });

  it("reject drops it and leaves the working tree as before", async () => {
    const before = await steps();
    const res = await edit();
    const id = res.body.needsApproval!.id;
    expect(await post("/api/runs/reject", { id })).toMatchObject({ status: 200, body: { ok: true, id } });
    expect(status()).toBe("");
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
    expect(await steps()).toBe(before);
    expect((await post("/api/runs/reject", { id })).status).toBe(404);
    expect((await post("/api/runs/reject", {})).status).toBe(400);
  });

  it("approve refuses with 409 conflict when a held file was changed since", async () => {
    const res = await edit();
    const id = res.body.needsApproval!.id;
    await writeFile(path.join(repo, REL), "// by hand\n");
    const refused = await post("/api/runs/approve", { id });
    expect(refused).toMatchObject({ status: 409, body: { ok: false, reason: "conflict", files: [REL] } });
    expect(await readFile(path.join(repo, REL), "utf8")).toBe("// by hand\n");
    expect(existsSync(path.join(repo, EXTRA[0]!))).toBe(false);
  });

  it("a one-file edit lands as before, with no approval", async () => {
    wide = false;
    const before = await steps();
    const res = await edit();
    expect(res.body.ok).toBe(true);
    expect(res.body.needsApproval).toBeUndefined();
    expect(res.body.files).toEqual([REL]);
    expect(await steps()).toBe(before + 1);
  });

  describe("a component other places use too", () => {
    beforeEach(async () => {
      wide = false;
      for (const name of ["Home", "About"])
        await writeFile(path.join(repo, `src/${name}.tsx`), `import { Card } from "./Card";\nexport const ${name} = () => <main><Card /></main>;\n`);
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", "two uses");
    });
    type Shared = { ok: boolean; needsApproval?: { id: string; reasons: string[]; onlyHere?: boolean; shared?: Array<{ name: string; places: number }> } };
    const ask = async (over: object = {}) => (await post("/api/edit", { selection: LEDE, prompt: "make it pop", ...over })).body as unknown as Shared;

    it("waits for only here or everywhere, and nothing changes meanwhile", async () => {
      const { needsApproval } = await ask();
      expect(needsApproval).toMatchObject({ reasons: ["shared"], shared: [{ name: "Card", places: 2 }] });
      expect(needsApproval).not.toHaveProperty("onlyHere");
      expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
      expect(await post("/api/runs/approve", { id: needsApproval!.id })).toMatchObject({ status: 200 });
      expect(await readFile(path.join(repo, REL), "utf8")).not.toBe(CARD);
    });

    it("lands when they said everywhere, in the request or in their words", async () => {
      expect((await ask({ reach: "all" })).needsApproval).toBeUndefined();
      expect((await ask({ prompt: "make it pop everywhere" })).needsApproval).toBeUndefined();
    });

    it("holds an agent that was told only here and changed them all anyway", async () => {
      expect((await ask({ reach: "here" })).needsApproval).toMatchObject({ reasons: ["shared"], onlyHere: true });
      expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
    });
  });
});
