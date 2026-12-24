/**
 * MCP tool `get_session` (#989): the designer's Inspa History for the agent. Reads
 * `.inspa/server.json` (like `get_selection`), GETs `/api/session` (wire format in
 * `session-state.ts`) and answers plain text: session name, current step and one line per
 * step, steps after `cur` marked undone. With `diff: n` it also GETs
 * `/api/session/diff?step=n` (what the History panel's diff viewer shows), capped at
 * `MAX_DIFF_LINES`. Not running / no session is a plain text hint, not an error.
 */
import { stepsTaken } from "@inspa/protocol";
import { readServerInfo } from "../../selection-api.js";
import type { McpTool, McpToolResult } from "../types.js";
import { inspaHere } from "../../inspa-command.js";

export const NOT_RUNNING = `Inspa isn't running here: run \`${inspaHere()}\` to start it, then ask again.`;
export const NO_SESSION = "Inspa is running but the designer hasn't made any change in it yet (no session): nothing to build on.";
export const MAX_DIFF_LINES = 400;

const FETCH_TIMEOUT_MS = 3000;

interface WireStep {
  back?: number;
  n: number;
  kind: string;
  prompt?: string;
  summary?: string;
  src?: string;
  component?: string;
  route?: string;
  files?: string[];
}
interface WireSession {
  id: string;
  name?: string;
  cur: number;
  steps: WireStep[];
}
interface WireDiff {
  file: string;
  status: string;
  diff: string;
  added: number;
  removed: number;
  binary?: boolean;
  truncated?: boolean;
}

const text = (t: string): McpToolResult => ({ content: [{ type: "text", text: t }] });
const fail = (t: string): McpToolResult => ({ isError: true, content: [{ type: "text", text: t }] });

/** JSON body of GET `pathname` on the running server; `undefined` when unreachable. */
async function getJson(base: string, pathname: string): Promise<{ status: number; body: unknown } | undefined> {
  try {
    const res = await fetch(new URL(pathname, base), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    const body = (await res.json().catch(() => ({}))) as unknown;
    return { status: res.status, body };
  } catch {
    return undefined; // not reachable: a stale server.json
  }
}

const oneLine = (s: string, max = 160) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

function stepLine(s: WireStep, live: ReadonlySet<number>): string {
  const what = s.prompt ?? s.summary;
  const where = [s.src, s.route].filter(Boolean).join(", ");
  let line = `${s.n}. ${s.kind}`;
  if (what) line += `: ${oneLine(what)}`;
  if (where) line += ` (${where})`;
  if (s.files?.length) line += ` - ${s.files.join(", ")}`;
  if (!live.has(s.n)) line += " [undone]";
  return line;
}

export function formatSession(s: WireSession): string {
  const steps = s.steps.filter((st) => st.n > 0 && st.back === undefined); // step 0 is the session's starting point
  const last = steps.length ? steps[steps.length - 1]!.n : 0;
  const live = new Set(stepsTaken(s.steps, s.cur));
  const lines = [
    `Inspa session "${s.name ?? s.id}" (id ${s.id})`,
    `Current step: ${s.cur} of ${last}${s.cur < last ? ` (steps ${s.cur + 1}-${last} are undone: not in the files now)` : ""}`,
  ];
  if (!steps.length) lines.push("No steps yet.");
  else lines.push("", "Steps:", ...steps.map((st) => stepLine(st, live)));
  return lines.join("\n");
}

export function formatDiffs(n: number, diffs: WireDiff[]): string {
  if (!diffs.length) return `Step ${n} diff: no file changes.`;
  const out: string[] = [];
  for (const d of diffs) {
    out.push(`--- ${d.file} (${d.status}, +${d.added} -${d.removed})`);
    if (d.binary) out.push("(binary file)");
    else if (d.diff) out.push(...d.diff.replace(/\n$/, "").split("\n"));
    if (d.truncated) out.push("(diff truncated by Inspa)");
  }
  if (out.length > MAX_DIFF_LINES) {
    const dropped = out.length - MAX_DIFF_LINES;
    out.length = MAX_DIFF_LINES;
    out.push(`… truncated: ${dropped} more line(s) not shown (cap ${MAX_DIFF_LINES}).`);
  }
  return [`Step ${n} diff:`, ...out].join("\n");
}

export const tool: McpTool = {
  name: "get_session",
  description:
    "Get the designer's Inspa History: the current design session's name, current step and every step " +
    "(kind, prompt or summary, element src, route, changed files; steps after the current one are marked undone). " +
    "Call it before changing UI the designer has been editing in Inspa, so you build on their prompts, Inspector " +
    "edits and picked options instead of undoing or repeating them, or when they ask what they changed so far. " +
    "Pass `diff: n` to also get step n's code diff. Says so in plain text when Inspa isn't running or has no session yet.",
  inputSchema: {
    type: "object",
    properties: {
      diff: { type: "integer", minimum: 1, description: "A step number n: also return the diff step n made (capped at ~400 lines)." },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const step = args.diff;
    if (step !== undefined && (typeof step !== "number" || !Number.isInteger(step) || step < 1)) {
      return fail("`diff` must be a step number (an integer, 1 or more).");
    }
    const info = readServerInfo(ctx.root);
    if (!info) return text(NOT_RUNNING);
    const got = await getJson(info.url, "/api/session");
    if (!got || got.status !== 200) return text(NOT_RUNNING);
    const session = (got.body as { session?: WireSession | null }).session;
    if (!session) return text(NO_SESSION);
    let out = formatSession(session);
    if (step !== undefined) {
      const last = Math.max(0, ...session.steps.map((s) => s.n));
      if (step > last) return text(`${out}\n\nNo step ${step}: this session has ${last} step(s).`);
      const d = await getJson(info.url, `/api/session/diff?step=${step}`);
      if (!d) return text(`${out}\n\nStep ${step} diff: Inspa stopped answering.`);
      if (d.status !== 200) {
        const err = (d.body as { error?: string }).error ?? `HTTP ${d.status}`;
        return text(`${out}\n\nStep ${step} diff unavailable: ${err}`);
      }
      out += `\n\n${formatDiffs(step, (d.body as { diffs?: WireDiff[] }).diffs ?? [])}`;
    }
    return text(out);
  },
};
