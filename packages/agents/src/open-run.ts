/**
 * Open runs (#1133): a prompt sent with nothing selected. The agent is told the project's screens
 * (routes and their page files), which of them are on the canvas and which one is in focus, may
 * read the whole project, and first states a plan: which screens and files it will change, one
 * line each. That plan is streamed as the run's first step; the edit that follows may still touch any
 * file of the project (`scopedFiles` in mode.ts).
 *
 * An app with no router (a plain single-page app) has no screens: the caller passes the app's
 * entry and the files it imports (`entry`), and the plan picks among those.
 *
 * "Open" here names the target kind on the wire (`target: { kind: "open" }`). It is not the
 * agent's open mode (`AgentMode`): an open run edits in scoped mode once it has a plan.
 *
 * Provider-neutral: route discovery and the entry walk happen in core; this module only turns the
 * screen list into prompt lines and a plan into an edit scope.
 */
import type { EditTask } from "./adapter.js";
import { contextLines, ONE_OPTION } from "./prompt-parts.js";
import { describeSkill } from "./skills.js";

/** One screen of the project, as route discovery found it. */
export interface OpenScreen {
  /** The route, e.g. `/invoices`. */
  route: string;
  /** The screen's page file (root-relative), when known. */
  file?: string;
  /** The screen's name, e.g. `Invoices`. */
  name?: string;
  /**
   * Where `file` came from (#1387): `page`, the component route discovery resolved (SR-1); `guess`, a walked file whose
   * name matches the route (only when discovery has no page for it).
   */
  source?: "page" | "guess";
}

/** A shell file (a layout, or the file that renders the routes in the app's chrome) and the screens it is on. */
export interface OpenShellFile {
  /** Root-relative, forward slashes. */
  file: string;
  /** The routes of the screens it wraps. */
  screens: string[];
}

/** What an open run is told about the project, and, once it has one, its plan. */
export interface OpenRunContext {
  /** Every screen of the project (routes and their page files). Empty for an app with no router. */
  screens: OpenScreen[];
  /** Routes of the screens on the canvas. */
  visible?: string[];
  /** The route of the screen in focus, if one is. */
  focus?: string;
  /** Files every screen shares (the app shell, layouts), root-relative, outer first. */
  shell?: string[];
  /** Every shell file route discovery found, with the screens each is on (#1387); `shell` are those on every screen. */
  shells?: OpenShellFile[];
  /** An app with no router: its entry file and the project files it imports, root-relative, entry first. */
  entry?: string[];
  /** A new project with no pages yet: the file whose `<Routes>` is empty. */
  emptyRouter?: string;
  /** The designer's open comments, newest first, one line each: "do my comments" is planned from them. */
  comments?: string[];
  /** The plan the run stated before editing; its files are the edit scope. */
  plan?: OpenPlan;
}

/** One line of an open run's plan: a file it will change, and for which screen. */
export interface OpenPlanItem {
  /** Root-relative, forward slashes. */
  file: string;
  /** The screen's route, or `*` for every screen (a shared file). Absent when the app has no screens. */
  screen?: string;
  /** Why, in a few words. */
  why?: string;
}

/** An open run's plan: the files it will change, in order. */
export interface OpenPlan {
  items: OpenPlanItem[];
}

/** How each plan line starts, in the agent's answer. */
export const OPEN_PLAN_MARKER = "PLAN";
/** At most this many files in one plan. */
export const MAX_OPEN_PLAN_FILES = 12;
/** Screens listed in the prompt, at most. */
const MAX_LISTED_SCREENS = 40;

const norm = (f: string) => f.trim().replace(/\\/g, "/").replace(/^\.\//, "");
/** A root-relative path that stays in the project. */
const safePath = (f: string) => !!f && !/^([A-Za-z]:|\/)/.test(f) && !f.split("/").includes("..");

/** The prompt lines that describe the project's screens to an open run (after the request). */
export function describeOpenRun(ctx: OpenRunContext): string[] {
  const lines: string[] = ["Nothing is selected: find what to change yourself. You may read the whole project."];
  if (ctx.screens.length) {
    lines.push("The app's screens (route: page file):");
    for (const s of ctx.screens.slice(0, MAX_LISTED_SCREENS)) {
      const tags = [ctx.focus === s.route ? "in focus" : "", ctx.visible?.includes(s.route) ? "on the canvas" : ""].filter(Boolean);
      const file = s.file ? `${s.file}${s.source === "guess" ? " (guessed from its name: check it draws this screen)" : ""}` : "page file unknown";
      lines.push(`- ${s.route}${s.name ? ` (${s.name})` : ""}: ${file}${tags.length ? ` [${tags.join(", ")}]` : ""}`);
    }
    if (ctx.screens.length > MAX_LISTED_SCREENS) lines.push(`- and ${ctx.screens.length - MAX_LISTED_SCREENS} more`);
  } else if (ctx.emptyRouter) {
    lines.push(
      `This project is new and has no pages yet: <Routes> in ${ctx.emptyRouter} is empty, and the designer sees an empty canvas.`,
      `Make its first page: a component file in src/pages, with its <Route path="/"> in ${ctx.emptyRouter}. It goes at / whatever the page is, because that is what the app opens on. Make further pages only when the request asks for them. Write the page's file before you import it in ${ctx.emptyRouter}: the app is running, and an import of a file that isn't there yet breaks it.`,
      "Build it from the components and styles the project already has, with believable content.",
    );
  } else if (ctx.entry?.length) {
    lines.push(`This app has no routes yet: its entry is ${ctx.entry[0]}${ctx.entry.length > 1 ? `, which imports ${ctx.entry.slice(1).join(", ")}` : ""}.`);
  }
  if (ctx.shell?.length) lines.push(`Shared by every screen (the app shell): ${ctx.shell.join(", ")}.`);
  const partial = (ctx.shells ?? []).filter((s) => !ctx.shell?.includes(s.file));
  for (const s of partial) lines.push(`Shared by ${s.screens.length} screens (${s.screens.join(", ")}): ${s.file}.`);
  if (ctx.shell?.length || partial.length)
    lines.push("A change those screens share (a footer, the navigation) goes in their shared file once, not in each page file.");
  lines.push(
    "The designer sees each screen at its own address, so a new screen gets its own route" +
      (ctx.screens.length || ctx.emptyRouter
        ? "."
        : ": when the app can't show different screens at different addresses yet, add that too, with `/` still working."),
  );
  if (ctx.focus) lines.push(`The designer is looking at ${ctx.focus}: prefer it when the request could mean several screens.`);
  if (ctx.comments?.length) {
    lines.push("Comments left on the app in Inspa. Act on one only when the request is about the comments:");
    lines.push(...ctx.comments.map((c) => `- ${c}`));
  }
  lines.push("");
  return lines;
}

/** The prompt lines that ask an open run for its plan before it edits anything. */
export function openPlanInstructions(ctx: OpenRunContext): string[] {
  return [
    ...describeOpenRun(ctx),
    "Before you edit anything, state your plan: the files you will change, one line each, exactly like this:",
    ctx.screens.length || ctx.emptyRouter
      ? `${OPEN_PLAN_MARKER}: <file> | <screen route, or * for every screen> | <why, a few words>`
      : `${OPEN_PLAN_MARKER}: <file> | | <why, a few words>`,
    "New files count too. For a new screen, name its route.",
    `Name at most ${MAX_OPEN_PLAN_FILES} files, the main ones. Change a file every screen shares only when the request is about every screen.`,
    "Reply with the plan lines only; change no file yet.",
    "",
  ];
}

/**
 * The route in a plan line's screen. The prompt lists screens as `/ (Home)`, and an agent may copy that whole label;
 * taken as an address it puts a blank `/%20(Home)` screen on the canvas.
 */
function planRoute(screen: string): string {
  const first = /^(?:\/\S*|\*)/.exec(screen)?.[0] ?? /\((\/[^\s)]*)\)/.exec(screen)?.[1];
  return first ? first.replace(/(?<=.)[,;]$/, "") : screen;
}

/**
 * The plan in an open run's answer: its `PLAN: file | screen | why` lines, in order, each file once.
 * Paths that are absolute or climb out of the project are dropped. Undefined when there is no line.
 */
export function parseOpenPlan(reply: string): OpenPlan | undefined {
  const items: OpenPlanItem[] = [];
  const re = new RegExp(`^\\s*[-*]?\\s*${OPEN_PLAN_MARKER}\\s*:\\s*(.+)$`, "i");
  for (const raw of reply.split(/\r?\n/)) {
    const m = re.exec(raw);
    if (!m) continue;
    const [fileRaw = "", screenRaw = "", ...whyRaw] = m[1]!.split("|");
    const file = norm(fileRaw.replace(/`/g, ""));
    if (!safePath(file) || items.some((i) => i.file === file)) continue;
    const screen = planRoute(screenRaw.trim().replace(/`/g, ""));
    const why = whyRaw.join("|").trim();
    items.push({ file, ...(screen ? { screen } : {}), ...(why ? { why } : {}) });
    if (items.length >= MAX_OPEN_PLAN_FILES) break;
  }
  return items.length ? { items } : undefined;
}

/** The plan as the agent writes it (the inverse of `parseOpenPlan`). */
export function formatOpenPlan(plan: OpenPlan): string {
  return plan.items.map((i) => `${OPEN_PLAN_MARKER}: ${i.file} | ${i.screen ?? ""} | ${i.why ?? ""}`.trimEnd()).join("\n");
}

/** The screens a plan changes: their routes, `*` (every screen) first. */
export function planScreens(plan: OpenPlan): string[] {
  const screens = [...new Set(plan.items.map((i) => i.screen).filter((s): s is string => !!s))];
  return screens.sort((a, b) => (a === "*" ? -1 : b === "*" ? 1 : 0));
}

/** An open run's context once its first pages are written: the plan's screens, and no longer "no pages yet". */
export function withFirstPages(ctx: OpenRunContext): OpenRunContext {
  const { emptyRouter: _was, ...rest } = ctx;
  const screens: OpenScreen[] = [];
  for (const { screen, file } of ctx.plan?.items ?? []) {
    if (screen?.startsWith("/") && !screens.some((s) => s.route === screen)) screens.push({ route: screen, file });
  }
  return { ...rest, screens: screens.length ? screens : ctx.screens };
}

/** One line per plan item, for the run's first step: `src/billing/InvoicesPage.tsx (/invoices): bold header`. */
export function describeOpenPlan(plan: OpenPlan): string[] {
  return plan.items.map((i) => `${i.file}${i.screen ? ` (${i.screen === "*" ? "every screen" : i.screen})` : ""}${i.why ? `: ${i.why}` : ""}`);
}

/** An open run's agent answered with no plan line (#1133): nothing was changed. */
export class OpenPlanMissing extends Error {
  override readonly name = "OpenPlanMissing";
  constructor(readonly reply: string) {
    super("The agent did not say which files it would change, so nothing was changed. Try naming the screen or the part of the app.");
  }
}

/**
 * Why a guest's prompt with nothing selected is refused (OP-5, #1448): the plan step reads the whole project, and it
 * does not run in a guest's sandbox yet. An adapter's `planOpen` throws it as `SandboxUnavailable`'s reason.
 */
export const OPEN_PLAN_GUEST_UNAVAILABLE = "finding what to change reads the whole project, which a guest's sandbox doesn't allow yet";

/** What a guest sees when their prompt has nothing selected (OP-5): core refuses it before any agent starts. */
export const OPEN_RUN_GUEST_REFUSAL =
  "A guest's prompt needs something selected: finding what to change on its own doesn't run in a guest's sandbox yet. Select what to change first.";

/**
 * What the designer sees when the picked agent has no `planOpen` (OP-5, #1448), in one plain sentence: every agent
 * inspa ships (Claude Code, Codex, Cursor, the fake agent) plans, so this is for an adapter that truly can't.
 */
export function openRunUnsupported(agent: string): string {
  return `The ${agent} agent can't find what to change on its own, so it needs something selected. Select what to change first.`;
}

/** How far the plan step may read, in turns, when there is saved context to look at besides the code. */
export const planTurns = (task: Pick<EditTask, "contextFiles">): { turns?: number } => (task.contextFiles?.length ? { turns: 20 } : {});

/** The prompt that asks an open run's agent for its plan (no file is changed by it). */
export function buildOpenPlanPrompt(task: Pick<EditTask, "prompt" | "openRun" | "variant" | "variantCount" | "skill" | "contextFiles">): string {
  return [
    "You are planning a change to an app on behalf of a designer using Inspa.",
    "",
    `Designer's request: ${task.prompt}`,
    "",
    ...(task.variant === undefined ? [] : [`This is option ${task.variant + 1} of ${task.variantCount ?? task.variant + 1}. ${ONE_OPTION}`, ""]),
    ...(task.skill ? [...describeSkill(task.skill).slice(1), ""] : []),
    ...(task.contextFiles?.length
      ? [
          "The designer saved context for this project. Read here only what you need to name the files; you can read it all when you edit:",
          ...contextLines(task.contextFiles),
          "",
        ]
      : []),
    ...openPlanInstructions(task.openRun ?? { screens: [] }),
  ].join("\n");
}

/**
 * Plan an open run (#1133): ask the agent (`ask`, one read-only turn) for its plan, hand the plan to
 * `onPlan` (the run's first step), and give back the task to edit with: `openRun.plan` set, so it runs
 * scoped to the plan's files, and its target the plan's first file. A task that already has a plan is
 * given back as it is (and still handed to `onPlan`). An answer with no plan line (a question about the app, say) is
 * no reason to stop: the run goes on without a plan.
 */
export async function planOpenRun(task: EditTask, ask: (prompt: string) => Promise<string>, onPlan?: (plan: OpenPlan) => void): Promise<EditTask> {
  if (!task.openRun) return task;
  let plan = task.openRun.plan;
  if (!plan) {
    const reply = await ask(buildOpenPlanPrompt(task));
    plan = parseOpenPlan(reply);
    if (!plan) return task;
  }
  onPlan?.(plan);
  return { ...task, openRun: { ...task.openRun, plan }, context: { ...task.context, target: { file: plan.items[0]!.file, line: 1 } } };
}
