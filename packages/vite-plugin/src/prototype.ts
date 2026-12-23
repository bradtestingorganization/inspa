/**
 * Prototype screens (#332): new pages the designer asks for, written by the agent as
 * React modules that import the app's own components and tokens. Each is a one-take draft
 * (#28) in the committed design workspace, `inspa/drafts/<slug>/A.tsx`; the app never
 * imports it, and a handoff leaves it out unless it is promoted to a page.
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
import { existsSync, readdirSync, type Dirent } from "node:fs";
import path from "node:path";
import { IMPORT_REACT, importBare, importModOrEmpty, importWrapperOrNone, moduleCode } from "./codegen.js";

/** The drafts folder (root-relative, #28): one folder per draft, `inspa/drafts/<name>/`. Same as @inspa/core's `DRAFTS_PATH`. */
export const DRAFTS_DIR = "inspa/drafts";
/** A prototype screen is a one-take draft: its code is the first take. Same as @inspa/core's `DRAFT_FIRST_TAKE`. */
export const PROTOTYPE_TAKE = "A.tsx";
/** The prototype page: `/__inspa/proto/<slug>`. */
export const PROTO_PATH = "/__inspa/proto";
/** Module the prototype page loads (`?slug=…`). */
export const PROTO_MODULE = "/@inspa/proto";

/** Draft folder names; @inspa/core's `isDraftName` (test/drafts-rules.test.ts pins the two together). */
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** A slug is lowercase letters, digits and inner dashes (at most 64 chars), so it is a safe folder name and URL segment. */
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

/** The first take's letter: take A is served at the plain `/__inspa/proto/<slug>`. */
export const FIRST_TAKE = "A";

/** A take letter (#138): one capital letter, A to Z. Same rule as @inspa/core's `isTakeLetter`. */
export function isPrototypeTake(take: string | null | undefined): take is string {
  return typeof take === "string" && /^[A-Z]$/.test(take);
}

/**
 * Root-relative file of a prototype's take, `inspa/drafts/<slug>/A.tsx` for take A (the default),
 * `B.tsx` for take B (#138, `?take=B`), whether or not it exists yet.
 */
export function prototypeFile(slug: string, take: string = FIRST_TAKE): string {
  return `${DRAFTS_DIR}/${slug}/${take}.tsx`;
}

/** A component proposal's sidecar, `<Name>.json` (./proposal.ts): a draft folder that has one is a proposal, not a screen. */
const SIDECAR = /^[A-Z][A-Za-z0-9]*\.json$/;

/** Slugs of the prototype screens in the project (draft folders with an `A.tsx` and no proposal sidecar), sorted. */
export function listPrototypes(root: string): string[] {
  let dirs: Dirent[];
  try {
    dirs = readdirSync(path.join(root, DRAFTS_DIR), { withFileTypes: true });
  } catch {
    return [];
  }
  return dirs
    .filter((d) => d.isDirectory() && isPrototypeSlug(d.name))
    .map((d) => d.name)
    .filter((slug) => {
      let names: string[];
      try {
        names = readdirSync(path.join(root, DRAFTS_DIR, slug));
      } catch {
        return false;
      }
      return names.includes(PROTOTYPE_TAKE) && !names.some((n) => SIDECAR.test(n));
    })
    .sort();
}

/** The slug in `/__inspa/proto/<slug>` (or `/__inspa/proto/<slug>/`), or null for any other path. */
export function prototypeSlugFromPath(pathname: string): string | null {
  if (!pathname.startsWith(`${PROTO_PATH}/`)) return null;
  const rest = pathname.slice(PROTO_PATH.length + 1).replace(/\/$/, "");
  return rest;
}

export function prototypeExists(root: string, slug: string, take: string = FIRST_TAKE): boolean {
  return isPrototypeSlug(slug) && isPrototypeTake(take) && existsSync(path.join(root, prototypeFile(slug, take)));
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The prototype page's HTML (the overlay client is injected by `transformIndexHtml`); `take` B on loads `B.tsx` (#138). */
export function prototypeHtml(slug: string, take: string = FIRST_TAKE): string {
  const query = `slug=${encodeURIComponent(slug)}${take === FIRST_TAKE ? "" : `&take=${encodeURIComponent(take)}`}`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="inspa-prototype" content="${escapeHtml(slug)}" />
    <title>${escapeHtml(slug)}${take === FIRST_TAKE ? "" : ` take ${escapeHtml(take)}`} · Inspa prototype</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="${escapeHtml(`${PROTO_MODULE}?${query}`)}"></script>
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
    : `No prototype named "${info.slug}" in ${DRAFTS_DIR} (expected ${prototypeFile(info.slug)}).`;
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
    // The row it was opened from, by its columns' names (\`?row=\`).
    let row;
    try { row = JSON.parse(new URLSearchParams(location.search).get("row")) ?? undefined; } catch {}
    const body = typeof Page === "function"
      ? h(Boundary, null, h(Wrapper, null, h(Page, { row })))
      : h("p", { role: "alert", "data-testid": "prototype-missing" }, ${JSON.stringify(missing)});
    // Over a page of the app: it is drawn behind the screen (\`?over=/invoices\`), and \`?motion=\` says how the screen comes in.
    // The proxy does the same for apps without this plugin (cli proxy/prototype.ts).
    const root = document.getElementById("root");
    const q = new URLSearchParams(location.search);
    const over = q.get("over");
    if (over && /^\\/(?!\\/|__inspa)/.test(over)) {
      const page = document.createElement("iframe");
      page.src = over;
      page.title = "The page behind it";
      page.inert = true;
      page.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
      document.body.prepend(page);
      root.style.position = "relative";
    }
    (root.inspaRoot ??= createRoot(root)).render(body);
    const from = { fade: {}, rise: { transform: "translateY(24px)" }, slide: { transform: "translateX(48px)" } }[q.get("motion")];
    if (from && !matchMedia("(prefers-reduced-motion: reduce)").matches)
      root.animate([{ opacity: 0, ...from }, { opacity: 1, transform: "none" }], { duration: Number(q.get("ms")) || 220, easing: { quick: "cubic-bezier(.2,0,0,1)", even: "linear" }[q.get("feel")] || "cubic-bezier(.22,1,.36,1)" });
  `;
  return head.join("") + body;
}
