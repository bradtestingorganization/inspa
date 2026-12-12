/**
 * Flow-level options, engine half (#258, the master doc's P1-2 and C06): after "Continue with this
 * option" lands one option, or a combined option (a mix of sections from several), the options that
 * lost stay as explore drafts on `refs/inspa/explore/<session>`, marked Rejected, and the pick's intent
 * record on the same ref lists every take and why it lost (master doc › Decisions › "Losing options").
 * They never enter the working tree, the session branch or a hand-off. The keeping itself is drafts'
 * `keepRejectedOptions` (`draft-options.ts`); this module turns the live set of options into its
 * input, so it must run before `cleanupVariants` removes their branches.
 */
import path from "node:path";
import {
  keepRejectedOptions,
  type FlowMixPart,
  type FlowOption,
  type FlowPick,
  type KeepRejectedOptionsInput,
  type KeepRejectedOptionsResult,
} from "./draft-options.js";
import type { IntentVote } from "./draft-intent.js";
import type { ExploreParent, OptionMetrics } from "@inspa/protocol";
import type { VariantDirection } from "./plan.js";

/** What of a live option keeping needs: its letter, branch and base commit, and how it was made. */
export interface KeepableVariant {
  id: string;
  letter?: string;
  branch: string;
  baseCommit?: string;
  direction?: VariantDirection;
  summary?: string;
  headline?: string;
  combinedFrom?: string[];
  /** Option metrics (#456): what the check pass measured, kept with a losing option (Decisions › Losing options). */
  metrics?: OptionMetrics;
}

/** A keep's own inputs: the session (whose explore ref the losers go on), the pick's name, the ask and why it won. */
export interface KeepInput {
  session: string;
  name: string;
  prompt: string;
  why?: string;
  /** What the pick was judged on (E15 › RN-13: set in the composer before ×3, or added later), each one line (#686). */
  criteria?: string[];
  /** The votes cast (the Cloud vote, #141), by option letter, each with an optional reason (#686). */
  votes?: IntentVote[];
  /** Why each losing option lost, by option letter (`{ A: "too busy" }`). */
  rejected?: Record<string, string>;
  /** When the pick was made (an ISO time). */
  at?: string;
  /** The session's History step the pick made (`continueWithVariant`'s checkpoint). */
  step?: number;
  /** The screen the options were made on (DX-8, #1313): the losers sit beside it, in its explore pile. */
  parent?: ExploreParent;
}

/** One `combineInstruction` change line: `B: src/flow/Header.tsx: lines 3–5`. */
const CHANGE_LINE = /^([A-Za-z]+): (.+?): /;

/**
 * The sections a combined option took from each option, from its direction's change lines: one part
 * per option and file (`{ letter: "b", section: "Header" }` for `B: src/flow/Header.tsx: …`). An option
 * it was combined from with no change line gets one part named after the option's direction (else
 * `changes`), so every option a mix used is marked picked.
 */
export function mixParts(combined: Pick<KeepableVariant, "direction" | "combinedFrom">): FlowMixPart[] {
  const parts: FlowMixPart[] = [];
  const seen = new Set<string>();
  const add = (letter: string, section: string) => {
    const key = `${letter.toLowerCase()}\0${section}`;
    if (seen.has(key)) return;
    seen.add(key);
    parts.push({ letter: letter.toLowerCase(), section });
  };
  for (const line of combined.direction?.changes ?? []) {
    const m = CHANGE_LINE.exec(line);
    if (!m) continue;
    const base = path.posix.basename(m[2]!.replace(/\\/g, "/"));
    add(m[1]!, base.replace(/\.[^.]+$/, "") || base);
  }
  for (const l of combined.combinedFrom ?? []) {
    if (!parts.some((p) => p.letter === l.toLowerCase())) add(l, "changes");
  }
  return parts;
}

function flowOption(v: KeepableVariant, input?: Pick<KeepInput, "votes" | "rejected">): FlowOption | undefined {
  if (!v.letter || !v.baseCommit || !v.branch) return undefined;
  const up = v.letter.toUpperCase();
  const votes = input?.votes?.filter((x) => x.letter.toUpperCase() === up).length ?? 0;
  const lost = Object.entries(input?.rejected ?? {})
    .find(([k]) => k.toUpperCase() === up)?.[1]
    ?.trim();
  const summary = (v.headline || v.summary || "").split("\n")[0]!.trim();
  const direction = v.direction?.name
    ? {
        name: v.direction.name.replace(/[\r\n]+/g, " "),
        ...(v.direction.changes?.length ? { changes: v.direction.changes.map((c) => c.replace(/[\r\n]+/g, " ")) } : {}),
      }
    : summary || undefined;
  return {
    letter: v.letter,
    baseCommit: v.baseCommit,
    branch: v.branch,
    ...(direction ? { direction } : {}),
    ...(lost ? { why: lost } : {}),
    ...(votes ? { votes } : {}),
    ...(v.metrics ? { metrics: v.metrics } : {}),
  };
}

/**
 * The `keepRejectedOptions` input for picking `picked` out of `variants`. A single pick lists every
 * option (the picked one is recorded, not copied). A combined option lists every option but itself
 * (its code is the session's step) and picks the mix of sections it was built from; every listed
 * option is then kept, the ones the mix used included (C06, #1073). Undefined when there is nothing
 * to keep: no other option, or options without a letter, branch or base commit.
 */
export function rejectedOptionsInput(picked: KeepableVariant, variants: KeepableVariant[], input: KeepInput): KeepRejectedOptionsInput | undefined {
  const mixed = picked.combinedFrom?.length ? mixParts(picked) : [];
  const listed = mixed.length ? variants.filter((v) => v.id !== picked.id) : variants;
  const options = listed.map((v) => flowOption(v, input)).filter((o): o is FlowOption => !!o);
  const letters = new Set(options.map((o) => o.letter.toLowerCase()));
  const parts = mixed.filter((p) => letters.has(p.letter));
  let pick: FlowPick;
  if (mixed.length && parts.length) pick = { mixed: parts };
  else {
    // A mix whose sources are gone is kept as a plain pick of the combined option.
    if (mixed.length) {
      const own = flowOption(picked, input);
      if (own && !letters.has(own.letter.toLowerCase())) options.push(own);
    }
    if (!picked.letter || !options.some((o) => o.letter.toLowerCase() === picked.letter!.toLowerCase())) return undefined;
    pick = picked.letter;
  }
  // A single pick keeps the others; a mix keeps every option it was built from too (C06, #1073), so it always has some.
  if (typeof pick === "string" && !options.some((o) => o.letter.toLowerCase() !== pick.toLowerCase())) return undefined;
  return {
    session: input.session,
    name: input.name,
    prompt: input.prompt,
    options,
    picked: pick,
    ...(input.why?.trim() ? { why: input.why.trim() } : {}),
    // Decision memory (#686): what the pick was judged on, the votes, when, and the History step it made.
    ...(input.criteria?.length ? { criteria: input.criteria } : {}),
    ...(input.votes?.length ? { votes: input.votes } : {}),
    ...(input.at ? { at: input.at } : {}),
    ...(input.step !== undefined ? { step: input.step } : {}),
    ...(input.parent ? { parent: input.parent } : {}),
  };
}

/**
 * Keep the options that lost as Rejected explore drafts on `refs/inspa/explore/<session>`. Reads the
 * option branches only and writes nothing to the working tree; call it before they are cleaned up.
 * Undefined when there was nothing to keep.
 */
export async function keepRejectedVariants(
  root: string,
  picked: KeepableVariant,
  variants: KeepableVariant[],
  input: KeepInput,
): Promise<KeepRejectedOptionsResult | undefined> {
  const keep = rejectedOptionsInput(picked, variants, input);
  return keep ? keepRejectedOptions(root, keep) : undefined;
}
