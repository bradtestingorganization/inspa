/**
 * The prompt of DA-4 step 2, "One run of your agent": the shape of every endpoint (DA-5, described with
 * `describeShape`), the project's context, and the FIXED BRIEF (the master doc's text). The prompt also carries a
 * machine-readable block, `<inspa-fixtures-brief>`, which the FakeAgent reads (core `agent/fake-fixtures.ts`).
 */
import { FIXTURES_BRIEF_TAG } from "@inspa/core";
import { fixtureFileName, parseFixtureName } from "../codec.js";
import { describeShape, type Shape } from "../shape.js";

/** The doc's brief, word for word where it can be. */
export const FIXED_BRIEF = [
  "Realistic values for this product, taken from its context: never lorem ipsum.",
  "The same ids across list, detail and related endpoints.",
  "Totals that match their rows.",
  "Dates relative to today, so overdue stays overdue.",
  "A believable spread of statuses.",
  "On purpose: one very long name, one zero, one empty optional field, a list of 1 and a list of 50.",
];

/** The states one run writes: Data, Empty (empty lists) and Error (a 500 per endpoint). */
export const GENERATED_STATES = ["data", "empty", "error"] as const;

/** A shape as TypeScript-like text, built from `describeShape` for the leaves: `{ id: string; note?: string }[]`. */
export function describeFields(s: Shape, depth = 0): string {
  if (depth > 6) return describeShape(s);
  if (s.type === "array")
    return s.items.type === "union" || (s.items.type === "enum" && s.items.values.length > 1)
      ? `(${describeFields(s.items, depth + 1)})[]`
      : `${describeFields(s.items, depth + 1)}[]`;
  if (s.type === "union") return s.of.map((m) => describeFields(m, depth + 1)).join(" | ");
  if (s.type === "object") {
    const props = Object.entries(s.props).map(([k, v]) => `${k}${s.required.includes(k) ? "" : "?"}: ${describeFields(v, depth + 1)}`);
    if (s.additional) props.push(`[key: string]: ${describeFields(s.additional, depth + 1)}`);
    return `{ ${props.join("; ")} }`;
  }
  return describeShape(s);
}

export interface BriefEndpoint {
  key: string;
  shape: Shape;
}
export interface BriefInput {
  /** Root-relative fixtures folder. */
  dir: string;
  endpoints: BriefEndpoint[];
  /** What the project is: its name, description and the start of its README. */
  context: string;
  /** Saved context files (`inspa/context/*`), named so the run reads what is relevant. */
  contextFiles?: string[];
  today: Date;
  /** The second pass: what failed the check. */
  fix?: Array<{ key: string; state: string; errors: string[] }>;
}

/** Whether `shape` is a list (it gets an `empty/` fixture). */
export const isList = (s: Shape): boolean => s.type === "array";

export function fileOf(key: string): string {
  const k = parseFixtureName(key);
  return k ? fixtureFileName(k) : `${key}.json`;
}

export function buildFixturesPrompt(input: BriefInput): string {
  const pass = input.fix ? 2 : 1;
  const today = input.today.toISOString().slice(0, 10);
  const machine = {
    dir: input.dir,
    pass,
    today: input.today.toISOString(),
    states: [...GENERATED_STATES],
    endpoints: input.endpoints.map((e) => ({ key: e.key, file: fileOf(e.key), shape: e.shape })),
    ...(input.fix ? { fix: input.fix } : {}),
  };
  const lines: string[] = [];
  lines.push(
    pass === 1
      ? "Generate sample data for this app's backend calls, once. Write plain JSON fixture files; do not change any other file."
      : 'Some of the fixtures you wrote do not match their shape. Fix exactly the files listed under "Fix these"; do not touch the others.',
    "",
    `You may only write inside \`${input.dir}/\`. The app's code is never changed: no mock imports, no env edits.`,
    `Today is ${today}.`,
    "",
    "## What to write",
    `For each endpoint below, write \`${input.dir}/data/<file>\` (the answer's body, bare JSON), \`${input.dir}/empty/<file>\` (\`[]\`, for list endpoints only) and \`${input.dir}/error/<file>\` (\`{ "status": 500, "body": { "error": "..." } }\`).`,
    "A fixture must match its shape exactly: required fields present, types right, enum values from the list.",
    "",
    "## Endpoints and their shapes",
    ...input.endpoints.map((e) => `- \`${e.key}\` -> file \`${fileOf(e.key)}\`: ${describeFields(e.shape)}`),
    "",
    "## The brief",
    ...FIXED_BRIEF.map((l) => `- ${l}`),
    "",
    "## The project",
    input.context || "(no description found; infer the product from the shapes and field names)",
  );
  if (input.contextFiles?.length) lines.push("", "Saved context (read what is relevant):", ...input.contextFiles.map((f) => `- ${f}`));
  if (input.fix) {
    lines.push("", "## Fix these", ...input.fix.flatMap((f) => [`- ${input.dir}/${f.state}/${fileOf(f.key)}`, ...f.errors.slice(0, 8).map((e) => `  - ${e}`)]));
  }
  lines.push("", `<${FIXTURES_BRIEF_TAG}>${JSON.stringify(machine)}</${FIXTURES_BRIEF_TAG}>`);
  return lines.join("\n");
}
