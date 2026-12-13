/**
 * What Inspa says about a project's stack when it opens (#1532, master doc › PM-Specs-ON: ON-2): one sentence derived
 * from the support matrix (./doctor-support.ts), so the CLI's start line, the launcher's open answer and `inspa doctor`
 * never disagree. Nothing is said for a stack the matrix calls supported.
 *
 * The mode is the one the project runs in: plugin mode when its package.json lists an Inspa build plugin, else
 * zero-config. A React 19.0 app in zero-config mode also gets the fix: update React, or the `inspa init` diff that adds
 * the build plugin (planInit; read only, nothing is written).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { detectProject, nodeDetectFs, type DetectedProject } from "./detect/index.js";
import { installedVersion } from "./doctor-project.js";
import { describeSupport, findSupport, supportLabel, supportVariant, UNTESTED, type ModeSupport } from "./doctor-support.js";
import { planInit, renderInitPlan } from "./init-plan.js";
import { nodeWorkspaceFs } from "./workspace/index.js";

export interface OpenNote {
  /** One sentence: the stack, the mode and the matrix's verdict for it. */
  text: string;
  /** What fixes it, when something does (React 19.0 without the plugin). */
  fix?: string;
  /** The `inspa init` diff the fix refers to, when init has a change to make: the change only, no git words (#1866). */
  init?: string;
}

const PLUGINS = ["@inspa/next", "@inspa/vite-plugin"];

/** True when the project's package.json lists an Inspa build plugin. */
function hasPlugin(dir: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    return PLUGINS.some((p) => pkg.dependencies?.[p] !== undefined || pkg.devDependencies?.[p] !== undefined);
  } catch {
    return false;
  }
}

/** The matrix's verdict for a project in one mode, as one sentence; null when it is supported (or the framework is unknown). */
export function supportSentence(project: Pick<DetectedProject, "framework" | "vite" | "next">, react: string | null, plugin: boolean): string | null {
  if (project.framework === "unknown" || !react) return null;
  const row = findSupport(project.framework, supportVariant(project), react);
  const mode: ModeSupport = (plugin ? row?.plugin : row?.zeroConfig) ?? UNTESTED;
  if (mode.status === "supported") return null;
  const label = supportLabel(project.framework, supportVariant(project));
  return `${label}, React ${react}, ${plugin ? "with the Inspa build plugin" : "without a build plugin"}: ${describeSupport(mode)}.`;
}

/** True for a React version the matrix's 19.0 rows cover. */
const isReact190 = (react: string) => react === "19.0" || react.startsWith("19.0.");

/** The note for the project in `root`, or null when there is nothing to say. Reads only. */
export function openNote(root: string): OpenNote | null {
  const project = detectProject(root, nodeDetectFs);
  if (project.framework === "unknown") return null;
  const react = installedVersion(nodeWorkspaceFs, project.dir, "react") ?? (project.reactMajor !== null ? String(project.reactMajor) : null);
  const plugin = hasPlugin(project.dir);
  const text = supportSentence(project, react, plugin);
  if (!text) return null;
  if (plugin || !react || !isReact190(react)) return { text };
  const fix = "Update React to 19.1 or later, or add the Inspa build plugin with `inspa init`";
  let init = "";
  try {
    // The change only: no note about the file's git state (#1866), since a designer reads this in the launcher.
    init = renderInitPlan(planInit(project.dir), false, { git: false });
  } catch {
    // No plan (no config file init can edit): the fix still names init, which says what to do by hand.
  }
  return init ? { text, fix: `${fix}, which makes this change:`, init } : { text, fix: `${fix}.` };
}

/** The note as the CLI prints it: the sentence, the fix and the diff, each on its own lines. */
export function renderOpenNote(note: OpenNote): string {
  return [note.text, ...(note.fix ? [note.fix] : []), ...(note.init ? [note.init.trimEnd()] : [])].join("\n") + "\n";
}
