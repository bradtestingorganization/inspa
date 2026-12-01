/**
 * Start from zero (Ink v8, ui-revamp §12.13): `POST /api/launcher/new {name, prompt?, kit?}` (kit: `kit`, `shell` or `blank`) writes a new React + Vite
 * project from the built-in starter (../starter.ts) into the projects folder, commits it, and answers
 * `{ path, name, slug, prompt }`. The launcher page then opens it like any folder (the install step installs its
 * dependencies) and the editor asks the agent for the first screen from `prompt`.
 *
 * `kit: "html"` (the HTML/CSS workflow docs page) writes an HTML/CSS project instead: pages, `styles/tokens.css` and
 * `components/` partials from product/templates/html-css, with no build step. Inspa serves it itself.
 */
import path from "node:path";
import { projectsRoot } from "../clone.js";
import type { LauncherRoute } from "../server.js";
import { OpenError } from "../session.js";
import { createProject, isStarterKit } from "../starter.js";
import { createStaticProject } from "../../static/project.js";

export const routes: LauncherRoute[] = [
  {
    method: "POST",
    path: "/api/launcher/new",
    async handle({ json, launcher }) {
      const body = (await json()) as { name?: unknown; prompt?: unknown; kit?: unknown; location?: unknown } | null;
      // Where to save it: a folder the person chose (absolute); none is the projects folder.
      const location = typeof body?.location === "string" ? body.location.trim() : "";
      if (location && !path.isAbsolute(location)) throw new OpenError(400, "Choose a full folder path to save the project in.");
      const root = location ? path.resolve(location) : projectsRoot();
      const prompt = typeof body?.prompt === "string" ? body.prompt.trim().slice(0, 4000) : "";
      const name =
        typeof body?.name === "string" && body.name.trim()
          ? body.name.trim().slice(0, 80)
          : prompt
              .split(/[.,:;\n]/)[0]!
              .trim()
              .slice(0, 80);
      if (!name) throw new OpenError(400, 'Send what you are making as {"name": "…", "prompt": "…"}.');
      if (body?.kit === "html") return { body: { ...createStaticProject(root, name), prompt, kind: "html" } };
      const made = createProject(root, name, `^${launcher.version}`, isStarterKit(body?.kit) ? body.kit : "kit");
      return { body: { ...made, prompt } };
    },
  },
];
