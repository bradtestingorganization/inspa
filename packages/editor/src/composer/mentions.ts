/**
 * The composer's @ list and its agents (master doc › E10 Composer, CM-3c, CM-5, CM-8). Pure, so it is tested without a
 * DOM. An @ anywhere in the text opens the list: saved context, tokens, components, screens, files, agents and MCP resources, best
 * matches first with the kind on the right; a kind prefix (@file:, @token:, @mcp:) narrows it. A pick becomes a grey
 * chip that travels with the prompt as context; @Codex (or another agent) runs the prompt with that agent.
 */
import { isModelService, MODEL_SERVICE_NAMES } from "@inspa/protocol";
import type { Frame } from "../doc.js";

export type MentionKind = "token" | "component" | "screen" | "file" | "agent" | "mcp" | "context";

export interface Mention {
  kind: MentionKind;
  /** Stable id: a token name, a component name, a frame id, a path, an agent id, an MCP resource URI, the title of saved context. */
  id: string;
  /** What the chip and the row read. */
  label: string;
}

/** CM-8: the agents the picker offers; "all" runs one option each for mixed options. */
export const AGENTS: readonly { id: string; name: string }[] = Object.freeze([
  { id: "claude", name: "Claude Code" },
  { id: "codex", name: "Codex" },
  { id: "cursor", name: "Cursor" },
  { id: "all", name: "All three" },
]);

export const agentName = (id: string): string => AGENTS.find((a) => a.id === id)?.name ?? (isModelService(id) ? MODEL_SERVICE_NAMES[id] : id);

export const KIND_LABEL: Readonly<Record<MentionKind, string>> = Object.freeze({
  token: "token",
  component: "component",
  screen: "screen",
  file: "file",
  agent: "agent",
  mcp: "MCP",
  context: "saved context",
});

const PREFIX: Readonly<Record<string, MentionKind>> = Object.freeze({
  file: "file",
  token: "token",
  mcp: "mcp",
  screen: "screen",
  component: "component",
  agent: "agent",
  context: "context",
});

export const MAX_MENTIONS = 8;

/** The @ query at the caret: "@inv" → "inv"; null when the caret isn't in an @ word. */
export function mentionQuery(text: string, caret: number): { query: string; start: number } | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([^\s@]*)$/.exec(before);
  if (!m) return null;
  return { query: m[2]!, start: before.length - m[2]!.length - 1 };
}

/** Everything the @ list can offer: the host's (tokens, components, files, MCP), the screens, then the agents. */
export function mentionables(frames: readonly Frame[], host: readonly Mention[] = []): Mention[] {
  const screens: Mention[] = frames.map((f) => ({ kind: "screen", id: f.id, label: f.name }));
  const agents: Mention[] = AGENTS.filter((a) => a.id !== "all").map((a) => ({ kind: "agent", id: a.id, label: a.name }));
  return [...host, ...screens, ...agents];
}

/** The rows for one query, best first: a name that starts with it, then one that contains it. */
export function mentionRows(all: readonly Mention[], query: string, picked: readonly Mention[] = []): { kind: MentionKind | null; rows: Mention[] } {
  let q = query.toLowerCase();
  let kind: MentionKind | null = null;
  const colon = q.indexOf(":");
  if (colon > 0 && PREFIX[q.slice(0, colon)]) {
    kind = PREFIX[q.slice(0, colon)]!;
    q = q.slice(colon + 1);
  }
  const taken = new Set(picked.map((m) => `${m.kind}:${m.id}`));
  const scored: { m: Mention; s: number; i: number }[] = [];
  all.forEach((m, i) => {
    if (kind && m.kind !== kind) return;
    if (taken.has(`${m.kind}:${m.id}`)) return;
    const l = m.label.toLowerCase();
    const s = !q ? 1 : l.startsWith(q) ? 0 : l.includes(q) || m.id.toLowerCase().includes(q) ? 1 : -1;
    if (s >= 0) scored.push({ m, s, i });
  });
  scored.sort((a, b) => a.s - b.s || a.i - b.i);
  return { kind, rows: scored.slice(0, MAX_MENTIONS).map((x) => x.m) };
}

/** Takes the "@query" out of the text once it is picked (the chip stands for it). */
export function dropQuery(text: string, start: number, caret: number): string {
  return (text.slice(0, start) + text.slice(caret)).replace(/ {2,}/g, " ");
}
