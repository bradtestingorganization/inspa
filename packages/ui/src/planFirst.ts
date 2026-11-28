/**
 * Plan first (#736), the UI side: when to suggest the Plan toggle, and turning the
 * designer's edited plan + answers into the approved plan the server takes.
 * Mirrors `planSuggestion` / `normalizeApprovedPlan` in @inspa/core (edit-plan.ts).
 */
import type { ApprovedPlan } from "./variantsApi.js";

/** Words that make a prompt read as broad: the whole page/app, several screens, a vibe. */
const BROAD = [
  /\b(?:whole|entire|every|all(?: the)?|each|across(?: the)?)\s+(?:app|site|page|pages|screen|screens|view|views|flow|product)\b/i,
  /\b(?:pages|screens|views)\b/i,
  /\beverywhere\b/i,
  /\b(?:feel|look|vibe)s?\s+(?:more|less|like)\b/i,
  /\b(?:redesign|overhaul|revamp|rework|restyle|modernize|modernise)\b/i,
];

/**
 * Why to suggest Plan for this prompt, or null: nothing selected, a selection across more
 * than one file (screen), or a prompt that reads as broad.
 */
export function suggestPlan(prompt: string, sel: { selected: boolean; files?: string[] }): string | null {
  if (!prompt.trim()) return null;
  if (!sel.selected) return "Nothing is selected";
  if (new Set(sel.files ?? []).size > 1) return "The selection spans more than one screen";
  if (BROAD.some((re) => re.test(prompt))) return "This reads like a broad change";
  return null;
}

/** The approved plan: non-empty trimmed steps, and only the questions the designer answered. */
export function approvedPlan(steps: string[], questions: string[], answers: string[]): ApprovedPlan {
  const kept = steps.map((s) => s.trim()).filter(Boolean);
  const answered = questions
    .map((question, i) => ({ question, answer: (answers[i] ?? "").trim() }))
    .filter((a) => a.answer);
  return { steps: kept, ...(answered.length ? { answers: answered } : {}) };
}
