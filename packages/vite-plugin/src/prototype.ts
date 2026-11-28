/**
 * Prototype screens (#332): new pages the designer asks for, written by the agent as
 * React modules under `.inspa/prototypes/<slug>.tsx` that import the app's own
 * components and tokens. They stay out of the app's source tree until handoff.
 *
 * The plugin serves each one at the hidden dev-only page `/__inspa/proto/<slug>`,
 * rendered by the app's own Vite dev server: the module goes through the same
 * transforms as app code (stamping, so the overlay can select and edit it, and React
 * refresh, so it hot-reloads), the app's global CSS is loaded, and the page is
 * wrapped in `componentHarness.wrapper` (the app's providers) when one is set.
 *
 * Never part of a build: the page is wired up in `configureServer` and the module
 * only resolves on the dev server (see index.ts).
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { IMPORT_REACT, importBare, importModOrEmpty, importWrapperOrNone, moduleCode } from "./codegen.js";

/** Folder (root-relative) the prototype modules live in. */
export const PROTOTYPES_DIR = ".inspa/prototypes";
/** The prototype page: `/__inspa/proto/<slug>`. */
export const PROTO_PATH = "/__inspa/proto";
/** Module the prototype page loads (`?slug=…`). */
export const PROTO_MODULE = "/@inspa/proto";

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** A slug is lowercase letters, digits and inner dashes (at most 64 chars), so it is a safe file name and URL segment. */
export function isPrototypeSlug(slug: string | null | undefined): slug is string {
  return typeof slug === "string" && SLUG.test(slug);
}

/** `"Empty-state onboarding: invoices!"` → `"empty-state-onboarding-invoices"`. */
export function prototypeSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
}

/** Root-relative file of a prototype (whether or not it exists yet). */
export function prototypeFile(slug: string): string {
  return `${PROTOTYPES_DIR}/${slug}.tsx`;
}

/** Slugs of the prototypes in the project, sorted. */
export function listPrototypes(root: string): string[] {
  let names: string[];
  try {
    names = readdirSync(path.join(root, PROTOTYPES_DIR));
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith(".tsx"))
    .map((n) => n.slice(0, -4))
    .filter(isPrototypeSlug)
    .sort();
}

/** The slug in `/__inspa/proto/<slug>` (or `/__inspa/proto/<slug>/`), or null for any other path. */
export function prototypeSlugFromPath(pathname: string): string | null {
  if (!pathname.startsWith(`${PROTO_PATH}/`)) return null;
  const rest = pathname.slice(PROTO_PATH.length + 1).replace(/\/$/, "");
  return rest;
}

export function prototypeExists(root: string, slug: string): boolean {
  return isPrototypeSlug(slug) && existsSync(path.join(root, prototypeFile(slug)));
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The prototype page's HTML (the overlay client is injected by `transformIndexHtml`). */
export function prototypeHtml(slug: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="inspa-prototype" content="${escapeHtml(slug)}" />
    <title>${escapeHtml(slug)} · Inspa prototype</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="${escapeHtml(`${PROTO_MODULE}?slug=${encodeURIComponent(slug)}`)}"></script>
  </body>
</html>
`;
}

export interface PrototypeModuleInfo {
  slug: string;
  /** Root-relative file of the prototype, or undefined when it doesn't exist. */
  file?: string;
  /** Root-relative stylesheets (the app's global CSS). */
  styles: string[];
  /** Root-relative module whose default export wraps the page in the app's providers. */
  wrapper?: string;
}

/** The module that mounts the prototype's default export into `#root`, inside the wrapper. */
export function prototypeModuleSource(info: PrototypeModuleInfo): string {
  const head = [
    IMPORT_REACT,
    ...info.styles.map((s) => importBare(`/${s}`)),
    importModOrEmpty(info.file && `/${info.file}`),
    importWrapperOrNone(info.wrapper && `/${info.wrapper}`),
  ];
  const missing = info.file
    ? `${info.file} has no default export. Export the page component as default.`
    : `No prototype named "${info.slug}" in ${PROTOTYPES_DIR}.`;
  // `React`, `createRoot`, `Mod` and `Wrapper` come from the lines above (see codegen.ts).
  const body = moduleCode`
    const h = React.createElement;
    const SLUG = ${JSON.stringify(info.slug)};
    const Page = Mod.default;
    const errText = (e) => (e && e.message) || String(e);
    class Boundary extends React.Component {
      constructor(p) { super(p); this.state = { error: null }; }
      static getDerivedStateFromError(error) { return { error }; }
      render() { return this.state.error ? h("p", { role: "alert", "data-testid": "prototype-error" }, "Prototype " + SLUG + " failed to render: " + errText(this.state.error)) : this.props.children; }
    }
    const body = typeof Page === "function"
      ? h(Boundary, null, h(Wrapper, null, h(Page)))
      : h("p", { role: "alert", "data-testid": "prototype-missing" }, ${JSON.stringify(missing)});
    createRoot(document.getElementById("root")).render(body);
  `;
  return head.join("") + body;
}
