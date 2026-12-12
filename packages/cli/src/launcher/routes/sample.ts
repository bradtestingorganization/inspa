/**
 * Try it on a sample app (ON-5, #1640): the server half of the launcher home's sample row
 * (packages/ui/src/launcher/screens/sample, #1393).
 *
 *   GET  /api/launcher/sample → { sample: { name: "Ledgerly" } }, or { sample: null } when no template is on this computer
 *   POST /api/launcher/sample → { path, name }: the person's copy in the projects folder, made on the first call and
 *                               the same folder after that (../sample.ts). The page then opens `path` like any folder,
 *                               and the install step installs its packages.
 * Refusals are `{ error }` in plain words (OpenError).
 */
import { projectsRoot } from "../clone.js";
import { ensureSampleCopy, findSample } from "../sample.js";
import type { LauncherRoute } from "../server.js";
import { OpenError } from "../session.js";

export const routes: LauncherRoute[] = [
  {
    method: "GET",
    path: "/api/launcher/sample",
    handle() {
      const sample = findSample();
      return { body: { sample: sample ? { name: sample.name } : null } };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/sample",
    handle({ launcher }) {
      const sample = findSample();
      if (!sample)
        throw new OpenError(404, "There is no sample app on this computer.");
      try {
        const copy = ensureSampleCopy(
          sample,
          projectsRoot(),
          `^${launcher.version}`,
        );
        return { body: { path: copy.path, name: copy.name } };
      } catch (err) {
        throw new OpenError(
          500,
          `Inspa couldn't make a copy of the sample app in ${projectsRoot()}: ${(err as Error).message.split("\n")[0]}`,
        );
      }
    },
  },
];
