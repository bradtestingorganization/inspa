#!/usr/bin/env node
/**
 * Triage for issues opened from inspa's issue forms (#1531, FB-3): adds the owning lane's label from the form's Area
 * field, or failing that its Framework field. Run by .github/workflows/triage-from-app.yml on `issues: opened`.
 *
 * The issue body is written by anyone, so it is only ever matched against fixed tables here: the only labels this
 * adds are the `lane:*` names in {@link LANES}. It reads the event from $GITHUB_EVENT_PATH and calls the REST API with
 * $GITHUB_TOKEN; no issue text reaches a shell.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const LANES = ["lane:engine", "lane:editor", "lane:kit", "lane:drafts", "lane:platform"];

/** The form's Area option → lane (docs/ownership.md). "Not sure" maps to nothing: product triages it. */
export const AREA_LANES = {
  "Canvas and editor": "lane:editor",
  "Agent and runs": "lane:engine",
  "Starting inspa or connecting to my app": "lane:engine",
  Drafts: "lane:drafts",
  "Design system and components": "lane:kit",
  "Install, update and the desktop app": "lane:platform",
};

/** Framework adapters (vite-plugin, next, the CLI's project detection) are the engine lane's. */
const FRAMEWORK_RE = /\b(next|vite|react|remix|astro|svelte|vue|nuxt|angular|solid|html)\b/i;

/** A submitted form's body as { label: value }: GitHub renders it `### <label>\n\n<value>`, `_No response_` when empty. */
export function parseFormBody(body) {
  const out = {};
  const parts = String(body ?? "")
    .split(/^### /m)
    .slice(1);
  for (const part of parts) {
    const nl = part.indexOf("\n");
    const label = (nl < 0 ? part : part.slice(0, nl)).trim();
    const value = (nl < 0 ? "" : part.slice(nl + 1)).trim();
    out[label] = value === "_No response_" ? "" : value;
  }
  return out;
}

/** The lane label for a submitted form's body, or null. */
export function laneFor(body) {
  const fields = parseFormBody(body);
  const area = AREA_LANES[fields.Area ?? ""];
  if (area) return area;
  const framework = fields.Framework ?? "";
  if (framework && !/^none/i.test(framework) && FRAMEWORK_RE.test(framework)) return "lane:engine";
  return null;
}

/** The labels to add to an issue event's issue (none unless it is labelled `from-app`). */
export function labelsToAdd(issue) {
  const have = new Set((issue?.labels ?? []).map((l) => (typeof l === "string" ? l : l?.name)));
  if (!have.has("from-app")) return [];
  if (LANES.some((l) => have.has(l))) return [];
  const lane = laneFor(issue?.body);
  return lane && LANES.includes(lane) ? [lane] : [];
}

async function main() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const labels = labelsToAdd(event.issue);
  if (!labels.length) return console.log("triage-from-app: no lane to add");
  const api = process.env.GITHUB_API_URL ?? "https://api.github.com";
  const res = await fetch(`${api}/repos/${process.env.GITHUB_REPOSITORY}/issues/${event.issue.number}/labels`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
    },
    body: JSON.stringify({ labels }),
  });
  if (!res.ok) throw new Error(`adding ${labels.join(", ")}: HTTP ${res.status}`);
  console.log(`triage-from-app: added ${labels.join(", ")}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
