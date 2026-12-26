/**
 * The FakeAgent's "generate fixtures" behaviour (DA-4): deterministic sample data from the shapes in the brief.
 * The brief (built by `@inspa/data/node`, `generate/brief.ts`) carries a machine-readable block
 * `<inspa-fixtures-brief>{json}</inspa-fixtures-brief>`; a real agent reads the prose, this one reads the block.
 *
 * `INSPA_FAKE_BAD_FIXTURE=1` makes the FIRST pass write one deliberately invalid fixture (the first endpoint's data
 * file holds a string), so the check-and-retry path can be tested; the second pass (`pass: 2`) fixes what `fix` lists.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export const FIXTURES_BRIEF_TAG = "inspa-fixtures-brief";

/** A DA-5 shape, structurally (core must not import @inspa/data). */
type LooseShape = {
  type: string;
  values?: unknown[];
  items?: LooseShape;
  props?: Record<string, LooseShape>;
  required?: string[];
  additional?: LooseShape;
  of?: LooseShape[];
};

export interface FixturesBrief {
  /** Root-relative fixtures folder, `inspa/fixtures`. */
  dir: string;
  pass: 1 | 2;
  today: string;
  endpoints: Array<{ key: string; file: string; shape: LooseShape }>;
  /** The state folders to write (`data`, `empty`, `error`). */
  states: string[];
  /** Pass 2: what failed the check. */
  fix?: Array<{ key: string; state: string; errors: string[] }>;
}

export function parseFixturesBrief(prompt: string): FixturesBrief | null {
  const m = new RegExp(`<${FIXTURES_BRIEF_TAG}>([\\s\\S]*?)</${FIXTURES_BRIEF_TAG}>`).exec(prompt);
  if (!m) return null;
  try {
    return JSON.parse(m[1]!) as FixturesBrief;
  } catch {
    return null;
  }
}

const NAMES = ["Acme Industrial Supply", "Northwind Traders", "Globex Logistics", "Initech Software", "Umbrella Health", "Hooli Cloud"];
const STATUSES = ["Paid", "Due", "Overdue", "Draft"];

/** A value for a shape, varied by `i`; item 1 has a zero and item 2 the very long name (the brief's edge cases). */
export function sampleOf(s: LooseShape, key: string, i: number, today: string): unknown {
  const k = key.toLowerCase();
  switch (s.type) {
    case "string": {
      if (/id$/.test(k)) return `${k.replace(/id$/, "") || "item"}_${1000 + i}`;
      if (/mail/.test(k)) return `person${i + 1}@example.com`;
      if (/date|time|at$|due/.test(k)) {
        const iso = new Date(Date.parse(today) + (i - 2) * 6 * 86_400_000).toISOString();
        // A date (a due date) is a plain day, as apps parse them; a time keeps its clock.
        return /time|at$/.test(k) ? iso : iso.slice(0, 10);
      }
      if (/url|link|href|avatar|image/.test(k)) return `https://example.com/${k}/${i + 1}`;
      if (/name|title|customer|client|company/.test(k))
        return i === 2 ? `${NAMES[i % NAMES.length]} International Holdings of the Greater Metropolitan Area, Limited Partnership` : NAMES[i % NAMES.length]!;
      if (/status|state/.test(k)) return STATUSES[i % STATUSES.length]!;
      return `${key || "value"} ${i + 1}`;
    }
    case "number":
      return i === 1 ? 0 : /amount|price|total|cents|balance/.test(k) ? 12_000 + i * 3_500 : i + 1;
    case "boolean":
      return i % 2 === 0;
    case "null":
      return null;
    case "enum":
      return s.values?.[i % (s.values?.length || 1)] ?? null;
    case "array":
      return Array.from({ length: 5 }, (_, n) => sampleOf(s.items ?? { type: "any" }, key, n, today));
    case "object": {
      const out: Record<string, unknown> = {};
      for (const [p, sub] of Object.entries(s.props ?? {})) out[p] = sampleOf(sub, p, i, today);
      return out;
    }
    case "union": {
      const m = (s.of ?? []).find((x) => x.type !== "null") ?? s.of?.[0];
      return m ? sampleOf(m, key, i, today) : null;
    }
    default:
      return `${key || "value"} ${i + 1}`;
  }
}

/** Write the files the brief asks for into `cwd`; returns the root-relative files written. */
export function writeFakeFixtures(brief: FixturesBrief, cwd: string, onWrite?: (file: string) => void): string[] {
  const bad = process.env.INSPA_FAKE_BAD_FIXTURE && brief.pass === 1;
  const todo =
    brief.pass === 2 && brief.fix
      ? brief.fix.map((f) => ({ key: f.key, state: f.state }))
      : brief.endpoints.flatMap((e) => brief.states.map((state) => ({ key: e.key, state })));
  const written: string[] = [];
  for (const { key, state } of todo) {
    const e = brief.endpoints.find((x) => x.key === key);
    if (!e) continue;
    if (state === "empty" && e.shape.type !== "array") continue; // only lists have an empty state
    const content: unknown =
      state === "error"
        ? { status: 500, body: { error: "Internal Server Error" } }
        : state === "empty"
          ? []
          : bad && e === brief.endpoints[0]
            ? "not-a-valid-body"
            : sampleOf(e.shape, "", 0, brief.today);
    const rel = `${brief.dir}/${state}/${e.file}`;
    const abs = path.join(cwd, ...rel.split("/"));
    onWrite?.(abs);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, `${JSON.stringify(content, null, 2)}\n`);
    written.push(rel);
  }
  return written;
}

/**
 * The FakeAgent's answer to the two sample-data prompts (@inspa/data sample/write.ts): one example answer per request it
 * is asked to read, or "Written name 1", "Written name 2"… for the records it is asked to write; and to Fix with AI (cli
 * install-fix.ts): version 9 of the package manager. Undefined for any other prompt.
 */
export function fakeSampleData(prompt: string): string | undefined {
  if (/^Installing this project's packages with \w+ failed/.test(prompt)) return `{"why": "It needs version 9.", "version": "9", "flags": []}`;
  const json = (from: RegExp): unknown => {
    const at = from.exec(prompt);
    if (!at) return undefined;
    const start = at.index + at[0].length;
    return JSON.parse(prompt.slice(start, prompt.indexOf("\n]", start) + 2));
  };
  if (prompt.startsWith("This app asks a backend that does not exist yet")) {
    const calls = json(/\n\n(?=\[)/) as { key: string }[];
    return JSON.stringify(
      Object.fromEntries(
        calls.map(({ key }) => [
          key,
          [
            { id: 1, name: "Ada Park", status: "active" },
            { id: 2, name: "Bo Lind", status: "paused" },
          ],
        ]),
      ),
    );
  }
  const count = /^Write made-up data for an app[\s\S]*?\nWrite (\d+) records of/.exec(prompt)?.[1];
  if (!count) return undefined;
  const fields = json(/their format\):\n/) as { name: string; kind: string; oneOf?: string[] }[];
  return `Here you go:\n${JSON.stringify(
    Array.from({ length: Number(count) }, (_, n) =>
      Object.fromEntries(fields.map((f) => [f.name, f.kind === "number" ? 1000 + n : f.kind === "choice" ? f.oneOf?.[0] : `Written ${f.name} ${n + 1}`])),
    ),
  )}`;
}
