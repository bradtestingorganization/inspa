/**
 * After an edit, how does the frame come to show it? (#851, P0-1 part 2, item 1)
 *
 *   const how = frameUpdatesFor({ url, how: connected.how, project, hasNodeModules });
 *   how?.via        // "redeploy" | "local"; undefined when the app is a dev server (it hot-reloads as usual)
 *   how?.message    // one sentence for the log and the editor, with no git words (Decisions › No git words)
 *
 * `inspa --url https://…` in a repo clone fronts a deployed preview or staging build. Edits are written to the clone,
 * but the preview is a build: it does not hot-reload, so the frame keeps showing the deployed page until the preview is
 * deployed again. While it shows that older build the overlay drops the location of every element of an edited file
 * (the version check, /__inspa/rev), so no second edit can land on the wrong lines.
 *
 * - `redeploy`: the clone cannot run a dev server here (the framework is not recognised, it has no dev script, or its
 *   packages are not installed). The frame shows edits after the preview is deployed again.
 * - `local`: the clone could run its own dev server (`command`). The frame still fronts the preview in this run; to see
 *   edits at once, open the folder without the preview URL (the dev server's API calls then go through the fixtures,
 *   #242), or start it from this run with `POST /api/frame-updates/local` (./local-frame.ts): it runs behind its own
 *   proxy beside the preview's, and `local.url` names it.
 *
 * Only an `https:` URL given with `--url` counts as a deployed preview: a local dev server is `http:` (and one that is
 * found or started is never a preview). Loopback hosts are not excluded: a staging build served on this machine over
 * https behaves the same way.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DetectedProject } from "../detect/index.js";
import { devCommand } from "./start.js";

export type FrameUpdates =
  | { via: "redeploy"; preview: string; message: string }
  /** `local.url`: the clone's dev server, once started with `POST /api/frame-updates/local` (./local-frame.ts). */
  | { via: "local"; preview: string; command: string; message: string; local?: { url: string } };

export interface FrameUpdatesInput {
  /** The app's address as connected (`--url`, found or started). */
  url: string;
  how: "url" | "attached" | "started";
  /** `detectProject` of the clone. */
  project: Pick<DetectedProject, "framework" | "devScript" | "packageManager">;
  /** Whether the clone's packages are installed (a node_modules folder in it or a folder above it). */
  hasNodeModules: boolean;
}

/** True when the app is a deployed preview or staging build: an `https:` address given with `--url`. */
export function isDeployedPreview(url: string, how: FrameUpdatesInput["how"]): boolean {
  if (how !== "url") return false;
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

/** How the frame shows an edit; undefined when the app is a dev server, which hot-reloads. */
export function frameUpdatesFor(input: FrameUpdatesInput): FrameUpdates | undefined {
  if (!isDeployedPreview(input.url, input.how)) return undefined;
  const preview = input.url.replace(/\/$/, "");
  const { project } = input;
  const canStart = project.framework !== "unknown" && project.devScript !== null && input.hasNodeModules;
  if (canStart) {
    const { command, args } = devCommand(project.packageManager, project.devScript!.name);
    const line = [command, ...args].join(" ");
    return {
      via: "local",
      preview,
      command: line,
      message:
        `Edits are saved to this folder. The frame shows ${preview}, which updates after the preview is deployed again. ` +
        `This folder can also run its own dev server (${line}): open it without the preview URL to see edits at once.`,
    };
  }
  const why =
    project.framework === "unknown" ? "its app type isn't recognised" : project.devScript === null ? "it has no dev script" : "its packages aren't installed";
  return {
    via: "redeploy",
    preview,
    message: `Edits are saved to this folder. The frame shows ${preview}, which updates after the preview is deployed again (no local dev server: ${why}).`,
  };
}

/** Whether `dir` or a folder above it, up to its repo's root, has a node_modules folder (a workspace installs at the top). */
export function hasNodeModules(dir: string, exists: (path: string) => boolean = existsSync): boolean {
  for (let at = dir; ; at = dirname(at)) {
    if (exists(join(at, "node_modules"))) return true;
    if (exists(join(at, ".git")) || dirname(at) === at) return false;
  }
}
