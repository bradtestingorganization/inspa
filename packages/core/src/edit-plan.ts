/**
 * Plan first (#736): for a broad prompt ("make this page feel more premium"), the agent
 * first proposes a short numbered plan (the files, components and tokens it will touch)
 * plus up to 3 questions, without editing anything. The designer answers the questions and
 * edits the plan inline, then **Run** executes the approved plan as one edit (one step,
 * one Undo), or Variants run it N ways.
 *
 * Everything here is pure apart from `planEdit`, which only calls the agent.
 */
import { describeElementContext, extractJson, PlanParseError } from "./plan.js";
import { formatSourceLabel } from "./source.js";
import type { AgentAdapter, AgentEvent, EditContext } from "./agent/types.js";

/** What the agent proposes before editing. */
export interface EditPlan {
  /** The numbered steps, in design terms (each one line). */
  steps: string[];
  /** Files it expects to touch, root-relative. */
  files: string[];
  /** Components it expects to touch, e.g. `InvoiceTable`. */
  components: string[];
  /** Design tokens it expects to use or change, e.g. `--color-accent`. */
  tokens: string[];
  /** Up to `MAX_PLAN_QUESTIONS` questions for the designer. */
  questions: string[];
}

/** The plan the designer approved: the (edited) steps plus their answers to the questions. */
export interface ApprovedPlan {
  steps: string[];
  answers?: Array<{ question: string; answer: string }>;
}

/** What the planner gets: the designer's request and the element context. */
export interface EditPlanRequest {
  prompt: string;
  context: EditContext;
}

export const MAX_PLAN_STEPS = 12;
export const MAX_PLAN_QUESTIONS = 3;
export const MAX_PLAN_LINE = 240;
/** At most this many files / components / tokens are listed. */
export const MAX_PLAN_TOUCHES = 20;

function clean(s: unknown, max = MAX_PLAN_LINE): string {
  return typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, max).trim() : "";
}

/** Strip a leading "1." / "1)" / "- " the agent (or designer) may have typed. */
function unnumber(s: string): string {
  return s.replace(/^(?:\d+[.)]|[-*•])\s+/, "");
}

function cleanList(v: unknown, max: number, opts: { unnumber?: boolean } = {}): string[] {
  const list = typeof v === "string" ? [v] : Array.isArray(v) ? v : [];
  const out: string[] = [];
  for (const item of list) {
    let s = clean(item);
    if (opts.unnumber) s = unnumber(s);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Read the planner's answer: JSON `{ steps, files, components, tokens, questions }`, possibly
 * wrapped in prose or a ``` fence. Throws `PlanParseError` without at least one step.
 */
export function parseEditPlan(raw: string): EditPlan {
  const json = extractJson(raw);
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new PlanParseError("the agent's plan is not a JSON object");
  const o = json as Record<string, unknown>;
  const steps = cleanList(o["steps"] ?? o["plan"], MAX_PLAN_STEPS, { unnumber: true });
  if (steps.length === 0) throw new PlanParseError("the agent's plan has no steps");
  return {
    steps,
    files: cleanList(o["files"], MAX_PLAN_TOUCHES),
    components: cleanList(o["components"], MAX_PLAN_TOUCHES),
    tokens: cleanList(o["tokens"], MAX_PLAN_TOUCHES),
    questions: cleanList(o["questions"], MAX_PLAN_QUESTIONS),
  };
}

/**
 * Validate an approved plan from a request body (the designer's edited steps and answers).
 * Empty steps and unanswered questions are dropped. Throws `PlanParseError` with a reason.
 */
export function normalizeApprovedPlan(input: unknown): ApprovedPlan {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new PlanParseError("plan must be an object");
  const o = input as Record<string, unknown>;
  if (!Array.isArray(o["steps"])) throw new PlanParseError("plan.steps must be a list");
  const steps = cleanList(o["steps"], MAX_PLAN_STEPS, { unnumber: true });
  if (steps.length === 0) throw new PlanParseError("the plan needs at least one step");
  const answers: NonNullable<ApprovedPlan["answers"]> = [];
  if (o["answers"] !== undefined) {
    if (!Array.isArray(o["answers"])) throw new PlanParseError("plan.answers must be a list");
    for (const a of o["answers"]) {
      if (!a || typeof a !== "object") continue;
      const r = a as Record<string, unknown>;
      const question = clean(r["question"]);
      const answer = clean(r["answer"]);
      if (question && answer) answers.push({ question, answer });
      if (answers.length >= MAX_PLAN_QUESTIONS) break;
    }
  }
  return { steps, ...(answers.length ? { answers } : {}) };
}

/** The prompt the planner receives. Read-only; asks for JSON only. */
export function buildEditPlanPrompt(req: EditPlanRequest): string {
  return [
    "You are planning a design change for a designer using Inspa, on a React app. Do NOT edit any files yet.",
    "The request may be broad. Read the relevant code, then propose a short numbered plan in design terms:",
    "what you will change, in which files and components, and which design tokens you will use or change.",
    `Ask at most ${MAX_PLAN_QUESTIONS} short questions, only where the designer's intent is genuinely unclear (none is fine).`,
    "",
    `Designer's request: ${req.prompt}`,
    "",
    ...describeElementContext(req.context),
    ...(req.context.also?.length
      ? ["", "Also selected (the request applies to these too):", ...req.context.also.map((a) => `- ${formatSourceLabel(a.target)}`)]
      : []),
    "",
    "Reply with JSON only, no prose, in this shape:",
    '{"steps":["Raise the header weight to 600 (--font-weight-strong)","…"],"files":["src/…"],"components":["…"],"tokens":["--…"],"questions":["…?"]}',
  ].join("\n");
}

/** The prompt lines that tell an edit run to carry out the approved plan (#736). */
export function describeApprovedPlan(plan: ApprovedPlan | undefined): string[] {
  if (!plan?.steps.length) return [];
  const lines = [
    "",
    "The designer reviewed and approved this plan. Carry it out, all of it, in this one edit, and nothing beyond it:",
    ...plan.steps.map((s, i) => `${i + 1}. ${s}`),
  ];
  if (plan.answers?.length) {
    lines.push("The designer's answers to your questions:");
    for (const a of plan.answers) lines.push(`- Q: ${a.question}`, `  A: ${a.answer}`);
  }
  return lines;
}

/** Words that make a prompt read as broad: the whole page/app, several screens, a vibe. */
const BROAD = [
  /\b(?:whole|entire|every|all(?: the)?|each|across(?: the)?)\s+(?:app|site|page|pages|screen|screens|view|views|flow|product)\b/i,
  /\b(?:pages|screens|views)\b/i,
  /\beverywhere\b/i,
  /\b(?:feel|look|vibe)s?\s+(?:more|less|like)\b/i,
  /\b(?:redesign|overhaul|revamp|rework|restyle|modernize|modernise)\b/i,
];

/**
 * Whether to suggest Plan for this prompt (#736), and why: when there's no selection, when
 * the selection spans more than one file (screen), or when the prompt reads as broad.
 * `null` means no suggestion.
 */
export function planSuggestion(prompt: string, sel: { selected: boolean; files?: string[] }): string | null {
  if (!prompt.trim()) return null;
  if (!sel.selected) return "Nothing is selected";
  if (new Set(sel.files ?? []).size > 1) return "The selection spans more than one screen";
  if (BROAD.some((re) => re.test(prompt))) return "This reads like a broad change";
  return null;
}

export interface PlanEditOptions extends EditPlanRequest {
  agent: AgentAdapter;
  /** App root; the planner may read files there (it never writes). */
  cwd: string;
  signal?: AbortSignal;
  onEvent?: (event: AgentEvent) => void;
}

/** Thrown by `planEdit` when no plan could be made; the message says why. */
export class EditPlanError extends Error {
  override name = "EditPlanError";
}

/** Ask the agent for a plan. Throws `EditPlanError` when it can't plan or the answer is unusable. */
export async function planEdit(opts: PlanEditOptions): Promise<EditPlan> {
  const { agent } = opts;
  if (!agent.planEdit) throw new EditPlanError(`The ${agent.name} agent can't plan before editing; turn Plan off to run the prompt directly.`);
  let raw: string;
  try {
    raw = await agent.planEdit(
      { prompt: opts.prompt, context: opts.context },
      { cwd: opts.cwd, ...(opts.signal ? { signal: opts.signal } : {}), ...(opts.onEvent ? { onEvent: opts.onEvent } : {}) },
    );
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    throw new EditPlanError(`Planning failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    return parseEditPlan(raw);
  } catch (err) {
    throw new EditPlanError(`The agent's plan couldn't be read (${err instanceof Error ? err.message : String(err)}). Try again, or turn Plan off.`);
  }
}
