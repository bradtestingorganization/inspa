/**
 * Session handoff (#206): one branch and one draft PR for a whole design session.
 *
 *   const res = await handoffSession(session, { baseRef: "main", notes, exclude: [2] });
 *
 * The branch `inspa/<session-slug>` gets one commit with what the session changed, on top of the newest
 * commit of the session's base that the remote has (or, with `commitPerStep`, one commit per step). The user's
 * own work is not in it: neither what was unsaved when the session started, nor commits they have not pushed. It is built with `git commit-tree` and
 * `git update-ref` only, so HEAD, the index and the working tree are never touched,
 * and neither is the session: unticked steps (`exclude`) are left out of a detached
 * copy ({@link withoutSteps}), never of the live session.
 *
 * Screenshots, the design-system check, the all-or-nothing push and the draft PR are
 * the same as a single-prompt handoff ({@link deliver}). The PR body lists the steps
 * (prompt, element, files), the designer's notes, before (base) / after (final)
 * screenshots per page and element touched, and the design check of the whole diff.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  behaviourChangeText,
  checkBranch,
  defaultRunner,
  deliver,
  designCheckSection,
  gitFailed,
  handoffSlug,
  HandoffError,
  notUploadedNote,
  playwrightScreenshotter,
  MAX_NOTES_CHARS,
  PR_FOOTER,
  prTitle,
  skippedScreenshotsNote,
  type CommandRunner,
  type DeliveryProgress,
  type DesignCheck,
  type ExistingPr,
  type HandoffResult,
  type PrBodyParts,
  type Screenshotter,
  type ScreenshotRequest,
} from "../handoff.js";
import type { TokenInput } from "../guardrails/offSystem.js";
import { capPrBody, clipText, pretendSection, safeText, type PrBodyPart } from "../pr-body.js";
import { ScreenshotsUnavailableError } from "../screenshot-browser.js";
import { DRAFT_FIRST_TAKE, DRAFT_INTENT_FILE, DRAFTS_PATH, isDraftName, screenDraftFile } from "../design-workspace.js";
import {
  handoffIntentSection,
  PROTO_ROUTE,
  promotePrototypesInTree,
  PrototypePromotionError,
  recordDraftsHandedOff,
  type PromotedPrototype,
  type PrototypePromotion,
} from "../prototypes.js";
import { appTree, designContents } from "./contents.js";
import { designerNotesSection, type DesignerNote } from "./notes.js";
import type { DesignerScope } from "../context.js";
import { designerScope, designerScopeSection } from "../designer-scope.js";
import {
  changedFiles,
  checkpointTree,
  liveSteps,
  stepAuthor,
  withoutSteps,
  type Checkpoint,
  type CheckpointInput,
  type CheckpointKind,
  type Session,
} from "./session.js";
import { MODEL_SERVICE_NAMES, type Decision, type OnSystemScore } from "@inspa/protocol";
import { threeWay } from "../agent/scheduler.js";
import { repoPaths } from "../edit/git.js";
import { routePath } from "./status.js";
import { sumOnSystem } from "../edit/check-pass.js";
import { listDecisions } from "../decisions.js";
import { decisionsSection, handoffDecisions } from "./handoff-decisions.js";
import { pickSummaryForHandoff, type PickHandoffSummary } from "../explore-drafts.js";

/** One before/after screenshot pair in the PR. */
export interface SessionShot {
  /** Row heading, e.g. `Page` or `InvoiceTable · src/InvoiceTable.tsx:42:5`. */
  label: string;
  /**
   * Preview of the base (before the session). Absent for a prototype screen (#915): it is new
   * in the session, so the base has nothing to show at its route.
   */
  beforeUrl?: string;
  /** Preview of the session's final state. */
  afterUrl: string;
  /** Element to close up on; without it the pair is a whole-page shot. */
  selector?: string;
}

export interface SessionHandoffOptions {
  /** Branch the PR targets, e.g. `main` (an `origin/` prefix is stripped). */
  baseRef: string;
  /** Handoff branch. Default the design's own branch, else `inspa/<session name slug>`. */
  branch?: string;
  /** PR title. Default: the session name. */
  title?: string;
  /** The designer's notes for the reviewing engineer. */
  notes?: string;
  /** Notes pinned to elements (#290), already filtered to the ones the designer ticked. */
  pinnedNotes?: DesignerNote[];
  /** Flow reports (#1379) of the flows the session touched, as the canvas read them; added to the PR body. */
  flowReports?: FlowReportInput[];
  /** Steps (1..current checkpoint) the designer unticked; they are left out of the branch. */
  exclude?: number[];
  /**
   * Prototype screens (#437) to promote to real pages in the branch. Every draft file
   * (`inspa/drafts/**`, #28) is left out of the branch; these screens are written at `file`.
   */
  prototypes?: PrototypePromotion[];
  /** Keep one commit per step instead of one squashed commit. Default false. */
  commitPerStep?: boolean;
  /**
   * Preview of the base; with `afterUrl`, adds a pair per page and per element the steps touched. A function is asked
   * once the changes are checked: starting the base's app takes a while.
   */
  beforeUrl?: string | (() => Promise<string | undefined>);
  /** Preview of the session's final state. */
  afterUrl?: string;
  /** Explicit screenshot pairs; replaces the ones derived from `beforeUrl` / `afterUrl`. */
  shots?: SessionShot[];
  /** `false` takes no screenshots; the PR body says so. */
  pictures?: boolean;
  /** Open the PR as a draft. Default true. */
  draft?: boolean;
  onProgress?: (p: HandoffProgress) => void;
  /** `false` never uses `gh`; `true` / undefined uses it when it's on PATH. */
  gh?: boolean;
  /** Git remote to push to. Default `origin`. */
  remote?: string;
  /** Add to this pull request's branch instead of opening a new PR (#1668, a session opened from a PR). */
  existingPr?: ExistingPr;
  /**
   * Push only (#1067): push the branch and open no PR; the result says `pushed: true` and carries the host's
   * "new pull request" page. A PR already open on the branch picks the changes up.
   */
  push?: boolean;
  run?: CommandRunner;
  screenshot?: Screenshotter;
  tokens?: TokenInput;
  /**
   * The picks for the Decisions section (#686). Default: read from decision memory (`listDecisions`), the picks of
   * this design on the ticked steps and of the drafts promoted here ({@link handoffDecisions}).
   */
  decisions?: Decision[];
}

/** What a hand-off is doing: checking the changes (then how many lines they are), or a {@link DeliveryProgress}. */
export type HandoffProgress = { step: "check"; lines?: number } | DeliveryProgress;

/** A step as listed in the PR body. */
export interface SessionStep {
  /** The step's number in the live session (unticked steps leave gaps). */
  n: number;
  kind: CheckpointKind;
  /** Prompt, summary or kind, on one line. */
  text: string;
  /** `Component · path:line`, when the step targeted an element. */
  element?: string;
  /** Root-relative files the step changed. */
  files: string[];
  /** Forced request states (#307): the state the page was forced into when the step was made, e.g. `loading`. */
  forced?: "loading" | "request error";
  /** Credit (#141): who asked and which agent made it (no `agent`: a direct write). */
  author?: CheckpointInput["author"];
  /** What the step's agent run(s) cost in dollars, when the provider reported it. */
  costUsd?: number;
  /** Inspa wrote the change itself, with no agent (#1373). */
  direct?: true;
  /** The vote behind a picked option, when one was attached. */
  vote?: CheckpointInput["vote"];
  /** Visual only (#239): the step changed logic; the PR body says "**Behaviour change**" under it. */
  behaviourChange?: CheckpointInput["behaviourChange"];
  /** What a prototype it added to the app only looks as if it does. */
  pretend?: CheckpointInput["pretend"];
  /** The check pass (#444, RN-11/RN-12): the step's on-system score and whether it landed marked (needs a look). */
  check?: { score: OnSystemScore; marked: boolean };
}

/** The "Behaviour change" line under a flagged step (#239), or undefined for a visual step. */
export function behaviourChangeLine(step: Pick<SessionStep, "behaviourChange">): string | undefined {
  return step.behaviourChange ? behaviourChangeText(step.behaviourChange) : undefined;
}

/** How the hand-off PR names an adapter (#141). Another agent (an outside MCP client) keeps its own name. */
const AGENT_LABELS: Record<string, string> = {
  claude: "Claude Code",
  openai: "Codex",
  codex: "Codex",
  cursor: "Cursor",
  fake: "Fake agent",
  ...MODEL_SERVICE_NAMES,
};

/** `$0.04`, or `<$0.01` for a run that cost less than a cent. */
function usd(n: number): string {
  return n > 0 && n < 0.01 ? "<$0.01" : `$${n.toFixed(2)}`;
}

/**
 * The credit line of a step in the hand-off PR (#141): `Bea · Claude Code · sonnet · $0.04`, or
 * `Bea · Direct write` when Inspa made the change itself. A step without an agent names only who made it. Undefined
 * when the step names nobody (steps saved before #141 that recorded no model either).
 */
export function stepCreditLine(step: Pick<SessionStep, "author" | "costUsd" | "direct">): string | undefined {
  const a = step.author ?? {};
  const name = (t: string) => safeText(clipText(oneLine(t), 100));
  const parts: string[] = [];
  if (a.person) parts.push(name(a.person));
  if (a.agent) parts.push(AGENT_LABELS[a.agent] ?? name(a.agent));
  else if (step.direct) parts.push("Direct write");
  if (a.model) parts.push(a.model === "default" ? "default model" : name(a.model));
  if (!parts.length) return undefined;
  if (step.costUsd !== undefined && Number.isFinite(step.costUsd)) parts.push(usd(step.costUsd));
  return parts.join(" · ");
}

export interface SessionHandoffResult extends HandoffResult {
  /** The steps on the branch, in order. */
  steps: SessionStep[];
  /** Step numbers left out (sorted). */
  excluded: number[];
  /** Commit(s) the branch was built from, oldest first; the last one is the branch tip. */
  commits: string[];
  /** Prototype screens promoted to real pages (#437). */
  promoted: PromotedPrototype[];
  /** The picks the hand-off contains, as its Decisions section lists them (#686). */
  decisions: Decision[];
}

/** `InvoiceTable · src/InvoiceTable.tsx:42` (or just the location / component). */
export function stepElement(cp: Pick<Checkpoint, "component" | "src">): string | undefined {
  if (cp.component && cp.src) return `${cp.component} · ${cp.src}`;
  return cp.src ?? cp.component ?? undefined;
}

/** An element's place without the mark Inspa finds it by (`…:15:5#80ecc`). */
const place = (element: string) => element.replace(/#\w+$/, "");

/** The steps as a commit message lists them. */
function stepList(steps: readonly SessionStep[]): string {
  return steps.map((s, i) => `${i + 1}. ${s.text}${s.element ? ` (${place(s.element)})` : ""}`).join("\n");
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Forced request states (#307): the overlay keeps `?__inspa_requests=loading|error|network|not-found|no-access`
 * on the app's URL while a request state is forced, so a step's route says which one it was.
 */
export function forcedRequestState(route: string | undefined): SessionStep["forced"] | undefined {
  if (!route) return undefined;
  let v: string | null;
  try {
    v = new URL(route, "http://x").searchParams.get("__inspa_requests");
  } catch {
    return undefined;
  }
  return v === "loading" ? "loading" : v && ["error", "network", "not-found", "no-access"].includes(v) ? "request error" : undefined;
}

function stepText(cp: Checkpoint): string {
  // A design edit the agent made: its prompt is the whole instruction Inspa wrote, so its own first line stands for it.
  const at = cp.prompt?.search(/(^|\n\n)Apply these visual changes/) ?? -1;
  if (at >= 0) return oneLine(cp.prompt!.slice(0, at) || cp.summary || "") || "Style change";
  return oneLine(cp.prompt ?? cp.summary ?? "") || `${cp.kind} edit`;
}

/** CSS selector for elements the Vite plugin stamped with `src` (`file:line` or `file:line:col`). */
export function srcSelector(src: string): string {
  const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return /:\d+:\d+$/.test(src) ? `[data-inspa-src="${esc(src)}"]` : `[data-inspa-src^="${esc(src)}:"]`;
}

/** Is `src` (a file, or `file:line[:col]`) inside the drafts folder `inspa/drafts/`? */
const inDrafts = (src: string) => src.startsWith(`${DRAFTS_PATH}/`);

/** The prototype slug of a `src` in a screen draft, `inspa/drafts/<slug>/A.tsx` (#28), else `undefined`. */
function prototypeSlug(src: string): string | undefined {
  if (!inDrafts(src)) return undefined;
  const [slug, file, ...rest] = src.slice(DRAFTS_PATH.length + 1).split("/");
  return rest.length === 0 && isDraftName(slug) && file?.replace(/(?::\d+){1,2}$/, "") === DRAFT_FIRST_TAKE ? slug : undefined;
}

/**
 * A pair per page the steps were made on (the app's address when none names one), plus one per distinct element
 * they touched, on its page. An element of a
 * prototype screen (`inspa/drafts/<slug>/A.tsx`, #437, #28) is shot at its prototype route
 * `/__inspa/proto/<slug>` on the after preview only (#915): it isn't on the app's page at
 * `afterUrl`, and the base has no such screen. Each touched prototype also gets a page shot.
 */
export function sessionShots(steps: Pick<Checkpoint, "component" | "src" | "route">[], beforeUrl: string, afterUrl: string): SessionShot[] {
  const at = (route: string | undefined) => {
    const page = routePath(route) ?? "/";
    return { beforeUrl: new URL(page, beforeUrl).href, afterUrl: new URL(page, afterUrl).href };
  };
  const pages = new Set(steps.flatMap((s) => (s.src && inDrafts(s.src) ? [] : (routePath(s.route) ?? []))));
  const shots: SessionShot[] = pages.size ? [...pages].map((p) => ({ label: `Page \`${p}\``, ...at(p) })) : [{ label: "Page", ...at(undefined) }];
  const seen = new Set<string>();
  const protos = new Set<string>();
  for (const s of steps) {
    if (!s.src || seen.has(s.src)) continue;
    seen.add(s.src);
    const slug = prototypeSlug(s.src);
    // Any other draft (a component proposal's element) is not on any page of the branch.
    if (slug === undefined && inDrafts(s.src)) continue;
    if (slug === undefined) {
      shots.push({ label: stepElement(s)!, ...at(s.route), selector: srcSelector(s.src) });
      continue;
    }
    const protoUrl = new URL(`${PROTO_ROUTE}/${encodeURIComponent(slug)}`, afterUrl).href;
    if (!protos.has(slug)) {
      protos.add(slug);
      shots.push({ label: `Prototype screen \`${slug}\``, afterUrl: protoUrl });
    }
    shots.push({ label: stepElement(s)!, afterUrl: protoUrl, selector: srcSelector(s.src) });
  }
  return shots;
}

/** One state cell of a flow report, as the canvas words it. */
export const FLOW_REPORT_CELLS = ["shown", "missing", "n/a", "not checked"] as const;
export type FlowReportCellText = (typeof FLOW_REPORT_CELLS)[number];
/** Most flow reports in a PR body, and most steps listed per report. */
export const MAX_FLOW_REPORTS = 5;
export const MAX_FLOW_REPORT_ROWS = 30;

/**
 * A flow's report (#1379) as the canvas home read it from the running app: one row per step
 * with its states, its off-system count and whether the session changed it. The UI sends the
 * facts; the PR body's table is written here, so designer text is made safe in one place.
 */
export interface FlowReportInput {
  name: string;
  summary: { steps: number; branches: number; deadEnds: number };
  rows: Array<{
    step: string;
    live: FlowReportCellText;
    loading: FlowReportCellText;
    empty: FlowReportCellText;
    error: FlowReportCellText;
    /** Off-system values on the step's screen; null = not checked. */
    offSystem: number | null;
    /** "in this session", "since the handoff" or "—". */
    changed: string;
    deadEnd?: boolean;
  }>;
}

const cellText = (s: string) => safeText(oneLine(s)).replace(/\|/g, "\\|");

/** The "## Flow report" section of a session PR body (#1379); empty without reports. */
export function flowReportSection(reports: readonly FlowReportInput[] | undefined): string[] {
  if (!reports?.length) return [];
  const lines = [
    "## Flow report",
    "",
    "Read from the running app on the canvas. **missing** = the state renders the same as Live, so it has no design of its own.",
    "",
  ];
  for (const r of reports.slice(0, MAX_FLOW_REPORTS)) {
    const s = r.summary;
    lines.push(
      `**${cellText(clipText(r.name, 200))}** · ${plural(s.steps, "step")} · ${s.branches} ${s.branches === 1 ? "branch" : "branches"} · ${plural(s.deadEnds, "dead end")}`,
      "",
    );
    lines.push("| Step | Live | Loading | Empty | Error | Off-system | Changed |", "| --- | --- | --- | --- | --- | --- | --- |");
    r.rows.slice(0, MAX_FLOW_REPORT_ROWS).forEach((row, i) => {
      lines.push(
        `| ${i + 1}. ${cellText(clipText(row.step, 200))}${row.deadEnd ? " (dead end)" : ""} | ${row.live} | ${row.loading} | ${row.empty} | ${row.error} | ${row.offSystem === null ? "not checked" : row.offSystem} | ${cellText(clipText(row.changed, 40))} |`,
      );
    });
    if (r.rows.length > MAX_FLOW_REPORT_ROWS) lines.push("", `_…and ${plural(r.rows.length - MAX_FLOW_REPORT_ROWS, "more step")}_`);
    lines.push("");
  }
  return lines;
}

export interface SessionPrBodyInput extends PrBodyParts {
  name: string;
  steps: SessionStep[];
  excluded: number[];
  notes?: string;
  /** Flow reports (#1379) of the flows the session touched. */
  flowReports?: FlowReportInput[];
  pinnedNotes?: Pick<DesignerNote, "n" | "src" | "component" | "route" | "text" | "detached">[];
  shots: SessionShot[];
  branch: string;
  /** Prototype screens promoted to real pages (#437). */
  promoted?: Pick<PromotedPrototype, "slug" | "from" | "file" | "route" | "unresolvedLinks">[];
  /** Designer scope (#737) from inspa.config.json: adds a section listing it and checking `steps`' files against it. */
  designerScope?: DesignerScope;
  /** The picks the hand-off contains (#686, PN-10): adds a "## Decisions" section. */
  decisions?: Decision[];
  /**
   * The promoted drafts' intent records (#564, from `handoffIntentSection`): markdown lines, already made safe,
   * put right after "## New pages". Each draft's block is cut from the end when the body is too long.
   */
  intentSection?: string[];
  /** The explore picks the hand-off makes real (DX-15, from `pickSummaryForHandoff`): the "## Explored" section's lines. */
  explored?: string[];
}

const percent = (share: number) => `${Math.round(share * 100)}%`;

/** A step's check in the PR body: "on-system 100%", "needs a look · on-system 50%". */
export function stepCheckLine(step: Pick<SessionStep, "check">): string | undefined {
  if (!step.check) return undefined;
  const { score, marked } = step.check;
  const parts = [...(marked ? ["needs a look"] : []), ...(score.share !== undefined ? [`on-system ${percent(score.share)}`] : [])];
  return parts.length ? parts.join(" · ") : "checked";
}

/**
 * RN-12, summed per hand-off: the steps' on-system counts added up (never their shares averaged), as one line under the
 * header, with how many checked steps landed marked. Nothing when no step was checked.
 */
export function onSystemLines(steps: readonly Pick<SessionStep, "check">[]): string[] {
  const checked = steps.filter((s) => s.check);
  if (!checked.length) return [];
  const sum = sumOnSystem(checked.map((s) => s.check!.score));
  const on = sum.tokens + sum.components;
  const marked = checked.filter((s) => s.check!.marked).length;
  const score =
    sum.share === undefined
      ? "no changed values to score"
      : `${percent(sum.share)} (${on} of ${plural(on + sum.raw, "changed value")} use the design system's tokens or components)`;
  const look = marked ? ` · ${plural(marked, "step")} landed marked: needs a look` : "";
  return [`**On-system:** ${score} · ${plural(checked.length, "checked step")}${look}`, ""];
}

/** File-name stem of screenshot pair `i` (0-based): `shot-1-before`, `shot-1-before-element`, … */
const shotName = (i: number, side: "before" | "after", element: boolean) => `shot-${i + 1}-${side}${element ? "-element" : ""}`;

/** Longest step prompt or pinned note listed in a session PR body (#1294). */
export const MAX_STEP_TEXT_CHARS = 1_000;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Markdown PR body of a session handoff. Capped at {@link MAX_PR_BODY} (#1294): a long
 * session's step list and pinned notes are cut from the end ("…and N more steps"), the
 * header, summary, design check and screenshots are always kept. Designer text is
 * {@link safeText} so it can't break the body's markdown or ping anyone.
 */
export function sessionPrBody(input: SessionPrBodyInput): string {
  const parts: PrBodyPart[] = [];
  const n = input.steps.length;
  const left = input.excluded.length;
  const flagged = input.steps.filter((s) => s.behaviourChange).length;
  parts.push([
    "## Design handoff from Inspa",
    "",
    `**Session:** ${safeText(clipText(oneLine(input.name), 200))} · ${plural(n, "step")}` + (left ? ` (${plural(left, "step")} left out by the designer)` : ""),
    "",
    // Visual only (#239): said first, so the reviewer reads those steps as code.
    ...(flagged
      ? [
          `**Behaviour change** in ${flagged} of ${plural(n, "step")}: ${flagged === 1 ? "it changes" : "they change"} logic, not only how things look. Each is marked below; review it as code.`,
          "",
        ]
      : []),
    ...onSystemLines(input.steps),
    "## Steps",
    "",
  ]);
  parts.push({
    items: input.steps.map((s, i) => {
      const lines = [`${i + 1}. ${safeText(clipText(s.text, MAX_STEP_TEXT_CHARS))}`];
      const behaviour = behaviourChangeLine(s);
      if (behaviour) lines.push(`   - ${behaviour}`);
      if (s.kind === "tokens") lines.push("   - **Design-system change:** edits the shared tokens, so it affects every screen that uses them.");
      if (s.element) lines.push(`   - Element: \`${place(s.element)}\``);
      const check = stepCheckLine(s);
      if (check) lines.push(`   - Check: ${check}`);
      const credit = stepCreditLine(s);
      if (credit) lines.push(`   - By: ${credit}`);
      if (s.vote) lines.push(`   - Vote: picked with ${s.vote.votes} of ${plural(s.vote.of, "vote")}`);
      if (s.forced)
        lines.push(`   - Designed the ${s.forced} state (the page's requests were ${s.forced === "loading" ? "held" : "answered with an error"} by Inspa).`);
      lines.push(`   - Files: ${s.files.length ? s.files.map((f) => `\`${f}\``).join(", ") : "_none_"}`);
      return lines;
    }),
    more: (k) => ["", `_…and ${plural(k, "more step")} (see History in Inspa)_`],
  });
  const lines: string[] = ["", ...pretendSection(input.steps)];
  if (input.promoted?.length) {
    lines.push("## New pages", "");
    lines.push("Prototype screens made in Inspa, promoted to real page files. Wire each route into the app's router if it isn't picked up automatically.", "");
    for (const p of input.promoted) {
      lines.push(`- \`${p.file}\` → route \`${p.route}\` (from prototype \`${p.slug}\`)`);
      if (p.unresolvedLinks.length)
        lines.push(`  - Links to prototypes that weren't handed off: ${p.unresolvedLinks.map((x) => `\`/__inspa/proto/${x}\``).join(", ")}`);
    }
    lines.push("");
  }
  if (input.intentSection?.length) {
    // A header, then one "### `name`" block per draft: the blocks are a cut list, so a long hand-off keeps its header.
    const first = input.intentSection.findIndex((l) => l.startsWith("### "));
    const head = first < 0 ? input.intentSection : input.intentSection.slice(0, first);
    const blocks: string[][] = [];
    for (const l of first < 0 ? [] : input.intentSection.slice(first)) {
      if (l.startsWith("### ")) blocks.push([]);
      blocks[blocks.length - 1]!.push(l);
    }
    parts.push(lines.concat(head));
    parts.push({
      items: blocks,
      more: (k) => [`_…and the records of ${plural(k, "more draft")} (see \`${DRAFTS_PATH}/<name>/${DRAFT_INTENT_FILE}\` in the project)_`, ""],
    });
    lines.length = 0;
  }
  if (input.designerScope)
    lines.push(
      ...designerScopeSection(
        input.designerScope,
        input.steps.flatMap((s) => s.files),
      ),
      "",
    );
  const pinned = designerNotesSection(
    (input.pinnedNotes ?? []).map((note) => ({ ...note, text: safeText(clipText(oneLine(note.text), MAX_STEP_TEXT_CHARS)) })),
  );
  if (pinned.length) {
    // ["## Designer notes", "", header, rule, ...rows, ""]
    parts.push(lines.concat(pinned.slice(0, 4)));
    parts.push({ items: pinned.slice(4, -1).map((row) => [row]), more: (k) => [`| | | | _…and ${plural(k, "more note")} (see Notes in Inspa)_ |`] });
    lines.length = 0;
    lines.push("");
  }
  lines.push("**Designer's notes**", "", input.notes?.trim() ? safeText(clipText(input.notes.trim(), MAX_NOTES_CHARS)) : "_None._", "");
  lines.push(...decisionsSection(input.decisions));
  if (input.explored?.length) lines.push(...input.explored);
  lines.push(...designCheckSection(input.designCheck), "");
  lines.push(...flowReportSection(input.flowReports));
  lines.push("## Before / after", "");
  parts.push(lines);
  if (input.screenshotsSkipped !== undefined) {
    lines.push(`_${skippedScreenshotsNote(input.screenshotsSkipped)}_`, "", PR_FOOTER);
    return capPrBody(parts);
  }
  if (input.screenshotsNotUploaded !== undefined) {
    lines.push(`_${notUploadedNote(input.screenshotsNotUploaded)}_`, "", PR_FOOTER);
    return capPrBody(parts);
  }
  const byName = new Map(input.screenshots.map((p) => [path.posix.basename(p, ".png"), p]));
  const link = (p: string, alt: string) =>
    input.repoUrl ? `![${alt}](${input.repoUrl}/blob/${encodeURI(input.rev ?? input.branch)}/${encodeURI(p)}?raw=true)` : `\`${p}\``;
  // The element close-ups first, then the screens (#1369); the file names keep each shot's own number.
  const ordered = input.shots.map((shot, i) => ({ shot, i })).sort((x, y) => Number(!!y.shot.selector) - Number(!!x.shot.selector));
  ordered.forEach(({ shot, i }) => {
    const el = !!shot.selector;
    const b = byName.get(shotName(i, "before", el));
    const a = byName.get(shotName(i, "after", el));
    if (!b && !a) return;
    lines.push(`### ${oneLine(shot.label)}`, "", "| Before (base) | After |", "| --- | --- |");
    lines.push(
      `| ${b ? link(b, `before: ${shot.label}`) : shot.beforeUrl === undefined ? "_new screen_" : "—"} | ${a ? link(a, `after: ${shot.label}`) : "—"} |`,
      "",
    );
  });
  lines.push(input.storage ?? `Screenshots are committed on \`${input.branch}\`:`, "");
  for (const p of input.screenshots) lines.push(`- \`${p}\``);
  lines.push("", PR_FOOTER);
  return capPrBody(parts);
}

/**
 * Whether a delivery put the branch on the remote: a PR was opened or added to, or the branch was pushed and waits
 * for its PR (the host's compare page, or a PR that couldn't be opened and a branch that couldn't be taken back).
 * A manual result without either pushed nothing.
 */
export function reachedRemote(r: Pick<HandoffResult, "prUrl" | "addedToPr" | "compareUrl" | "warning" | "pushed">): boolean {
  return r.pushed === true || r.prUrl !== null || r.addedToPr !== undefined || r.compareUrl !== undefined || r.warning !== undefined;
}

/** Every change was undone, or is only in a prototype. */
const NOTHING_TO_SEND = "There is nothing to send: no change to your app is left in this design. Change a page, then try again.";

export interface SessionCheckOptions {
  /** Branch the PR would target, e.g. `main` (an `origin/` prefix is stripped), as for {@link handoffSession}. */
  baseRef: string;
  /** Steps the designer unticked; the check covers the remaining ones. */
  exclude?: number[];
  /** Git remote. Default `origin`. */
  remote?: string;
  run?: CommandRunner;
  tokens?: TokenInput;
}

/**
 * The design-system check a session handoff would write into the PR body (#452), without
 * handing off: the ticked steps' final tree is committed (dangling: no ref, no checkout,
 * no index) on the session's base, exactly like the handoff branch, and the same
 * {@link checkBranch} runs on it. The working tree and the session are never changed.
 * Throws {@link HandoffError} like {@link handoffSession} when there's nothing to check,
 * and `SessionConflictError` when an unticked step is needed by a later one.
 */
export async function sessionDesignCheck(session: Session, opts: SessionCheckOptions): Promise<DesignCheck> {
  const run = opts.run ?? defaultRunner;
  const remote = opts.remote ?? "origin";
  const root = session.root;
  const base = opts.baseRef.replace(new RegExp(`^(refs/remotes/)?${remote.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`), "");
  if (session.cur < 1) throw new HandoffError("This session has no steps yet; make an edit before handing off.");
  const excluded = [...new Set(opts.exclude ?? [])];
  if (Array.from({ length: session.cur }, (_, i) => i + 1).every((n) => excluded.includes(n)))
    throw new HandoffError("Every step is unticked; tick at least one step to hand off.");
  const copy = excluded.length ? await withoutSteps(session, excluded) : session;
  const { tree } = await designContents(copy);
  const r = await run(
    "git",
    ["-c", "user.name=Inspa", "-c", "user.email=inspa@localhost", "commit-tree", tree, "-p", session.base, "-m", "Inspa design check"],
    { cwd: root },
  );
  if (r.code !== 0) return { error: `git commit-tree failed: ${(r.stderr || r.stdout).trim()}` };
  return checkBranch({ root, branch: r.stdout.trim(), baseRef: opts.baseRef, base, remote, run, tokens: opts.tokens });
}

/**
 * Hand off a whole session: build `inspa/<slug>` from the session's current
 * checkpoint (minus `exclude`d steps), then screenshots → push → one draft PR.
 * The working tree and the session are left exactly as they were.
 */
export async function handoffSession(session: Session, opts: SessionHandoffOptions): Promise<SessionHandoffResult> {
  const run = opts.run ?? defaultRunner;
  const shoot = opts.screenshot ?? playwrightScreenshotter;
  const remote = opts.remote ?? "origin";
  const root = session.root;
  const base = opts.baseRef.replace(new RegExp(`^(refs/remotes/)?${remote.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`), "");
  const branch = opts.branch ?? session.design?.branch ?? `inspa/${handoffSlug(session.name)}`;
  const git = async (...args: string[]) => {
    const r = await run("git", args, { cwd: root });
    if (r.code !== 0) throw gitFailed(args, r);
    return r.stdout.trim();
  };

  if (session.cur < 1) throw new HandoffError("This session has no steps yet; make an edit before handing off.");
  const excluded = [...new Set(opts.exclude ?? [])].sort((a, b) => a - b);
  const kept = Array.from({ length: session.cur }, (_, i) => i + 1).filter((n) => !excluded.includes(n));
  if (kept.length === 0) throw new HandoffError("Every step is unticked; tick at least one step to hand off.");

  // Unticked steps come out of a detached copy; the live session is never changed.
  const copy = excluded.length ? await withoutSteps(session, excluded) : { ...session, checkpoints: session.checkpoints.slice(0, session.cur + 1) };
  // A step's prototype files are listed as the page they become, or not at all when they stay local.
  // Every other draft file (unpromoted screens, proposals, intent.md, shots) stays out of the branch (#28).
  const promotedFile = new Map((opts.prototypes ?? []).map((p) => [screenDraftFile(p.slug), p.file]));
  // Only what is still in the design is listed: not a step that was undone, nor one that only made a prototype.
  const contents = await designContents(copy, (f) => promotedFile.has(f));
  const sent = new Set([...contents.files.map((f) => f.file), ...promotedFile.keys()]);
  const mapProtoFiles = (files: string[]) => [...new Set(files.filter((f) => sent.has(f)).map((f) => promotedFile.get(f) ?? f))];
  const inIt = contents.steps.map((i) => copy.checkpoints[i]!);
  const steps: SessionStep[] = [];
  for (const i of contents.steps) {
    const cp = copy.checkpoints[i]!;
    const element = stepElement(cp);
    const forced = forcedRequestState(cp.route);
    const author = stepAuthor(cp);
    steps.push({
      n: kept[i - 1]!,
      kind: cp.kind,
      text: stepText(cp),
      ...(element ? { element } : {}),
      ...(forced ? { forced } : {}),
      ...(author ? { author } : {}),
      ...(cp.usage?.costUsd !== undefined ? { costUsd: cp.usage.costUsd } : {}),
      ...(cp.vote ? { vote: cp.vote } : {}),
      ...(cp.direct ? { direct: true as const } : {}),
      ...(cp.pretend?.length ? { pretend: cp.pretend } : {}),
      ...(cp.behaviourChange ? { behaviourChange: { reasons: [...cp.behaviourChange.reasons] } } : {}),
      ...(cp.check ? { check: { score: cp.check.result.score, marked: cp.check.marked } } : {}),
      files: mapProtoFiles(await changedFiles(copy, i - 1, i)),
    });
  }

  let scope: DesignerScope | undefined;
  try {
    scope = designerScope(root);
  } catch {
    scope = undefined; // a broken config is reported by every edit; don't block the handoff over it
  }

  opts.onProgress?.({ step: "check" });
  // Drafts (#28): every tree keeps the base's inspa/drafts as it was, so the session's draft changes stay
  // out and committed drafts are not deleted; promoted prototype screens (#437) are added at their page file.
  const promoteList = opts.prototypes ?? [];
  let promoted: PromotedPrototype[] = [];
  const { tree: startTree } = await promotePrototypesInTree(root, contents.base, session.base, []);
  const branchTree = async (n: number) => {
    const r = await promotePrototypesInTree(root, await checkpointTree(copy, n), session.base, promoteList, { skipMissing: n !== copy.cur }).catch(
      (e: unknown) => {
        if (!(e instanceof PrototypePromotionError)) throw e;
        throw e.message.startsWith("git ") ? gitFailed(["promote"], { code: 1, stdout: "", stderr: e.message }) : new HandoffError(e.message);
      },
    );
    if (n === copy.cur) promoted = r.promoted;
    return (await appTree(root, startTree, r.tree, contents.notOurs)).tree;
  };
  const sessionTree = await branchTree(copy.cur);
  if (sessionTree === startTree) throw new HandoffError(NOTHING_TO_SEND);

  // Refuse to move a branch that's checked out anywhere (it would desync that working tree).
  const worktrees = await git("worktree", "list", "--porcelain");
  if (worktrees.split("\n").includes(`branch refs/heads/${branch}`)) {
    throw new HandoffError(`This design's branch, ${branch}, is checked out in another folder. Switch that folder to ${base}, then try again.`);
  }

  // Build the branch from trees only: no checkout, no index, no working-tree writes.
  const cfg = async (key: string, fallback: string) => {
    const r = await run("git", ["config", key], { cwd: root });
    return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : fallback;
  };
  const who = ["-c", `user.name=${await cfg("user.name", "Inspa")}`, "-c", `user.email=${await cfg("user.email", "inspa@localhost")}`];
  const title = opts.title?.trim() ? prTitle(opts.title) : prTitle(session.name);
  // The branch starts where the remote's base branch and the session's base part: commits after that are the user's own.
  const refTip = async (ref: string) => {
    const r = await run("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: root });
    return r.code === 0 ? r.stdout.trim() : "";
  };
  const baseRef = `refs/remotes/${remote}/${base}`;
  let remoteBase = opts.existingPr ? "" : await refTip(baseRef);
  if (!remoteBase && !opts.existingPr) {
    // Never fetched here: without it the user's own commits can't be told from what the remote already has.
    await run("git", ["-c", "credential.interactive=false", "fetch", "--quiet", "--no-tags", remote, `+refs/heads/${base}:${baseRef}`], { cwd: root });
    remoteBase = await refTip(baseRef);
    // Exit code 2: the remote answered, and has no such branch. A pull request into it can't be opened.
    if (
      !remoteBase &&
      (await run("git", ["-c", "credential.interactive=false", "ls-remote", "--exit-code", "--heads", remote, `refs/heads/${base}`], { cwd: root })).code === 2
    )
      throw new HandoffError(`Your branch ${base} isn't on GitHub yet, so a pull request can't go into it. Publish ${base}, then try again.`);
  }
  const fork = remoteBase ? await run("git", ["merge-base", session.base, remoteBase], { cwd: root }) : undefined;
  const start = fork?.code === 0 ? fork.stdout.trim() : session.base;
  const forkTree = await git("rev-parse", `${start}^{tree}`);
  const { top } = await repoPaths(root);
  /** The session's changes up to `tree`, on the branch's start. */
  const onStart = async (tree: string) => {
    if (startTree === forkTree) return tree;
    const loose = (t: string, ...parents: string[]) => git(...who, "commit-tree", t, ...parents.flatMap((p) => ["-p", p]), "-m", "Inspa");
    const from = await loose(startTree);
    const merged = await threeWay(top, from, await loose(forkTree, from), await loose(tree, from));
    if ("tree" in merged) return merged.tree;
    const files = [...new Set(merged.conflict)].join(", ");
    throw new HandoffError(`This design builds on your own work in ${files}, which isn't on GitHub yet. Commit it and push ${base}, then try again.`);
  };
  const finalTree = await onStart(sessionTree);
  const commits: string[] = [];
  let parent = start;
  const commit = async (tree: string, msg: string, merged?: string) => {
    parent = await git(...who, "commit-tree", tree, "-p", parent, ...(merged ? ["-p", merged] : []), "-m", msg);
    commits.push(parent);
  };
  if (opts.commitPerStep) {
    let prevTree = forkTree;
    for (const i of liveSteps(copy)) {
      const tree = i === copy.cur ? finalTree : await onStart(await branchTree(i));
      if (tree === prevTree) continue;
      await commit(tree, prTitle(stepText(copy.checkpoints[i]!)));
      prevTree = tree;
    }
  } else {
    await commit(finalTree, `${title}\n\nInspa session "${oneLine(session.name)}":\n${stepList(steps)}`);
  }
  // A branch Inspa pushed before is added to, never rewritten (#1067): its open PR keeps its history and
  // picks up the new state. The remote-tracking ref is what Inspa's last push left; a remote that moved past it
  // since makes the plain push fail, and nothing is pushed over someone else's commits.
  const prevTip = opts.existingPr ? "" : await refTip(`refs/remotes/${remote}/${branch}`);
  if (prevTip) {
    commits.length = 0;
    parent = prevTip;
    if ((await git("rev-parse", `${prevTip}^{tree}`)) === finalTree) commits.push(prevTip);
    else {
      // A design updated from its base since (rebaseDesign): a merge of it, or its commits would read as the design's own.
      const behind = (await run("git", ["merge-base", "--is-ancestor", start, prevTip], { cwd: root })).code !== 0;
      const msg = `${title}\n\nUpdated from Inspa session "${oneLine(session.name)}":\n${stepList(steps)}`;
      await commit(finalTree, msg, session.design && behind ? start : undefined);
    }
  }
  await git("update-ref", `refs/heads/${branch}`, parent);

  const designCheck = await checkBranch({ root, branch, baseRef: opts.baseRef, base, remote, run, tokens: opts.tokens });
  const numstat = await git("diff", "--numstat", forkTree, finalTree);
  const lines = numstat.split("\n").reduce((n, l) => n + Math.max(...l.split("\t", 2).map((x) => Number(x) || 0)), 0);
  opts.onProgress?.({ step: "check", lines });
  // Decision memory (#686): the picks this hand-off contains. The index only reads; it never fails a hand-off.
  let decisions: Decision[] = opts.decisions ?? [];
  if (!opts.decisions) {
    try {
      decisions = handoffDecisions(await listDecisions(root, { session: session.id }), {
        session: session.id,
        steps: steps.map((x) => x.n),
        drafts: promoteList.map((p) => p.slug),
      });
    } catch {
      decisions = [];
    }
  }
  // With nowhere to send it, the pictures would only be a wait.
  const pictures = opts.pictures !== false && (await run("git", ["remote", "get-url", remote], { cwd: root })).code === 0;
  if (pictures) opts.onProgress?.({ step: "pictures", done: 0, total: 0 });
  const beforeUrl = pictures && typeof opts.beforeUrl === "function" ? await opts.beforeUrl() : opts.beforeUrl;
  const shots = opts.shots ?? (pictures && typeof beforeUrl === "string" && opts.afterUrl ? sessionShots(inIt, beforeUrl, opts.afterUrl) : []);

  // Each promoted draft's intent record (#564) goes into the PR body; reading it never fails a hand-off.
  const intentSection = handoffIntentSection(
    root,
    promoted.map((p) => p.slug),
  );

  // The explore picks these steps made real (DX-15): their takes, criteria and reasons, and each take's thumbnail,
  // pushed with the screenshots. Reading them never fails a hand-off.
  const exploredDir = await mkdtemp(path.join(tmpdir(), "inspa-explored-"));
  const explored: PickHandoffSummary = await pickSummaryForHandoff(
    root,
    session.id,
    inIt.map((cp) => cp.at),
    { shotsDir: exploredDir },
  ).catch(() => ({ trails: [], shots: [], section: () => [] }));

  const result = await deliver({
    root,
    branch,
    base,
    remote,
    run,
    shoot: shots.length
      ? async (reqs, onShot) => [...(await shoot(reqs, onShot)), ...explored.shots.map((s) => s.file)]
      : async () => {
          throw new ScreenshotsUnavailableError(opts.pictures === false ? "the designer left them out" : "no preview URLs were given");
        },
    gh: opts.gh,
    ...(opts.existingPr ? { existingPr: opts.existingPr } : {}),
    ...(opts.push ? { push: true } : {}),
    ...(opts.draft === false ? { draft: false } : {}),
    ...(prevTip ? { pushedBefore: true } : {}),
    ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
    commitMode: false,
    title,
    designCheck,
    requests: (shot) => {
      const reqs: ScreenshotRequest[] = [];
      shots.forEach((s, i) => {
        for (const side of ["before", "after"] as const) {
          if (side === "before" && s.beforeUrl === undefined) continue;
          const el = !!s.selector;
          reqs.push({
            url: side === "before" ? s.beforeUrl! : s.afterUrl,
            pageFile: shot(shotName(i, side, false)),
            ...(el ? { selector: s.selector!, elementFile: shot(shotName(i, side, true)), elementOnly: true } : {}),
          });
        }
      });
      return reqs;
    },
    body: (parts) =>
      sessionPrBody({
        ...parts,
        name: session.name,
        steps,
        excluded,
        notes: opts.notes,
        pinnedNotes: opts.pinnedNotes,
        shots,
        branch,
        promoted,
        ...(scope ? { designerScope: scope } : {}),
        ...(opts.flowReports?.length ? { flowReports: opts.flowReports } : {}),
        ...(decisions.length ? { decisions } : {}),
        ...(intentSection.length ? { intentSection } : {}),
        ...(explored.trails.length
          ? {
              explored: explored.section((name, alt) =>
                parts.repoUrl && parts.screenshotsNotUploaded === undefined && parts.screenshots.includes(name)
                  ? `![${alt}](${parts.repoUrl}/blob/${encodeURI(parts.rev ?? branch)}/${encodeURI(name)}?raw=true)`
                  : undefined,
              ),
            }
          : {}),
      }),
  }).finally(() => rm(exploredDir, { recursive: true, force: true }));
  // The drafts are marked handed-off (#564) only once the branch reached the remote: a failed push leaves them as they were.
  if (promoted.length && reachedRemote(result))
    recordDraftsHandedOff(
      root,
      promoted.map((p) => p.slug),
    );
  return { ...result, steps, excluded, commits, promoted, decisions };
}
