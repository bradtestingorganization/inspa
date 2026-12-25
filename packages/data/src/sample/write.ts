/**
 * Sample data written by the person's AI: what it is asked for one thing at a time (customers, then invoices), and what
 * is kept of its answer. `engine.ts` still works out everything that has to agree (ids, links, totals, emails), so the
 * AI only writes the words and numbers a person reads, and a wrong or missing one falls back to the made-up value.
 */
import type { Shape } from "../shape.js";
import { fixtureStem, matchEnd, parseFixtureName } from "../codec.js";
import { isLoose, shapeOfValue } from "./store.js";
import type { SampleModel, SampleState, SampleTable } from "./engine.js";

/** Longest list asked for: more rows than this keep the built-in words. */
const ROWS = 24;
const MAX_TEXT = 2000;

/** The state a page's address asks for (`empty`, `is-status-overdue`), as a request to the engine says it. */
export function sampleAsk(state: string | null | undefined): { state: SampleState; look?: string } {
  if (state === "empty" || state === "few" || state === "lots") return { state };
  return state?.startsWith("is-") ? { state: "normal", look: state.slice(3) } : { state: "normal" };
}

/**
 * What the app asks for (`GET api.customers`) without its code saying what comes back.
 * @param asked the addresses its pages did ask for (`/api/customers/:id`): of those, also what is only half described
 */
export function unknownRequests(m: SampleModel, asked: readonly string[] = []): string[] {
  const read = m.shapes.flatMap((s) => {
    const key = parseFixtureName(s.key);
    return key && !(key.kind === "rest" && /^(?:POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(key.method)) ? [{ ...s, parsed: key }] : [];
  });
  const out = new Set<string>();
  const seen: string[] = [];
  for (const said of asked) {
    // Asked with nothing to ask for, or of a service whose answers are known.
    if (/\/(?:undefined|null|NaN)(?:\/|$)|\/(?:rest|auth)\/v1\//.test(said)) continue;
    const at = said.replace(/:([\w-]+)/g, "[$1]").replace(/\/(?:\d+|[\da-f]{24}|[\da-f]{8}-[\da-f-]{27})(?=\/|$)/gi, "/[id]");
    seen.push(at);
    const best = read
      .flatMap((s) => (s.parsed.kind === "rest" ? [{ s, fit: matchEnd(s.parsed.path, at)?.score ?? 0 }] : []))
      .filter((x) => x.fit)
      .sort((a, b) => b.fit - a.fit)[0];
    const key = fixtureStem({ kind: "rest", method: "GET", path: at });
    if (!m.learned?.[key] && (!best || isLoose(best.s.shape))) out.add(key);
  }
  for (const s of read) {
    const { parsed } = s;
    if (s.shape.type === "any" && !m.learned?.[s.key] && !(parsed.kind === "rest" && seen.some((at) => matchEnd(parsed.path, at)))) out.add(s.key);
  }
  return [...out];
}

/** Asks the AI to read what those requests answer out of the code that uses the answers. */
export function sampleReadingPrompt(keys: readonly string[]): string {
  const calls = keys.map((key) => {
    const k = parseFixtureName(key);
    return { key, request: k?.kind === "rest" ? `${k.method} ${k.path}` : key };
  });
  return `This app asks a backend that does not exist yet for data. Find the code that makes each of these requests, follow where its answer goes (the store, the selectors, the pages and every component they hand it to), and work out what the answer has to look like for the pages to draw. If the backend's code is in this repository, read there what it answers.

${JSON.stringify(calls, null, 1)}

Give one example answer for each: every field the code reads, with its exact name and a value of the right kind, in the wrapper the code expects, as deep as the code goes into it: a missing one breaks the page. It is the answer when all is well: everything is set up and connected, nothing failed, and there is something to show. A list has 2 records; a list of settings, each with a key and a value, has every key the code looks up. A record has the name for its id that the code uses. Dates are ISO text. Do not change any file.

Answer with only a JSON object from \`key\` to its example answer, and nothing around it.`;
}

/** `{ settingKey: "currency", settingValue: "USD" }`: the code looks for it by its key, so it is kept word for word. */
const isSetting = (v: unknown): v is Record<string, unknown> => {
  const names = v && typeof v === "object" ? Object.keys(v) : [];
  return names.some((k) => /(?:^|_)key$|[a-z]Key$/.test(k)) && names.some((k) => /(?:^|_)value$|[a-z]Value$/.test(k));
};
const fixed = (x: unknown): Shape => (/^(?:string|number|boolean)$/.test(typeof x) ? { type: "enum", values: [x as string] } : shapeOfValue(x));
const mapped = (v: object, to: (x: unknown) => Shape) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, to(x)]));

/** A yes or no about the app itself (`{ installed: true }`), not about a record, stays what the AI said: a page may stop at the other one. */
function settled(v: unknown, s: Shape): Shape {
  if (Array.isArray(v) && v.length && v.every((x) => isSetting(x)))
    return { type: "array", items: { type: "union", of: v.map((x) => ({ type: "object", props: mapped(x, fixed), required: Object.keys(x) })) } };
  if (s.type !== "object" || !v || typeof v !== "object") return s;
  const record = Object.keys(v).some((k) => /^_?id$|^(?:slug|name|title|username|email)$/i.test(k));
  return {
    ...s,
    props: Object.fromEntries(
      Object.entries(s.props).map(([k, p]) => {
        const x = (v as Record<string, unknown>)[k];
        return [k, typeof x === "boolean" && !record ? { type: "enum", values: [x] } : settled(x, p)];
      }),
    ),
  };
}

/** The shapes in the AI's answer to {@link sampleReadingPrompt}. */
export function takeRead(keys: readonly string[], answer: string): Record<string, Shape> {
  let got: unknown;
  // Some explain themselves first, and code they quote has braces too.
  for (const from of [answer.indexOf("{"), answer.search(/\{\s*"[A-Z]+ /)])
    try {
      got ??= JSON.parse(answer.slice(from, answer.lastIndexOf("}") + 1));
    } catch {
      // Not from here.
    }
  if (!got || typeof got !== "object") return {};
  return Object.fromEntries(
    Object.entries(got)
      .filter(([k, v]) => keys.includes(k) && v !== null && typeof v === "object")
      .map(([k, v]) => [k, settled(v, shapeOfValue(v))]),
  );
}

/** The fields worth asking for: an email follows from the name, so the engine keeps it right. */
const asked = (t: SampleTable) => t.fields.filter((f) => !/email|slug|username|handle/i.test(f.name));

export function sampleWritingPrompt(t: SampleTable, o: { app: string; about?: string | undefined; others: readonly string[]; today: string }): string {
  const rows = t.rows.slice(0, ROWS);
  const fields = asked(t).map((f) => ({
    name: f.name,
    kind: f.kind,
    ...(f.choices ? { oneOf: f.choices } : {}),
    now: rows.slice(0, 3).map((r) => r.values[f.name]),
  }));
  return `Write made-up data for an app that has no backend yet, so its designer can see its pages full.

The app:
${o.app || "(nothing is written about it; look at its code)"}
${o.about ? `\nWhat the designer wants the data to be about: ${o.about}\n` : ""}
Write ${rows.length} records of "${t.id}".${o.others.length ? ` The app also has: ${o.others.join(", ")}.` : ""} Today is ${o.today}.

Fields (\`now\` shows the placeholder values and their format):
${JSON.stringify(fields, null, 1)}

Rules:
- Make them fit this app and each other, varied the way real records are: short and long names, small and large amounts, different dates.
- Keep each field's format. A field with \`oneOf\` takes one of those words exactly.
- Invented people and companies only. No real person's details, no phone numbers or addresses that could be real.
- Do not change any file. You may read a file or two if you need to know what the app is.

Answer with only a JSON array of ${rows.length} objects with these fields, and nothing around it.`;
}

/** The records in the AI's answer that fit the table, by the engine's keys (`customer/3`). Null when there are none. */
export function takeWritten(t: SampleTable, answer: string): NonNullable<SampleModel["written"]> | null {
  const from = answer.indexOf("[");
  const to = answer.lastIndexOf("]");
  let list: unknown;
  try {
    list = JSON.parse(answer.slice(from, to + 1));
  } catch {
    return null;
  }
  if (from < 0 || !Array.isArray(list)) return null;
  const out: NonNullable<SampleModel["written"]> = {};
  for (const [n, row] of t.rows.slice(0, ROWS).entries()) {
    const got: unknown = list[n];
    if (!got || typeof got !== "object") continue;
    const values = Object.fromEntries(
      asked(t).flatMap((f) => {
        const v = (got as Record<string, unknown>)[f.name];
        const fits =
          f.kind === "number"
            ? typeof v === "number" && Number.isFinite(v)
            : typeof v === "string" && v.trim() !== "" && v.length <= MAX_TEXT && (f.kind !== "choice" || !!f.choices?.includes(v));
        // A date the app can't read would break its page.
        const was = row.values[f.name];
        const dated = typeof was === "string" && /^\d{4}-\d\d-\d\d/.test(was);
        return fits && !(dated && !(/^\d{4}-\d\d-\d\d/.test(String(v)) && Number.isFinite(Date.parse(String(v))))) ? [[f.name, v] as const] : [];
      }),
    );
    if (Object.keys(values).length) out[`${t.id}/${row.i}`] = values;
  }
  return Object.keys(out).length ? out : null;
}
