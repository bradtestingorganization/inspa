/**
 * Direct write (#1373) in the composer. A plain typed request on one element ("more padding",
 * "use color-danger") is read by `directWrite.ts`; this file is what the app does with it:
 *
 * - `useDirectPlan`: the plan for the text in the composer, with the project's tokens loaded the
 *   first time a text reads as a plain request;
 * - `DirectChip`: the preview shown before sending, "Direct write · padding: space-2 → space-3";
 * - `writeDirect`: the write, with no agent. In a Tailwind project it is the Inspector's class edit
 *   (`POST /api/tailwind-edit`); otherwise the element's own CSS rule (`POST /api/style-edit`).
 *   Either is one session step, marked `direct`, so History says "Direct write" where an agent
 *   step names its model.
 *
 * ⌘/Ctrl+Enter (App's `sendToAgent`) skips all of this and sends the text to the agent.
 *
 * Agent only (#1493): some elements have no direct-write path at all (inline styles, a computed
 * className, a class other elements share…). `useAgentOnly` asks the server when the selection
 * changes (`GET /api/direct-support`, the direct write's own checks, so there is one decision),
 * and `AgentOnlyLabel` says so in the composer before the designer types, with the reason on
 * hover or focus. It says nothing for an element a direct write can change.
 */
import { useEffect, useMemo, useState } from "react";
import { ApiError, type DirectSupport, type InspaApi } from "./api.js";
import { directNeedsAgent, parseDirect, resolveDirect, type DirectPlan } from "./directWrite.js";
import { Tooltip } from "./kit/index.js";
import type { Token } from "./tokens.js";

export interface DirectPlanOptions {
  /** The composer's text. */
  text: string;
  /** False when the send isn't a single edit on one element (several elements, options, a plan, a drawing, an image, a forced state…). */
  on: boolean;
  /** The selected element's tag and own text. */
  element: { tag: string; text: string } | null;
  /** Its computed style, once the overlay has sent it. */
  style: Readonly<Record<string, string>> | undefined;
  /** The prompt this one refines, if any: a bare "bigger" after it may refer to it. */
  after?: string | undefined;
  loadTokens: () => Promise<{ tokens: Token[] }>;
}

/** The direct write the composer's text would make on the selection, or null (the agent gets the prompt). */
export function useDirectPlan({ text, on, element, style, after, loadTokens }: DirectPlanOptions): DirectPlan | null {
  const request = useMemo(() => (on ? parseDirect(text) : null), [on, text]);
  const [loaded, setLoaded] = useState<{ from: DirectPlanOptions["loadTokens"]; tokens: Token[] } | null>(null);
  const wanted = !!request;
  useEffect(() => {
    if (!wanted || loaded?.from === loadTokens) return;
    let live = true;
    loadTokens().then(
      (r) => live && setLoaded({ from: loadTokens, tokens: r.tokens }),
      () => undefined, // no tokens: nothing is recognised, every prompt goes to the agent
    );
    return () => {
      live = false;
    };
  }, [wanted, loaded, loadTokens]);
  const tokens = loaded?.from === loadTokens ? loaded.tokens : null;
  return useMemo(
    () => (request && element && style && tokens ? resolveDirect(request, { tokens, style, tag: element.tag, text: element.text, after: after ?? null }) : null),
    [request, element?.tag, element?.text, style, tokens, after],
  );
}

/** The preview in the composer: what sending will write, and how to ask the agent instead. */
export function DirectChip({ plan, mac }: { plan: DirectPlan; mac: boolean }) {
  const keys = mac ? "⌘↵" : "Ctrl+Enter";
  return (
    <div
      className="ip-direct-chip"
      data-testid="direct-chip"
      aria-live="polite"
      title={`Inspa writes this change itself, with no agent. ${keys} sends your prompt to the agent instead.`}
    >
      <span className="ip-direct-chip-label">Direct write</span>
      <code className="ip-direct-chip-change">{plan.label}</code>
      <span className="ip-direct-chip-hint">{keys} asks the agent</span>
    </div>
  );
}

/** Why the selected element is agent only: the direct write's own refusal. */
export interface AgentOnly {
  reason: string;
  why: string;
}

/**
 * Whether the element at `src` can only be changed by the agent, or null (it can be written
 * directly, nothing is selected, or it isn't known yet). Asked again when `src` changes and each
 * time `busy` (an edit is running) ends, since an edit can change the answer. A failed or late
 * answer says nothing: an answer for an earlier selection is never shown for the next one.
 */
export function useAgentOnly(api: Pick<InspaApi, "getDirectSupport">, src: string | null, busy = false): AgentOnly | null {
  const [answer, setAnswer] = useState<{ src: string; support: DirectSupport } | null>(null);
  const ask = api.getDirectSupport;
  useEffect(() => {
    if (!ask || !src || busy) return;
    let live = true;
    ask(src).then(
      (support) => live && setAnswer({ src, support }),
      () => live && setAnswer(null),
    );
    return () => {
      live = false;
    };
  }, [ask, src, busy]);
  const support = answer && answer.src === src ? answer.support : null;
  return useMemo(() => (support && support.direct === false ? { reason: support.reason, why: support.why } : null), [support]);
}

/** The reason as one line: the refusal's sentence, without the "so the agent will…" clause the label already says. */
export function agentOnlyLine(why: string): string {
  const line = why.replace(/\s+/g, " ").trim().replace(/[,;] so the agent will make this change\.?$/, ".");
  return /[.!?]$/.test(line) ? line : `${line}.`;
}

/**
 * The quiet label in the composer for an element with no direct-write path. It never takes focus
 * by itself and holds no control: typing and sending work as before; the prompt goes to the agent.
 */
export function AgentOnlyLabel({ why }: { why: string }) {
  const line = `${agentOnlyLine(why)} Changes to it go to your agent.`;
  return (
    <Tooltip content={line} delay={150}>
      <span className="ip-agent-only" data-testid="agent-only" role="note" tabIndex={0} aria-label={`Agent only. ${line}`}>
        Agent only
      </span>
    </Tooltip>
  );
}

export type DirectOutcome =
  | { kind: "done"; message: string; files: string[]; diffs?: unknown }
  /** Refused, and the agent can do it: the typed prompt goes to it. `message` says why. */
  | { kind: "agent"; message: string }
  /** It failed (busy, out of scope, the server): shown as the edit's error; the prompt stays. */
  | { kind: "error"; message: string; reason?: string };

/** Write the plan with no agent: Tailwind classes in a Tailwind project, else the element's own CSS rule. */
export async function writeDirect(
  api: Pick<InspaApi, "tailwindEdit" | "styleEdit">,
  req: { plan: DirectPlan; src: string; tailwind: boolean; prompt: string; route?: string },
): Promise<DirectOutcome> {
  const { change } = req.plan;
  const route = req.route ? { route: req.route } : {};
  try {
    const res = req.tailwind
      ? await api.tailwindEdit!({
          items: [{ src: req.src, changes: [{ prop: change.prop, value: change.value, ...(change.token ? { token: change.token } : {}) }] }],
          direct: req.prompt,
          ...route,
        })
      : await api.styleEdit!({
          src: req.src,
          changes: [{ prop: change.prop, value: change.value, ...(change.token ? { token: change.token } : {}), from: req.plan.from }],
          direct: req.prompt,
          ...route,
        });
    return { kind: "done", message: res.message, files: res.files, ...(res.diffs !== undefined ? { diffs: res.diffs } : {}) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const reason = err instanceof ApiError ? err.reason : undefined;
    if (directNeedsAgent(reason)) return { kind: "agent", message };
    return { kind: "error", message, ...(reason ? { reason } : {}) };
  }
}
