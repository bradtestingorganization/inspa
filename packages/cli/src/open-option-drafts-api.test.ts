// ×3 with nothing selected (#1309, OP-3 drafts): each option is an explore draft set across the screens it changed,
// picked as one step. On a copy of the demo app (ledgerly) with the fake agent: POST /api/variants with an open
// target keeps every option on refs/inspa/explore/<session> before any pick, GET answers the set, and a pick lands
// the chosen option as one step (one undo) while the others stay as Rejected explore drafts with the reasons.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import * as core from "@inspa/core";
import { createOptionsCommand, keepAllOptionsCommand, listOptionsCommand } from "@inspa/protocol";
import { createVariantsApi } from "./api.js";
import { createSessionState } from "./session-state.js";

const LEDGERLY = fileURLToPath(new URL("../../../examples/ledgerly", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server | undefined;

interface OptionSetBody {
  name: string;
  options: Array<{
    label: string;
    draft?: string;
    screens: Array<{ route: string; files: string[] }>;
    files: string[];
    plan: { screens: string[]; files: string[] };
    metrics?: unknown;
    verdict?: string;
    reasons?: string[];
  }>;
}

async function ledgerly() {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-open-options-"));
  const repo = path.join(dir, "repo");
  await cp(LEDGERLY, repo, { recursive: true, filter: (src) => !src.includes("node_modules") && !src.includes(`${path.sep}.inspa`) });
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\nnode_modules/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const state = createSessionState(repo, { resume: false });
  const agent = new core.FakeAgent();
  const variants = createVariantsApi({
    root: repo,
    agent: () => agent,
    session: state,
    startDevServer: async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => {} }),
  });
  server = createServer((req, res) => {
    if (state.handle(req, res)) return;
    void variants.handle(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { repo, state, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const post = (base: string, p: string, body: unknown) =>
  fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
});

const ASK = { prompt: "Make overdue louder everywhere", target: { kind: "open" }, n: 3 };

describe("×3 with nothing selected keeps each option as an explore draft set (#1309)", () => {
  it("AC1 + AC3: three options, each listing its screens; B's draft holds B's version of every screen; git status clean", async () => {
    const { repo, state, base } = await ledgerly();
    const res = await post(base, "/api/variants", ASK);
    const out = (await res.json()) as {
      variants: Array<{ letter: string; branch: string; changedFiles: string[] }>;
      optionSet?: OptionSetBody;
      error?: string;
    };
    expect(res.status, out.error).toBe(200);
    const set = out.optionSet!;
    expect(set, JSON.stringify(out).slice(0, 400)).toBeDefined();
    expect(set.options.map((o) => o.label)).toEqual(["A", "B", "C"]);
    for (const o of set.options) {
      expect(o.screens.length).toBeGreaterThan(0);
      expect(o.files.length).toBeGreaterThan(0);
      expect(o.screens.flatMap((s) => s.files).sort()).toEqual([...new Set(o.files)].sort());
      expect(o.plan.files.length).toBeGreaterThan(0);
    }

    // GET answers the same set, for the decide strip.
    const got = (await (await fetch(`${base}/api/variants`)).json()) as { optionSet?: OptionSetBody };
    expect(got.optionSet).toEqual(set);
    // The protocol describes the set (#1309).
    expect(createOptionsCommand.response.parse(out).optionSet).toEqual(set);
    expect(listOptionsCommand.response.parse(got).optionSet).toEqual(set);

    // Previewing B: its explore draft holds B's version of every screen it changed: every line B changed is in it
    // (relative imports are re-pointed as if the draft lived in inspa/drafts/<id>/, as every explore draft's are).
    const b = set.options[1]!;
    const session = state.current()!;
    const draft = await core.readExploreDraft(repo, session.id, b.draft!);
    const branchB = out.variants.find((v) => v.letter === "b")!.branch;
    let changed = 0;
    for (const s of b.screens)
      for (const f of s.files) {
        const main = new Set(git(repo, "show", `main:${f}`).split("\n"));
        const kept = draft!.files.get(f)!.toString("utf8");
        for (const line of git(repo, "show", `${branchB}:${f}`).split("\n")) {
          if (main.has(line) || /^import /.test(line)) continue;
          expect(kept).toContain(line);
          changed++;
        }
      }
    expect(changed).toBeGreaterThan(0);
    // Each option has its own explore draft.
    expect(new Set(set.options.map((o) => o.draft)).size).toBe(3);

    // Before the pick the working tree is untouched.
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("AC2: pick B lands B's files in one step, ⌘Z takes all of them back; A and C stay as explore drafts with the reason", async () => {
    const { repo, state, base } = await ledgerly();
    const made = (await (await post(base, "/api/variants", ASK)).json()) as {
      variants: Array<{ id: string; letter: string; changedFiles: string[] }>;
      optionSet: OptionSetBody;
    };
    const b = made.variants.find((v) => v.letter === "b")!;
    const before = new Map<string, string>();
    for (const f of b.changedFiles) before.set(f, await readFile(path.join(repo, f), "utf8"));

    const res = await post(base, "/api/variants/continue", {
      id: b.id,
      why: "loud but calm",
      rejected: { A: "too red", C: "too busy" },
      criteria: ["reads at a glance"],
    });
    const out = (await res.json()) as {
      step: { n: number };
      kept?: { takes: Array<{ letter: string; verdict: string; explore?: string }> };
      keptError?: string;
      error?: string;
    };
    expect(res.status, out.error).toBe(200);
    expect(out.keptError).toBeUndefined();
    expect(out.kept!.takes.map((t) => [t.letter, t.verdict])).toEqual([
      ["A", "rejected"],
      ["B", "picked"],
      ["C", "rejected"],
    ]);
    for (const f of b.changedFiles) expect(await readFile(path.join(repo, f), "utf8")).not.toBe(before.get(f));
    const session = state.current()!;
    expect(session.cur).toBe(1);

    const drafts = await core.listExploreDrafts(repo, session.id);
    expect(drafts.map((d) => d.rejected?.option)).toEqual(["A", "C"]);
    expect(drafts[0]!.rejected).toMatchObject({ won: "B", reasons: ["too red"], criteria: ["reads at a glance"] });
    expect(drafts[1]!.rejected).toMatchObject({ won: "B", reasons: ["too busy"] });
    const intent = await core.readPickIntent(repo, session.id, made.optionSet.name);
    expect(intent?.status).toBe("picked B");

    // One undo takes every file B changed back.
    const undo = await post(base, "/api/session/undo", {});
    expect(undo.status).toBe(200);
    for (const f of b.changedFiles) expect(await readFile(path.join(repo, f), "utf8")).toBe(before.get(f));
  });

  it("Keep all: every option stays an explore draft set, none lands", async () => {
    const { repo, state, base } = await ledgerly();
    await post(base, "/api/variants", ASK);
    const res = await post(base, "/api/variants/keep-all", {});
    const out = (await res.json()) as { optionSet?: OptionSetBody; error?: string };
    expect(res.status, out.error).toBe(200);
    expect(out.optionSet!.options.map((o) => o.verdict)).toEqual(["kept", "kept", "kept"]);
    expect(keepAllOptionsCommand.response.safeParse(out).success).toBe(true);
    const drafts = await core.listExploreDrafts(repo, state.current()!.id);
    expect(drafts).toHaveLength(3);
    expect(drafts.every((d) => !d.rejected)).toBe(true);
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect((await post(base, "/api/variants/keep-all", {})).status).toBe(404);
  });

  it("a selection ×3 makes no option set", async () => {
    const { base } = await ledgerly();
    const got = (await (await fetch(`${base}/api/variants`)).json()) as { optionSet?: unknown };
    expect(got.optionSet).toBeUndefined();
  });
});
