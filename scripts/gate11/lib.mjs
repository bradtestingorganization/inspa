// Gate 11 (#513): the pure half of the 50-prompt on-system test. Reading and checking prompts.json, the prompt each
// arm sends, one row per prompt from the two landed steps, the two arms' rates, the verdict against the threshold,
// and the Markdown report. run.mjs does the running; everything here is tested on its own (lib.test.mjs).

/** What every number is, until a real agent runs the set (the founder's call: a key and its cost). */
export const LABEL = "fake agent: harness check, not the gate 11 rate";

/** The check pass's looks: the ones a run here uses, and the ones that are later parts of #444. */
export const LOOKS = {
  ran: ["off-token", "contrast"],
  notYet: [
    { look: "render (overflow, clipping, console errors, layout shift)", why: "the CheckRenderer hook, wired by the daemon in a later part of #444" },
    { look: "critics", why: "#455" },
  ],
};

export const ARMS = ["off", "on"];
export const AGENTS = ["fake", "fake:stubborn"];
const KINDS = ["colour", "spacing", "type", "radius", "component", "copy"];
const ELEMENT_RE = /^[\w./-]+\.(tsx|jsx|ts|js):\d+:\d+$/;

/** Throws with every problem in the set, one per line; returns the config when it is good. */
export function validatePrompts(cfg) {
  const errors = [];
  if (!cfg || typeof cfg !== "object") throw new Error("prompts.json: not an object");
  if (cfg.schemaVersion !== 1) errors.push(`schemaVersion must be 1 (got ${JSON.stringify(cfg.schemaVersion)})`);
  if (typeof cfg.app !== "string" || !cfg.app) errors.push("app: the project folder, relative to the repo root");
  if (typeof cfg.threshold !== "number" || !(cfg.threshold > 0 && cfg.threshold <= 1)) errors.push("threshold: a share between 0 and 1");
  if (!Array.isArray(cfg.prompts) || cfg.prompts.length === 0) errors.push("prompts: a non-empty list");
  const seen = new Set();
  for (const [i, p] of (Array.isArray(cfg.prompts) ? cfg.prompts : []).entries()) {
    const at = `prompts[${i}]${p?.id ? ` (${p.id})` : ""}`;
    if (!p || typeof p !== "object") {
      errors.push(`${at}: not an object`);
      continue;
    }
    if (typeof p.id !== "string" || !/^[a-z0-9][a-zA-Z0-9-]*$/.test(p.id)) errors.push(`${at}: id must be letters, digits and dashes`);
    else if (seen.has(p.id)) errors.push(`${at}: id is used twice`);
    else seen.add(p.id);
    if (!KINDS.includes(p.kind)) errors.push(`${at}: kind must be one of ${KINDS.join(", ")}`);
    if (typeof p.why !== "string" || !p.why.trim()) errors.push(`${at}: why it is here`);
    if (typeof p.prompt !== "string" || !p.prompt.trim()) errors.push(`${at}: prompt`);
    if (!AGENTS.includes(p.agent)) errors.push(`${at}: agent must be ${AGENTS.join(" or ")}`);
    const t = p.target;
    if (!t || typeof t.element !== "string" || !ELEMENT_RE.test(t.element)) errors.push(`${at}: target.element must be file:line:column`);
    else if (t.file !== t.element.replace(/:\d+:\d+$/, "")) errors.push(`${at}: target.file must be the element's file`);
  }
  if (errors.length) throw new Error(`prompts.json:\n${errors.join("\n")}`);
  return cfg;
}

/** The prompts to run: all, or the one `--only` names (unknown: an error naming the ids there are). */
export function selectPrompts(cfg, only) {
  if (!only) return cfg.prompts;
  const p = cfg.prompts.find((x) => x.id === only);
  if (!p) throw new Error(`--only: no prompt "${only}" in prompts.json`);
  return [p];
}

/** What the fake agent is sent: the prompt, plus its behaviour's hint (`fake:stubborn` ignores the findings). */
export function promptText(p, stubbornHint = "fake:stubborn") {
  return p.agent === "fake:stubborn" ? `${p.prompt.split("\n")[0]} ${stubbornHint}\n${p.prompt.split("\n").slice(1).join("\n")}`.trimEnd() : p.prompt;
}

/** runEdit's options for an arm: off looks and scores but never sends the agent back; on is the check pass. */
export function checkPassFor(arm) {
  if (arm === "off") return { retry: false };
  if (arm === "on") return true;
  throw new Error(`unknown arm ${arm}`);
}

/**
 * One arm of one prompt, from runEdit's terminal event: did a step land, its check, and its score.
 * `ok` false is a run that did not finish (an error event, or a step with no check): it counts as not on-system.
 */
export function armResult(event) {
  if (!event || event.type !== "done")
    return {
      ok: false,
      error: String(event?.error ?? event?.message ?? "no result").split("\n")[0],
      landed: false,
      marked: true,
      retried: false,
      score: null,
      blocking: [],
    };
  const check = event.check;
  if (!check) return { ok: false, error: "the step has no check result", landed: true, marked: true, retried: false, score: null, blocking: [] };
  const blocking = check.result.findings.filter((f) => f.blocking).map((f) => f.kind);
  return { ok: true, error: null, landed: true, marked: !!check.marked, retried: !!check.retried, score: check.result.score, blocking };
}

/** A share as a percentage, or a dash when there is nothing to share. */
export const pct = (share) => (share === undefined || share === null ? "-" : `${Math.round(share * 1000) / 10}%`);

/** Adds the counts of scores (never averages their shares), as core's `sumOnSystem` does. */
export function sumScores(scores) {
  let tokens = 0;
  let components = 0;
  let raw = 0;
  for (const s of scores) {
    if (!s) continue;
    tokens += s.tokens;
    components += s.components;
    raw += s.raw;
  }
  const all = tokens + components + raw;
  return { tokens, components, raw, ...(all ? { share: Math.round(((tokens + components) / all) * 1000) / 1000 } : {}) };
}

/**
 * The summary of a run: per arm, `onSystemRate` (the share of runs whose landed step has no blocking finding) and
 * the summed on-system score; and the verdict: the check-on rate at or above the threshold. `rows` are
 * `{ id, kind, agent, why, off, on }` with `off` / `on` from {@link armResult}.
 */
export function summarize(rows, { threshold, only = null } = {}) {
  const arm = (name) => {
    const results = rows.map((r) => r[name]);
    const clean = results.filter((r) => r.ok && !r.marked).length;
    return {
      runs: results.length,
      clean,
      marked: results.filter((r) => r.marked).length,
      retried: results.filter((r) => r.retried).length,
      failed: results.filter((r) => !r.ok).length,
      onSystemRate: results.length ? Math.round((clean / results.length) * 1000) / 1000 : 0,
      onSystem: sumScores(results.map((r) => r.score)),
    };
  };
  const off = arm("off");
  const on = arm("on");
  return {
    label: LABEL,
    looks: LOOKS,
    threshold,
    only,
    prompts: rows.length,
    arms: { off, on },
    pass: on.runs > 0 && on.onSystemRate >= threshold,
    rows,
  };
}

const cell = (s) => String(s).replaceAll("|", "\\|").replaceAll("\n", " ");
const armCell = (r) => (r.ok ? `${pct(r.score?.share)}${r.marked ? " (marked)" : ""}` : `failed: ${cell(r.error)}`);

/** The Markdown report: the label, the looks, both rates, the verdict and one row per prompt. */
export function renderReport(summary) {
  const { off, on } = summary.arms;
  const rows = summary.rows.map(
    (r, i) =>
      `| ${i + 1} | \`${r.id}\` | ${r.kind} | ${r.agent} | ${armCell(r.off)} | ${armCell(r.on)} | ${r.on.retried ? "yes" : "no"} | ${r.on.marked ? "yes" : "no"} |`,
  );
  return [
    `## Gate 11: on-system test on Ledgerly (${LABEL})`,
    "",
    `> Every number below is a ${LABEL}. The fake agent writes the values it is told to, so this checks the harness and the check pass, not how often a real agent stays on the system.`,
    "",
    `Looks that ran: ${summary.looks.ran.join(", ")}. Not yet: ${summary.looks.notYet.map((l) => `${l.look} (${l.why})`).join("; ")}.`,
    "",
    "| Arm | On-system rate | Summed on-system share | Marked | Retried | Did not finish |",
    "| --- | --- | --- | --- | --- | --- |",
    `| Check pass off | **${pct(off.onSystemRate)}** (${off.clean}/${off.runs}) | ${pct(off.onSystem.share)} (${off.onSystem.tokens + off.onSystem.components} on, ${off.onSystem.raw} raw) | ${off.marked} | ${off.retried} | ${off.failed} |`,
    `| Check pass on | **${pct(on.onSystemRate)}** (${on.clean}/${on.runs}) | ${pct(on.onSystem.share)} (${on.onSystem.tokens + on.onSystem.components} on, ${on.onSystem.raw} raw) | ${on.marked} | ${on.retried} | ${on.failed} |`,
    "",
    `Verdict: ${summary.pass ? "**pass**" : "**fail**"}: the check-on rate ${pct(on.onSystemRate)} is ${summary.pass ? "at or above" : "below"} the threshold ${pct(summary.threshold)}.${summary.only ? ` One prompt only (--only ${summary.only}).` : ""}`,
    "",
    "Check pass off is `checkPass: { retry: false }`: the step is looked at and scored the same way, but never sent back. On is `checkPass: true`: one retry with the findings.",
    "",
    "On-system rate: the share of runs whose landed step has no blocking finding. Summed share: tokens and components over every value the steps added, counts added up across steps (never shares averaged).",
    "",
    "| # | Prompt | Kind | Agent | Off: share | On: share | Retried (on) | Marked (on) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}
