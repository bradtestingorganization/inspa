/**
 * Critics (#455, master doc › Canvas screens › E15 › SY-8 Extension points, Critic kind; RN-11 Look row): a critic
 * reads the frames a step touched (route, states, screenshots, a DOM snapshot) plus the step's diff and returns
 * findings. Critics never edit. The check pass (RN-11, #444) runs every registered critic after a file-writing step;
 * a `blocking` finding counts as a check failure (the run is sent back once), `advice` is shown but never sends it back.
 *
 * The first cut ships three built-in critics in `@inspa/core` (design system, accessibility, copy against
 * `inspa/style.md`). Loading critics from `inspa/extensions/` is SY-8, later; they will implement this same interface.
 */

import { z } from "zod";

/** The critic API's version. A breaking change to `CriticInput` or `CriticFinding` bumps it (SY-8: "typed and versioned"). */
export const CRITIC_API_VERSION = 1;

export const CRITIC_SEVERITIES = ["blocking", "advice"] as const;
/** `blocking`: the check pass fails the step (one retry, #444). `advice`: shown on the step, never sends it back. */
export const CriticSeveritySchema = z.enum(CRITIC_SEVERITIES);
export type CriticSeverity = z.infer<typeof CriticSeveritySchema>;

/** One thing a critic found. Anchored to source (`file`, `line`), to the rendered frame (`selector`), or both. */
export const CriticFindingSchema = z.object({
  /** Id of the critic that found it (the registry overwrites it with the critic's own id). */
  critic: z.string().min(1),
  severity: CriticSeveritySchema,
  /** One plain sentence for the step and for the agent's retry prompt. */
  message: z.string().min(1).max(2000),
  /** What kind of finding, stable per critic (`raw-color`, `missing-name`, `banned-phrase` …), for grouping and counting. */
  rule: z.string().optional(),
  /** Repo-relative path, forward slashes, as in the diff's keys. */
  file: z.string().optional(),
  /** 1-based line in the file after the step. */
  line: z.number().int().min(1).optional(),
  /** CSS selector of the element in the rendered frame. */
  selector: z.string().optional(),
});
export type CriticFinding = z.infer<typeof CriticFindingSchema>;

/** Text colour and what is painted behind it, as the overlay reports them (a subset of `A11yFacts`). */
export const CriticContrastFactsSchema = z.object({
  color: z.string(),
  /** Computed `background-color` of the element, then each ancestor's up to the first opaque one, innermost first. */
  backgrounds: z.array(z.string()),
  /** A `background-image` behind the text: contrast can't be read reliably, so it isn't checked. */
  backgroundImage: z.boolean().optional(),
  fontSize: z.string().optional(),
  fontWeight: z.string().optional(),
});
export type CriticContrastFacts = z.infer<typeof CriticContrastFactsSchema>;

/** One element of a frame's DOM snapshot: the facts a critic needs, not the whole DOM. */
export const CriticDomNodeSchema = z.object({
  /** CSS selector that finds the element in the frame. */
  selector: z.string(),
  /** `data-inspa-src` (`file:line:col`), when the element is stamped. */
  src: z.string().optional(),
  /** Lower-case tag name. */
  tag: z.string(),
  /** ARIA role, explicit or implied by the tag (`button`, `link`, `textbox`, `img`, …). */
  role: z.string().optional(),
  /** Accessible name, whitespace collapsed (`A11yFacts.name`). */
  name: z.string().optional(),
  /** True when the element is a control or image that needs a name and has none (`A11yFacts.missingLabel`). */
  missingLabel: z.boolean().optional(),
  /** The element's own visible text, whitespace collapsed. */
  text: z.string().optional(),
  /** For elements with text of their own. */
  contrast: CriticContrastFactsSchema.optional(),
  /** The check pass marks elements the step changed when `src` can't say so. */
  changed: z.boolean().optional(),
});
export type CriticDomNode = z.infer<typeof CriticDomNodeSchema>;

/** One rendered frame the step touched. */
export const CriticFrameSchema = z.object({
  /** The route (or draft id) the frame shows, e.g. `/invoices`. */
  route: z.string(),
  /** The states rendered (`Data`, `Empty`, `hover` …). */
  states: z.array(z.string()),
  /** Paths of the screenshots taken for this frame, one per state and size. */
  screenshots: z.array(z.string()),
  /** The DOM snapshot, when the check pass took one. */
  dom: z.array(CriticDomNodeSchema).optional(),
});
export type CriticFrame = z.infer<typeof CriticFrameSchema>;

/** The step's diff: file contents before and after (repo-relative paths). A file missing from `before` is new. */
export const CriticDiffSchema = z.object({
  before: z.record(z.string(), z.string()),
  after: z.record(z.string(), z.string()),
});
export type CriticDiff = z.infer<typeof CriticDiffSchema>;

/** What a critic may know about the project. Read-only, gathered by the daemon; critics never read the disk themselves. */
export const CriticProjectSchema = z.object({
  /** Design tokens (`--color-danger` → `#b42318`). */
  tokens: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
  /** The project's shared components, with their source when it could be read. */
  components: z.array(z.object({ name: z.string(), file: z.string(), source: z.string().optional() })).optional(),
  /** The text of `inspa/style.md`, when the project has one. */
  styleGuide: z.string().optional(),
  /** Values the house rules allow (`inspa/rules.md`, "- Allow `2px` …"), lower-cased. */
  allow: z.array(z.string()).optional(),
});
export type CriticProject = z.infer<typeof CriticProjectSchema>;

/** What every critic receives for one step. */
export const CriticInputSchema = z.object({
  frames: z.array(CriticFrameSchema),
  diff: CriticDiffSchema,
  project: CriticProjectSchema.optional(),
});
export type CriticInput = z.infer<typeof CriticInputSchema>;

/**
 * A critic. `review` reads its input and returns findings; it must not write files, run commands or use the network.
 * It may be sync or async.
 */
export interface Critic {
  /** Stable id, kebab-case: `design-system`, `accessibility`, `copy`. */
  id: string;
  /** Short name for the step's check list: "Design system". */
  title: string;
  review(input: CriticInput): readonly CriticFinding[] | Promise<readonly CriticFinding[]>;
}

/** How one critic's run went. A critic that threw or returned malformed findings is `ok: false` and never blocks. */
export const CriticRunSchema = z.object({
  id: z.string(),
  ok: z.boolean(),
  /** Why it failed, when `ok` is false. */
  error: z.string().optional(),
  /** How many valid findings it returned. */
  findings: z.number().int().min(0),
});
export type CriticRun = z.infer<typeof CriticRunSchema>;

/** Everything the critics found on one step: what the check pass attaches to the step and to a retry. */
export const CriticReportSchema = z.object({
  findings: z.array(CriticFindingSchema),
  /** Number of `blocking` findings; above 0 the check fails. */
  blocking: z.number().int().min(0),
  critics: z.array(CriticRunSchema),
});
export type CriticReport = z.infer<typeof CriticReportSchema>;
