/**
 * A prompt in an explore project (#721, master doc › Product features › PF-Explore, P0-12): the agent makes the
 * result as an explore draft, never in the working tree or the design session's history.
 *
 * Each take runs the agent in a scratch copy of the project (a detached checkout of the current commit in the
 * system temp folder, removed afterwards), on the same placeholder page a new prototype screen starts from
 * (`inspa/drafts/<name>/A.tsx`, so the take's relative imports resolve exactly as they will once it is made real).
 * The check pass (RN-11) runs on the take there, and off-token values send it back to the agent once with the tokens
 * to use, as an edit's check does (#444). The files it leaves in that folder are kept with core's
 * `createExploreDraft` on `refs/inspa/explore/<session>`.
 * One take by default (Decisions › "Defaults"); x3 gives three explore drafts beside each other, like "make this"
 * (#138's takes and pick model).
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  type AgentAdapter,
  buildContext,
  checkDiff,
  createExploreDraft,
  discoverTokens,
  DRAFTS_PATH,
  type EditTask,
  ExploreDraftError,
  exploreDraftId,
  loadConfig,
  toEditContext,
} from "@inspa/core";
import type { CheckFinding, ExploreDraftRecord, ExploreParent, Fidelity } from "@inspa/protocol";
import { prototypePrompt, prototypeSeed } from "./prototypes.js";

const run = promisify(execFile);

/** Most takes one prompt asks for (x3). */
export const MAX_EXPLORE_PROMPT_TAKES = 3;

export interface ExplorePromptInput {
  prompt: string;
  /** 1 (the default) to {@link MAX_EXPLORE_PROMPT_TAKES}. */
  takes?: number;
  /** The draft's name; made from the prompt when left out. */
  name?: string;
  parent?: ExploreParent | null;
  fidelity?: Fidelity;
  by?: string;
}

/** Every file under `dir`, `/`-separated and relative to it, with its text. */
function filesUnder(dir: string, under = ""): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(path.join(dir, under), { withFileTypes: true })) {
    const rel = under ? `${under}/${e.name}` : e.name;
    if (e.isDirectory()) Object.assign(out, filesUnder(dir, rel));
    else if (e.isFile()) out[rel] = readFileSync(path.join(dir, rel), "utf8");
  }
  return out;
}

/**
 * Run the agent on `input.prompt` once per take in a scratch copy and keep each result as an explore draft. Returns
 * their records, in take order. The project's folder, its index and the session are never written.
 */
export async function exploreFromPrompt(root: string, sessionId: string, input: ExplorePromptInput, agent: AgentAdapter): Promise<ExploreDraftRecord[]> {
  const prompt = String(input.prompt ?? "").trim();
  if (!prompt) throw new ExploreDraftError("bad-input", "Say what to make");
  const takes = input.takes ?? 1;
  if (!Number.isInteger(takes) || takes < 1 || takes > MAX_EXPLORE_PROMPT_TAKES)
    throw new ExploreDraftError("bad-input", `Ask for 1 to ${MAX_EXPLORE_PROMPT_TAKES} takes`);
  const abs = path.resolve(root);
  const top = (await run("git", ["rev-parse", "--show-toplevel"], { cwd: abs }).catch(() => undefined))?.stdout.trim();
  const head = top && (await run("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: top }).catch(() => undefined))?.stdout.trim();
  if (!top || !head) throw new ExploreDraftError("no-history", "Explore drafts need the project's history, and this folder has none yet");
  const base = exploreDraftId(input.name || prompt);
  const scratch = await mkdtemp(path.join(tmpdir(), "inspa-explore-run-"));
  const copy = path.join(scratch, "project");
  const made: ExploreDraftRecord[] = [];
  try {
    await run("git", ["worktree", "add", "--quiet", "--detach", copy, head], { cwd: top });
    const cwd = path.join(copy, path.relative(top, abs));
    for (let i = 0; i < takes; i++) {
      const letter = String.fromCharCode(65 + i);
      const name = takes > 1 ? `${base.slice(0, 62)}-${letter.toLowerCase()}` : base;
      const folder = `${DRAFTS_PATH}/${name}`;
      const file = `${folder}/A.tsx`;
      const dir = path.join(cwd, ...folder.split("/"));
      await rm(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      const seed = prototypeSeed(prompt.slice(0, 80));
      writeFileSync(path.join(cwd, file), seed.content);
      const context = toEditContext(buildContext({ root: cwd, src: seed.src(file), prompt }));
      const task: EditTask = { prompt: prototypePrompt(file, prompt), context, ...(takes > 1 ? { variant: i, variantCount: takes } : {}) };
      await agent.run(task, { cwd });
      // The check pass (RN-11, #444): off-token values send the take back once with the tokens they should be.
      // What is left after that stays in the draft as proposals (the render route reports them), never an error.
      const tokens = discoverTokens(cwd, loadConfig(cwd)).tokens;
      const first = checkDiff({ before: {}, after: filesUnder(dir), tokens });
      if (first.length) {
        const findings: CheckFinding[] = first.map((f) => ({
          kind: "off-token",
          blocking: true,
          message: f.suggestion ? `${f.value} is not a token; use ${f.suggestion}` : `${f.value} is not a token`,
          file: `${folder}/${f.file}`,
          line: f.line,
          value: f.value,
          ...(f.suggestion ? { suggestion: f.suggestion } : {}),
        }));
        await agent.run({ ...task, check: { attempt: 2, findings } }, { cwd });
      }
      const files = filesUnder(dir);
      made.push(
        await createExploreDraft(abs, sessionId, {
          name,
          parent: input.parent ?? null,
          intent: { asked: takes > 1 ? `${prompt} (take ${letter})` : prompt, ...(input.by ? { by: input.by } : {}) },
          ...(input.fidelity ? { fidelity: input.fidelity } : {}),
          files,
        }),
      );
    }
  } finally {
    await run("git", ["worktree", "remove", "--force", copy], { cwd: top }).catch(() => undefined);
    await rm(scratch, { recursive: true, force: true });
    await run("git", ["worktree", "prune"], { cwd: top }).catch(() => undefined);
  }
  return made;
}
