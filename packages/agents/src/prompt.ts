/**
 * The provider-neutral edit prompt (#1081): the text every agent adapter (Claude, OpenAI,
 * Cursor) sends. Pure string building with no SDK imports, so a new provider imports this
 * module, not another adapter. `claude.ts` re-exports `buildEditPrompt` as `buildClaudePrompt`.
 */
import { formatSourceLabel } from "@inspa/protocol";
import type { EditContext, EditTask, SessionPrimer } from "./adapter.js";
import { scopedInstructions, WIDER_MARKER, widerInstructions, type WiderRetry } from "./mode.js";
import { describeOpenPlan, describeOpenRun } from "./open-run.js";
import { describeScreen } from "./screen.js";
import { describeApprovedPlan, describeContextFiles, describeDirection, describeElementContext, describeHouseRules } from "./prompt-parts.js";

function withoutTokens(context: EditContext): EditContext {
  const { tokens: _tokens, ...rest } = context;
  return rest;
}

/** Prompt lines saying whether the designer chose this instance or the whole shared component (#118). */
export function describeScope(scope: EditTask["context"]["scope"]): string[] {
  if (!scope) return [];
  const name = scope.component ? `<${scope.component}>` : "the component";
  const uses = scope.uses !== undefined ? ` (${scope.uses} use${scope.uses === 1 ? "" : "s"} in the app)` : "";
  if (scope.kind === "instance" && scope.outside) {
    const why =
      scope.outside.from === "outside"
        ? `${name} itself is defined outside this project${scope.outside.where ? ` (${scope.outside.where})` : ""}`
        : scope.outside.from === "package"
          ? `${name} itself comes from an installed package${scope.outside.where ? ` (${scope.outside.where})` : ""}`
          : `the element ${name} renders is not written as JSX in this project's files`;
    return [
      `Scope: the selected element is a USE of the component ${name}${scope.instance ? `, at ${scope.instance}` : ""}. ${why[0]!.toUpperCase()}${why.slice(1)}, so it cannot be edited here.`,
      `Change only this use: its props, children or className at the call site. Do not edit any file outside this project, and do not edit an element around the use instead.`,
    ];
  }
  if (scope.kind === "instance") {
    return [
      `Scope: the designer chose THIS INSTANCE only${scope.instance ? ` (${scope.instance})` : ""}.`,
      `Change only this use of ${name}, e.g. its props or className at the call site. Do not edit the shared component${scope.definition ? ` (${scope.definition})` : ""}${uses}.`,
    ];
  }
  return [
    `Scope: the designer chose THE ${name} COMPONENT itself${scope.definition ? ` (${scope.definition})` : ""}.`,
    `Edit the component definition; the change applies to every use${uses}.`,
  ];
}

/**
 * The "Earlier in this design session" block (#207), so follow-ups like "bigger"
 * or "the same for the footer" have their referent. Empty when there's no history.
 */
export function describeHistory(history: EditTask["history"]): string[] {
  if (!history?.length) return [];
  const lines = [
    "Earlier in this design session (newest first). The designer's request may build on these steps,",
    'e.g. "bigger", "a bit less" or "do the same to the footer": read it in their light. These changes are already in the code.',
  ];
  history.forEach((step, i) => {
    const where = step.src ? ` on ${step.component ? `<${step.component}> ` : ""}${step.src}` : "";
    lines.push(`${i + 1}. "${step.prompt}"${where}`);
    if (step.files.length) lines.push(`   Files: ${step.files.join(", ")}`);
    if (step.summary) lines.push(`   Result: ${step.summary}`);
    if (step.diff) lines.push("   Diff:", "```diff", step.diff, "```");
  });
  lines.push("");
  return lines;
}

/**
 * RN-6 (#1201): the designer's answers from earlier in this run, so a fresh agent call (the check pass's retry, RN-10's
 * one fix) builds on them instead of asking the same question again. Empty when nothing was asked.
 */
export function describeAnswers(answers: EditTask["answers"]): string[] {
  if (!answers?.length) return [];
  const lines = ["Earlier in this run you asked the designer, and they answered. Use these answers; do not ask these questions again:"];
  for (const a of answers) lines.push(`- Q: ${a.question}`, `  A: ${a.answer}`);
  lines.push("");
  return lines;
}

/** The line of `source` (which starts at line `startLine`) that is line `line` of the file, trimmed; undefined when it is not there or blank. */
function shownLine(source: string | undefined, startLine: number | undefined, line: number): string | undefined {
  const text = source?.split(/\r?\n/)[line - (startLine ?? 1)]?.trim();
  return text || undefined;
}

/**
 * The selected element by its own source (#1592), so the agent finds it by what it is and not only
 * by a line number: the file can change between the designer's selection and the agent's edit, and
 * the element at the old line is then a neighbour. Empty when the context has no source around it.
 */
export function describeElementSource(context: Pick<EditContext, "target" | "surroundingSource" | "surroundingStartLine" | "also">): string[] {
  const own = shownLine(context.surroundingSource, context.surroundingStartLine, context.target.line);
  if (!own) return [];
  return [
    `The selected element starts on line ${context.target.line} with: ${own}`,
    `Line numbers are from the moment it was selected. If the file has changed since, find ${context.also?.length ? "each selected element" : "the element"} by its source, not by its line number; ` +
      "if you cannot tell which element it is, change nothing and say so.",
  ];
}

/**
 * Multi-select (#257): the other selected elements, so one request ("same padding
 * on all of these") is applied to every one of them in this edit.
 */
export function describeAlso(also: EditTask["context"]["also"]): string[] {
  if (!also?.length) return [];
  const lines = [
    "",
    `The designer selected ${also.length + 1} elements: the one above and the ${also.length} below. Apply the request to EVERY one of them, each at its own location, so they end up consistent.`,
  ];
  also.forEach((a, i) => {
    lines.push(`${i + 2}. ${formatSourceLabel(a.target)}${a.props && Object.keys(a.props).length ? ` props ${JSON.stringify(a.props)}` : ""}`);
    // Their components (#1368): which of these is a component definition (every use changes) or one call site.
    for (const line of describeScope(a.scope)) lines.push(`   ${line}`);
    if (a.surroundingSource) {
      const own = shownLine(a.surroundingSource, a.surroundingStartLine, a.target.line);
      if (own) lines.push(`   It starts on line ${a.target.line} with: ${own}`);
      lines.push(`   Source from line ${a.surroundingStartLine ?? 1}:`, "```tsx", a.surroundingSource, "```");
    }
  });
  return lines;
}

/**
 * Parallel multi-select (#1367): what one of several concurrent runs is told, right after the
 * request: other runs are doing the rest, so it does only its own elements and leaves their files alone.
 */
export function describePart(part: EditTask["part"]): string[] {
  if (!part) return [];
  const others = part.otherFiles.length ? ` (${part.otherFiles.join(", ")})` : "";
  return [
    `This request is being carried out by ${part.of} runs at once, one per source file. You are run ${part.index + 1} of ${part.of}.`,
    `Do only the part of the request that concerns the elements listed below. Other runs are editing the other files${others} right now: do not read or change those.`,
    "",
  ];
}

const MARK_WORDS: Record<string, string> = { pen: "Freehand mark", box: "Box", arrow: "Arrow pointing at", note: "Note" };

/**
 * Draw on the page (#734): the designer's marks over the screen, numbered as on the annotated
 * screenshot, each with the element it is on, so "make this bigger" with a circle has its referent.
 */
export function describeMarks(marks: EditTask["context"]["marks"]): string[] {
  if (!marks?.length) return [];
  const lines = [
    "",
    `The designer drew ${marks.length === 1 ? "a mark" : `${marks.length} marks`} on the screen to show what they mean (numbered as on the annotated screenshot, when one is attached). Read the request in their light:`,
  ];
  for (const m of marks) {
    const what = MARK_WORDS[m.kind] ?? "Mark";
    const on = m.src
      ? ` ${m.kind === "arrow" ? "" : "on "}${m.component ? `<${m.component}> ` : m.tag ? `<${m.tag}> ` : ""}${m.src}`
      : " (not on a source element)";
    const text = m.text ? `: "${m.text}"` : "";
    lines.push(`${m.n}. ${what}${on}${text}`);
  }
  return lines;
}

/**
 * Build from a Figma frame (#738): where to read the design (the Figma MCP server, or the
 * attached image) and the component inventory to build it with. Empty for ordinary edits.
 */
export function describeDesignReference(task: EditTask): string[] {
  const lines: string[] = [];
  const f = task.figma;
  if (f) {
    const frame = f.nodeId ? `frame ${f.nodeId} of Figma file ${f.fileKey}` : `Figma file ${f.fileKey}`;
    lines.push("", `The designer linked a Figma design: ${f.url} (${frame}).`);
    if (f.mcp) {
      lines.push(
        `Read it with the "${f.mcp.server}" Figma MCP server's read-only tools (e.g. mcp__${f.mcp.server}__get_design_context` +
          `${f.nodeId ? ` with nodeId "${f.nodeId}"` : ""}, and mcp__${f.mcp.server}__get_screenshot to see it) before editing.`,
        "Treat its generated code as a description of the design, not code to paste: rebuild it with this project's components and tokens.",
      );
    } else if (task.images?.length) {
      lines.push("No Figma MCP server is configured for this project, so work from the attached image of the frame instead.");
    } else {
      lines.push(
        "No Figma MCP server is configured for this project and no image of the frame is attached, so you cannot see the design.",
        "Do what the request text describes, and say in your summary that a frame image (or the Figma MCP server) is needed to match it exactly.",
      );
    }
  }
  if (task.components?.length) {
    const total = task.componentsTotal ?? task.components.length;
    lines.push(
      "",
      `Build the design with this project's design system. Its shared components${total > task.components.length ? ` (${task.components.length} of ${total})` : ""}:`,
      ...task.components.map((c) => `- ${c.name} (${c.file}${c.line ? `:${c.line}` : ""})`),
      "Map each part of the design to one of these components and to the project's tokens (listed above). Only write new markup or raw",
      "colour, spacing or font values when nothing fits; Inspa's Design Check flags off-system values in the result.",
    );
  }
  return lines;
}

/**
 * #738: only Claude Code loads the project's MCP servers (`.mcp.json`), so other adapters
 * (OpenAI Codex, Cursor) drop the Figma MCP hint and work from the attached frame image.
 */
export function withoutFigmaMcp(task: EditTask): EditTask {
  if (!task.figma?.mcp) return task;
  const { mcp: _mcp, ...figma } = task.figma;
  return { ...task, figma };
}

/** How one run's prompt differs from the plain edit prompt (#1370, #1371). All optional. */
export interface EditPromptOptions {
  /** Scoped mode (#1370): the only files this run may read and edit. */
  scopedFiles?: readonly string[];
  /** Scoped mode (#1370): this open run follows a scoped run that could not finish. */
  retry?: WiderRetry;
  /**
   * Warm agent (#1371): the first message of a warm session. The prompt is the full one, plus
   * the project's shared components and a note that more requests follow in this conversation.
   */
  primer?: SessionPrimer;
  /**
   * Warm agent (#1371): a later message of a primed session. The standing instructions and the
   * design tokens are already in the conversation, so the prompt only adds the request and its
   * element. `tokensChanged`: the tokens differ from the primed ones, so they are listed again.
   */
  followUp?: { tokensChanged: boolean };
}

/** The standing instructions every edit starts with (and a warm session is primed with once). */
const INTRO = [
  "You are editing a React app on behalf of a designer using Inspa.",
  "Make the requested change in the real source code, using the project's existing components and design tokens.",
  "Do not invent new colours, spacing or font sizes when a token exists. Keep the change small and focused. Do not run commands.",
];

/** The shared components a warm session is primed with (#1371), unless the task lists them itself. */
function describePrimer(primer: SessionPrimer | undefined, task: EditTask): string[] {
  if (!primer) return [];
  const lines: string[] = [];
  if (primer.components?.length && !task.components?.length) {
    const total = primer.componentsTotal ?? primer.components.length;
    lines.push(
      "",
      `This project's shared components${total > primer.components.length ? ` (${primer.components.length} of ${total})` : ""}, for this and later requests:`,
      ...primer.components.map((c) => `- ${c.name} (${c.file}${c.line ? `:${c.line}` : ""})`),
    );
  }
  lines.push(
    "",
    "More requests from the designer follow in this conversation, each with its own element and source.",
    "The instructions above, the design tokens and the shared components stay valid for all of them; a later request lists the tokens again only when they changed.",
    "Files may change between requests (the designer can undo a step or edit by hand), so read a file again before you edit it.",
  );
  return lines;
}

/** The selected element's lines: its label, scope, source, tokens and the other selected elements. */
function describeElementBlock(context: EditContext): string[] {
  const [label, ...rest] = describeElementContext(context);
  // Scope goes right under the element, before the source and tokens (as before #188).
  const sourceAt = rest.findIndex((l) => l === "");
  const head = sourceAt < 0 ? rest : rest.slice(0, sourceAt);
  const tail = sourceAt < 0 ? [] : rest.slice(sourceAt);
  return [
    label!,
    ...head,
    ...describeScope(context.scope),
    ...describeScreen(context.screen, context.target.file, WIDER_MARKER),
    ...describeElementSource(context),
    ...tail,
    ...describeAlso(context.also),
  ];
}

/** An open run's context without an element (#1133): only the mentions and the tokens. */
function pickDefined(context: EditContext): Pick<EditContext, "mentions" | "tokens"> {
  return { ...(context.mentions ? { mentions: context.mentions } : {}), ...(context.tokens ? { tokens: context.tokens } : {}) };
}

/**
 * The edit prompt every adapter sends (Claude, OpenAI, Cursor): the designer's request plus
 * the element context, history, scope, other selected elements, direction, images, asset and
 * the project's house rules (`task.rules`, #1380).
 * `opts` adds the scoped-mode limits (#1370) or shapes the prompt for a warm session (#1371);
 * without it the prompt is the plain one.
 */
export function buildEditPrompt(task: EditTask, opts: EditPromptOptions = {}): string {
  // A follow-up in a primed session: the tokens are already in the conversation.
  const context = opts.followUp && !opts.followUp.tokensChanged ? withoutTokens(task.context) : task.context;
  const parts: string[] = [];
  if (opts.followUp) parts.push("Next request in this design session.", "");
  else parts.push(...INTRO, "");
  parts.push(`Designer's request: ${task.prompt}`, "");
  parts.push(...describePart(task.part));
  if (opts.scopedFiles?.length) parts.push(...scopedInstructions(opts.scopedFiles));
  if (opts.retry) parts.push(...widerInstructions(opts.retry));
  if (opts.followUp?.tokensChanged && context.tokens?.length) {
    parts.push("The design tokens changed since they were first listed in this conversation; the list below is the current one.", "");
  }
  parts.push(...describeHistory(task.history));
  parts.push(...describeAnswers(task.answers));
  if (task.openRun) {
    // Open run (#1133): nothing was selected, so there is no element: the screens, then the plan it stated.
    parts.push(...describeOpenRun(task.openRun));
    if (task.openRun.plan) parts.push("Your plan, which the designer sees: carry it out.", ...describeOpenPlan(task.openRun.plan).map((l) => `- ${l}`));
    // Its mentions and tokens only: the label line is dropped (the target is just the plan's first file).
    parts.push(...describeElementContext({ target: { file: context.target.file || "-", line: 1 }, ...pickDefined(context) }).slice(1));
  } else {
    parts.push(...describeElementBlock(context));
  }
  parts.push(...describeMarks(context.marks));
  parts.push(...describeApprovedPlan(task.plan));
  parts.push(...describeDirection(task));
  if (task.images?.length) {
    const n = task.images.length;
    parts.push(
      "",
      `The designer attached ${n === 1 ? "a reference image" : `${n} reference images`} (above) as visual context for this request,`,
      'e.g. "make this look like this". Match what they show using the project\'s components and tokens; do not save the images into the project.',
    );
  }
  parts.push(...describeDesignReference(task));
  parts.push(...describeContextFiles(task.contextFiles));
  // House rules (#1380): the Visual only rule (#239, unless the project turned it off), then the team's `.inspa/rules.md`.
  parts.push(...describeHouseRules(task.rules, task.visualOnly !== false));
  if (task.asset) {
    parts.push(
      "",
      `The designer dropped in a new asset and Inspa has already added it to the project at ${task.asset.path}.`,
      "Use that file on the selected element as the request says (e.g. as its icon or image). Do not move, rename, copy or recreate it.",
      task.asset.importHint,
    );
  }
  parts.push(...describePrimer(opts.primer, task));
  parts.push(
    "",
    "When done, reply in this shape:",
    'Headline: <one plain-language line for the designer, at most 90 characters, no file names, code or CSS, e.g. "Larger, bolder header with more spacing">',
    "<then one or two sentences summarising what you changed, technical details welcome>",
  );
  return parts.join("\n");
}
