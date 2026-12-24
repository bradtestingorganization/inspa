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
 *
 * A prompt beside a real screen (`parent` with a `file`, FR-19, #775) starts each take from a copy of that screen's
 * file as the designer sees it now (session edits included), placed at the draft's `A.tsx` with its relative imports rewritten to
 * resolve from `inspa/drafts/<name>/` (the local modules it imports are already in the scratch copy, and stay where
 * they are once the draft is made real). Its `intent.md` names the screen, its file and the version it started from;
 * a parent with no file the copy has falls back to the placeholder page and says so in the intent.
 *
 * A prompt on an explore draft (`from`) starts each take from that draft's own files instead of the placeholder page
 * (its kit and stylesheets too) and keeps the result as new explore drafts beside it (`<id>-2`, or `<id>-a` to
 * `<id>-c` for x3), with its screen and fidelity: the draft it started from never changes, so a pick can still
 * choose it, and the losers stay as explore drafts with their reasons (Decisions › "Losing options").
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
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
  type DesignToken,
  type EditTask,
  ExploreDraftError,
  exploreDraftId,
  HTML_TAKE_FILE,
  htmlTakeCss,
  loadConfig,
  parentSeedReference,
  seedDefaultExportLine,
  parseCssTokens,
  pickedSkill,
  readExploreDraft,
  stateBranchOf,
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
  /** The explore draft to start from (a prompt on an explore draft); the placeholder page when left out. */
  from?: string;
  /** What `intent.md` says was asked, when it is not the prompt itself ("make this" over a screen, #775). */
  asked?: string;
}

/** The folder a starter-kit draft carries its kit in, as core's explore drafts keep it. */
const KIT_DIR = "kit";

/**
 * Where the agent's edit starts in a take: the first JSX element its default export returns, as `file:line:col`
 * (1-based, what a stamped source says). Undefined when the take has no default export with JSX in it.
 */
export function takeRootSrc(file: string, source: string): string | undefined {
  const start = source.search(/export\s+default\s+function\b/);
  if (start < 0) return undefined;
  const at = source.slice(start).search(/<[A-Za-z]/);
  if (at < 0) return undefined;
  const before = source.slice(0, start + at).split("\n");
  return `${file}:${before.length}:${before[before.length - 1]!.length + 1}`;
}

/** Relative module specifiers in a module: static and side-effect imports, re-exports and dynamic `import()`. */
const RELATIVE_SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"'\n]*)\2/g;

/**
 * `source` (the module at `fromFile`) with every relative import rewritten so it resolves the same module from
 * `toFile`. Both paths are `/`-separated and relative to the same folder; library imports are left alone.
 */
export function rewriteRelativeImports(source: string, fromFile: string, toFile: string): string {
  const fromDir = path.posix.dirname(fromFile);
  const toDir = path.posix.dirname(toFile);
  return source.replace(RELATIVE_SPECIFIER, (_all, lead: string, q: string, spec: string) => {
    let next = path.posix.relative(toDir, path.posix.join(fromDir, spec));
    if (!next.startsWith(".")) next = `./${next}`;
    if (spec.endsWith("/") && !next.endsWith("/")) next += "/";
    return `${lead}${q}${next}${q}`;
  });
}

/**
 * Where the agent's edit starts in a take seeded from a real screen: its default export's first JSX element, or
 * else the module's first JSX element (a screen exported as `export default Invoices` after its definition).
 */
function seedRootSrc(file: string, source: string): string | undefined {
  const root = takeRootSrc(file, source);
  if (root) return root;
  const at = source.search(/<[A-Za-z]/);
  if (at < 0) return undefined;
  const before = source.slice(0, at).split("\n");
  return `${file}:${before.length}:${before[before.length - 1]!.length + 1}`;
}

/**
 * A screen module with no default export (`export function InvoicesPage`) gets one for its take, naming its first
 * exported component, so the draft's page renders it; Make it real onto the screen takes that line out again.
 */
export function withDefaultExport(source: string): string {
  if (/\bexport\s+default\b|\bas\s+default\b/.test(source)) return source;
  const named = /\bexport\s+(?:function|const|class)\s+([A-Z][A-Za-z0-9_]*)/.exec(source)?.[1];
  return named ? `${source.replace(/\n*$/, "\n")}${seedDefaultExportLine(named)}\n` : source;
}

/** The parent screen's file, `/`-separated and relative to the project folder `dir`, when it has it. */
function parentFileIn(dir: string, parent: ExploreParent | null | undefined): string | undefined {
  if (!parent?.file) return undefined;
  const rel = path.relative(dir, path.resolve(dir, parent.file)).split(path.sep).join("/");
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
  if (!existsSync(path.join(dir, ...rel.split("/")))) return undefined;
  return rel;
}

/** The ask for a take that starts from an explore draft: change the screen already in `file`. */
/** The agent's task for an HTML take (DX-14): the page or shared section as HTML on the project's `:root` tokens. */
export function exploreHtmlPrompt(file: string, from: string, description: string): string {
  return [
    `Change the HTML in ${file} (a copy of ${from}): ${description.trim()}`,
    ``,
    `Rules for this file:`,
    `- Keep it plain HTML and CSS, the same kind of file as ${from}: no React, no build step, no new scripts.`,
    `- Use the project's design tokens: every :root variable in its stylesheets, as var(--name). Never hard-coded colours, spacing or sizes.`,
    `- Keep what the designer didn't ask to change. Don't change any other file.`,
  ].join("\n");
}

export function exploreRevisePrompt(file: string, description: string, hasKit: boolean): string {
  return [
    `Change the draft screen in ${file}: ${description.trim()}`,
    ``,
    `Rules for this file:`,
    `- Keep it one React module whose default export is the page component.`,
    hasKit
      ? `- Build it only from the components and tokens in ./kit/ next to it. Never write lookalike markup or hard-coded colours and spacing.`
      : `- Import and use the app's own components, layout and design tokens (relative imports from ${file} into the app's source). Never write lookalike markup or hard-coded colours and spacing.`,
    `- Keep what the designer didn't ask to change. Don't change any other file.`,
  ].join("\n");
}

/**
 * DX-11 (#1539): the `file:line:col` of the first element the page draws in frame state `state` (the first JSX tag
 * in its branch, core `stateBranchOf`), or undefined when nothing in the page draws that state by name.
 */
export function stateBranchSrc(file: string, source: string, state: string): string | undefined {
  const branch = stateBranchOf(source, state);
  if (!branch) return undefined;
  const rel = source.slice(branch.start, branch.end).search(/<[A-Za-z]/);
  if (rel < 0) return undefined;
  const before = source.slice(0, branch.start + rel).split("\n");
  return `${file}:${before.length}:${before[before.length - 1]!.length + 1}`;
}

/** Most characters of a state's fixture data a state ask quotes. */
const MAX_STATE_FIXTURE = 4000;

/**
 * A state's recorded fixture data (`inspa/fixtures/<state>.json`, E04 FR-3), cut to MAX_STATE_FIXTURE characters, or
 * undefined when the project has none for it (a state the app declares itself, as Ledgerly's `?state=empty`, or one
 * derived from the live data: `empty`, `error`, `loading`).
 */
export function stateFixture(dir: string, state: string): string | undefined {
  const file = path.join(dir, "inspa", "fixtures", `${state}.json`);
  try {
    const text = readFileSync(file, "utf8");
    return text.length > MAX_STATE_FIXTURE ? `${text.slice(0, MAX_STATE_FIXTURE)}\n…` : text;
  } catch {
    return undefined;
  }
}

/**
 * DX-11 (#1539): the ask for a take of a screen pinned to a frame state. The take explores what the page draws in
 * that state (its empty, error or loading branch) and leaves every other state's code as it is, so Make it real
 * changes only that branch. The state's fixture data, when the project has it, rides with the ask.
 */
export function withStateAsk(ask: string, state: string, fixture?: string): string {
  return [
    ask,
    ``,
    `The designer is exploring the screen's "${state}" state, not its default one:`,
    `- Change only what the page draws in the "${state}" state (its ${state} branch). Leave the code of every other state exactly as it is.`,
    `- If nothing in the file draws the "${state}" state (it is data only), say so and change nothing.`,
    ...(fixture ? [``, `The "${state}" state's data (inspa/fixtures/${state}.json):`, "```json", fixture, "```"] : []),
  ].join("\n");
}

/**
 * The check pass's view of a take's folder (RN-11), the same as core's `checkExploreDraft`: the take's own files
 * against the project's tokens plus any its `kit/` stylesheets carry. The kit is the draft's system, not its take.
 */
function checkInput(cwd: string, files: Record<string, string>): { before: Record<string, string>; after: Record<string, string>; tokens: DesignToken[] } {
  const tokens = [...discoverTokens(cwd, loadConfig(cwd)).tokens];
  const after: Record<string, string> = {};
  for (const [file, text] of Object.entries(files)) {
    if (file.startsWith(`${KIT_DIR}/`)) {
      if (file.endsWith(".css")) tokens.push(...parseCssTokens(text).map((t) => ({ ...t, file })));
    } else if (HTML_TAKE_FILE.test(file)) after[`${file}.css`] = htmlTakeCss(text);
    else after[file] = text;
  }
  return { before: {}, after, tokens };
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
  const skill = pickedSkill(abs, prompt);
  const top = (await run("git", ["rev-parse", "--show-toplevel"], { cwd: abs }).catch(() => undefined))?.stdout.trim();
  const head = top && (await run("git", ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: top }).catch(() => undefined))?.stdout.trim();
  if (!top || !head) throw new ExploreDraftError("no-history", "Explore drafts need the project's history, and this folder has none yet");
  const source = input.from !== undefined ? await readExploreDraft(abs, sessionId, input.from) : undefined;
  if (input.from !== undefined && !source) throw new ExploreDraftError("not-found", `There is no explore draft "${input.from}"`);
  const seedFiles = source ? Object.fromEntries([...source.files].map(([f, b]) => [f, b.toString("utf8")])) : undefined;
  // DX-14 (#1601): beside an HTML page or shared section, each take is HTML (`A.html`), started from that file.
  const htmlParent = !seedFiles && /\.html?$/i.test(parentFileIn(abs, input.parent) ?? "");
  const takeFile = seedFiles
    ? seedFiles["A.tsx"] !== undefined
      ? "A.tsx"
      : Object.keys(seedFiles).find((f) => /^[A-Z]\.(?:tsx|html)$/.test(f))
    : htmlParent
      ? "A.html"
      : "A.tsx";
  if (!takeFile) throw new ExploreDraftError("bad-input", `Explore draft "${input.from}" has no screen to start from`);
  const hasKit = !!seedFiles && Object.keys(seedFiles).some((f) => f.startsWith(`${KIT_DIR}/`));
  const base = exploreDraftId(input.name || source?.record.id || prompt);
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
      const file = `${folder}/${takeFile}`;
      const dir = path.join(cwd, ...folder.split("/"));
      await rm(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      let task: EditTask;
      // The screen as the designer sees it now (the project's folder, session edits included), not as last saved.
      const parentFile = !seedFiles ? parentFileIn(abs, input.parent) : undefined;
      const parentText = parentFile ? readFileSync(path.join(abs, ...parentFile.split("/")), "utf8") : undefined;
      const parentSrc = parentText !== undefined ? seedRootSrc(file, parentText) : undefined;
      if (htmlParent && parentFile && parentText !== undefined && parentSrc) {
        writeFileSync(path.join(cwd, file), parentText);
        const context = toEditContext(buildContext({ root: cwd, src: parentSrc, prompt }));
        task = { prompt: exploreHtmlPrompt(file, parentFile, prompt), context, ...(takes > 1 ? { variant: i, variantCount: takes } : {}) };
      } else if (parentFile && parentText !== undefined && parentSrc) {
        const seeded = withDefaultExport(rewriteRelativeImports(parentText, parentFile, file));
        writeFileSync(path.join(cwd, file), seeded);
        // DX-11: pinned to a state, the take starts at what the page draws in that state (its branch), not the page's root.
        const stateSrc = input.parent?.state ? stateBranchSrc(file, seeded, input.parent.state) : undefined;
        const context = toEditContext(buildContext({ root: cwd, src: stateSrc ?? parentSrc, prompt }));
        // DX-11 (#1539): a screen pinned to a state explores that state, with its fixture data, not the default.
        const revise = exploreRevisePrompt(file, prompt, false);
        const asked = input.parent?.state ? withStateAsk(revise, input.parent.state, stateFixture(abs, input.parent.state)) : revise;
        task = { prompt: asked, context, ...(takes > 1 ? { variant: i, variantCount: takes } : {}) };
      } else if (seedFiles) {
        for (const [f, text] of Object.entries(seedFiles)) {
          mkdirSync(path.dirname(path.join(dir, ...f.split("/"))), { recursive: true });
          writeFileSync(path.join(dir, ...f.split("/")), text);
        }
        const src = takeFile.endsWith(".html") ? seedRootSrc(file, seedFiles[takeFile]!) : takeRootSrc(file, seedFiles[takeFile]!);
        if (!src) throw new ExploreDraftError("bad-input", `Explore draft "${input.from}" has no screen to start from`);
        const context = toEditContext(buildContext({ root: cwd, src, prompt }));
        task = { prompt: exploreRevisePrompt(file, prompt, hasKit), context, ...(takes > 1 ? { variant: i, variantCount: takes } : {}) };
      } else {
        const seed = prototypeSeed(prompt.slice(0, 80));
        writeFileSync(path.join(cwd, file), seed.content);
        const context = toEditContext(buildContext({ root: cwd, src: seed.src(file), prompt }));
        task = { prompt: prototypePrompt(file, prompt), context, ...(takes > 1 ? { variant: i, variantCount: takes } : {}) };
      }
      if (skill) task = { ...task, skill };
      await agent.run(task, { cwd });
      // The check pass (RN-11, #444): off-token values send the take back once with the tokens they should be.
      // What is left after that stays in the draft as proposals (the render route reports them), never an error.
      const first = checkDiff(checkInput(cwd, filesUnder(dir)));
      if (first.length) {
        const findings: CheckFinding[] = first.map((f) => ({
          kind: "off-token",
          blocking: true,
          message: f.suggestion ? `${f.value} is not a token; use ${f.suggestion}` : `${f.value} is not a token`,
          // An HTML take's values are found in the CSS it writes (`A.html.css`): name the take, not a line of that.
          ...(f.file.endsWith(".html.css") ? { file: `${folder}/${f.file.slice(0, -4)}` } : { file: `${folder}/${f.file}`, line: f.line }),
          value: f.value,
          ...(f.suggestion ? { suggestion: f.suggestion } : {}),
        }));
        await agent.run({ ...task, check: { attempt: 2, findings } }, { cwd });
      }
      const files = filesUnder(dir);
      const references = source
        ? [...source.record.intent.references, `explore draft ${source.record.id}`]
        : input.parent && parentFile && parentSrc
          ? [parentSeedReference(input.parent.route, parentFile, createHash("sha256").update(parentText!).digest("hex"))]
          : input.parent
            ? [`screen ${input.parent.route} has no file to start from, so this started from a blank page`]
            : undefined;
      made.push(
        await createExploreDraft(abs, sessionId, {
          name,
          parent: input.parent ?? source?.record.parent ?? null,
          intent: {
            asked: takes > 1 ? `${input.asked?.trim() || prompt} (take ${letter})` : input.asked?.trim() || prompt,
            ...(input.by ? { by: input.by } : {}),
            ...(references ? { references } : {}),
          },
          ...(input.fidelity || source ? { fidelity: input.fidelity ?? source!.record.fidelity } : {}),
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
