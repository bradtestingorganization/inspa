/**
 * Try it on a sample app (ON-5, #1640): the launcher home's "Open Ledgerly" row (packages/ui/src/launcher/screens/
 * sample, #1393) asks these.
 *
 * - `GET /api/launcher/sample` → `{ sample: { name: "Ledgerly" } }` when a sample template is on this computer (the
 *   desktop bundle's, or examples/ledgerly in a repo build), else `{ sample: null }`, and the row stays hidden.
 * - `POST /api/launcher/sample` (no body) → `{ path, name }`: the person's own copy in the projects folder, made on
 *   the first call and the same folder every time after while it exists (../sample.ts). The page then opens `path`
 *   like any folder: the install step installs its packages, with progress. Refusals are `{ error }` in plain words.
 */
import { projectsRoot } from "../clone.js";
import { ensureSampleCopy, findSample } from "../sample.js";
import type { LauncherContext, LauncherRoute } from "../server.js";
import { OpenError } from "../session.js";

/** Tests point the repo's template elsewhere (`null`: none) with `launcher.state.set(SAMPLE_REPO_KEY, dir)`. */
export const SAMPLE_REPO_KEY = "sample.repo";

const sampleFor = (launcher: LauncherContext) =>
  findSample(launcher.state.has(SAMPLE_REPO_KEY) ? { repo: launcher.state.get(SAMPLE_REPO_KEY) as string | null } : {});

export const routes: LauncherRoute[] = [
  {
    method: "GET",
    path: "/api/launcher/sample",
    handle({ launcher }) {
      const sample = sampleFor(launcher);
      return { body: { sample: sample ? { name: sample.name } : null } };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/sample",
    handle({ launcher }) {
      const sample = sampleFor(launcher);
      if (!sample) throw new OpenError(404, "There is no sample app on this computer. Open a folder of your own instead.");
      const root = projectsRoot();
      try {
        const copy = ensureSampleCopy(sample, root, `^${launcher.version}`);
        return { body: { path: copy.path, name: copy.name } };
      } catch (e) {
        const why = e instanceof Error && e.message ? ` (${e.message.split("\n")[0]})` : "";
        throw new OpenError(500, `Inspa couldn't make your copy of ${sample.name} in ${root}${why}. Check that you can write to that folder, then try again.`);
      }
    },
  },
];
