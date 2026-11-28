/**
 * Preview mode: stamp a production build (source locations, component names) and bundle the overlay.
 * Used by the Vite plugin and by `@inspa/next` (`@inspa/vite-plugin/preview-env`).
 *
 * Opt-in only. Inspa no longer hosts or reads previews of whole apps (https://inspa.app/docs/no-project-hosting.html), so preview mode no
 * longer turns itself on in a Vercel, Netlify or Render preview build (#1666 did that for Inspa Cloud; removed).
 * Review a change by opening its pull request locally: `npx inspa open <pull request url>`.
 *
 * Order, first match wins:
 *   1. The plugin option (`preview: true` / `preview: false`), written in the project's own config.
 *   2. `INSPA_PREVIEW` (or its pre-rename name, docs/rename.md): `1`/`true`/`yes`/`on` turns it on, `0`/`false`/`no`/`off` off.
 *   Otherwise off.
 *
 * This module is plain Node (no Vite import) so `@inspa/next` can use it.
 */
import { applyLegacyEnv } from "./legacy-env.js";

type Env = Record<string, string | undefined>;

export interface PreviewDecision {
  /** Preview mode on for this build. */
  on: boolean;
  /** Why, in words for the build log ("INSPA_PREVIEW=1"). Empty when nothing decided. */
  reason: string;
  /** How it was decided. */
  source: "option" | "env" | "none";
}

const ON = new Set(["1", "true", "yes", "on"]);
const OFF = new Set(["0", "false", "no", "off"]);

/** Decide whether this build is in preview mode. `option` is the plugin's `preview` option. */
export function previewDecision(env: Env = process.env, option?: boolean): PreviewDecision {
  if (option === true) return { on: true, reason: "preview: true in the Inspa plugin options", source: "option" };
  if (option === false) return { on: false, reason: "preview: false in the Inspa plugin options", source: "option" };
  applyLegacyEnv(env); // INSPA_PREVIEW, else the pre-rename name (#1641)
  const v = env.INSPA_PREVIEW?.trim().toLowerCase();
  if (v !== undefined && ON.has(v)) return { on: true, reason: `INSPA_PREVIEW=${env.INSPA_PREVIEW}`, source: "env" };
  if (v !== undefined && OFF.has(v)) return { on: false, reason: `INSPA_PREVIEW=${env.INSPA_PREVIEW}`, source: "env" };
  return { on: false, reason: "", source: "none" };
}

/**
 * The one build-log line for a build with preview mode on: everything the build adds (https://inspa.app/docs/security.html,
 * "Preview mode"), who can read it, and how to turn it off.
 */
export function previewLogLine(decision: PreviewDecision): string {
  const off = decision.source === "option" ? "set preview: false in the plugin options to turn it off" : "set INSPA_PREVIEW=0 to turn it off";
  return (
    `[inspa] Preview mode on: ${decision.reason}. ` +
    "This build ships each element's project-relative source file path with line and column, component names and " +
    `the Inspa overlay script to anyone who can open it (no source text); ${off}.`
  );
}
