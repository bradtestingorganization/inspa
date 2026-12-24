/** The words of one step of a design session (`stepTitle`): its prompt, else its summary, else what kind of step it is. */
import { designHeadline } from "./design.js";
import type { SessionStep } from "./api.js";
import { headlineOf } from "./ViewMore.js";

const KIND_LABEL: Record<string, string> = {
  prompt: "Prompt",
  variant: "Option",
  inspector: "Style",
  text: "Text",
  move: "Move",
  manual: "Outside edit",
  tokens: "Design system",
  insert: "Insert",
  swap: "Swap",
  revert: "Reset",
};

/** A source or style file, with its `:line[:col]`: what Simple never shows (#31, #187). */
const FILE_PATH = String.raw`(?:[\w@.-]+\/)*[\w@-][\w@.-]*\.(?:tsx|ts|jsx|js|mjs|cjs|css|scss|sass|less|html|vue|svelte|astro|mdx)(?::\d+){0,2}\b`;
const PATHS_IN_PARENS = new RegExp(String.raw`\s*\(\s*${FILE_PATH}(?:\s*,\s*${FILE_PATH})*\s*\)`, "g");
const PATH_WITH_PREPOSITION = new RegExp(String.raw`(?:\s+(?:at|in|from))?\s*${FILE_PATH}`, "g");

/** The text with its file paths taken out, and the `at` / `in` / `(…)` that named them. */
export function withoutFilePaths(text: string): string {
  return text
    .replace(PATHS_IN_PARENS, "")
    .replace(PATH_WITH_PREPOSITION, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
}

/**
 * The step's headline: the prompt, else its summary, else what kind of step it is.
 * A design edit's prompt is the agent's whole instruction, so it reads as one short line instead (#187),
 * and in Simple (`filePaths: false`) no headline names a file.
 */
export function stepTitle(step: SessionStep, opts: { filePaths?: boolean } = {}): string {
  if (step.n === 0) return "Session start";
  const kind = KIND_LABEL[step.kind] ?? "Step";
  const design = step.prompt ? designHeadline(step.prompt) : null;
  let title: string;
  if (design) title = design.lead ? headlineOf(design.lead) : design.text;
  else if (step.prompt) title = step.prompt;
  else if (step.summary) title = headlineOf(step.summary);
  else title = kind;
  if (opts.filePaths !== false) return title;
  return withoutFilePaths(title) || kind;
}
