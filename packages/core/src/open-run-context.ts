/**
 * What an open run is told about the project (#1133, #1387): its screens with their page files, the files the screens
 * share, and, for an app with no router, its entry and what that imports. Built from route discovery (routes.ts) plus
 * a bounded walk of the entry's local imports (depth ≤ 3, ≤ 40 files, project files only).
 *
 * A screen's page file and shell come from discovery through `discoveredScreens` (screen-scope.ts, the same helper a
 * screen run uses): the page SR-1 resolved for the route (`source: "page"`), and its layouts (else the file declaring
 * a router route). Only when discovery has no page for a route (links, a hand-rolled router) is the page guessed by
 * name (`source: "guess"`): the walked file whose name starts with the route's first segment, singular or plural
 * (`/invoices` → `src/billing/InvoicesPage.tsx`), a `…Page` file first. The shell (`shell`) is the shell files every
 * screen has; with none from discovery, the component the entry renders (its first imported `.tsx`/`.jsx`).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";
import type { OpenRunContext, OpenScreen, OpenShellFile } from "@inspa/agents";
import { discoverRoutes } from "./routes.js";
import { discoveredScreens } from "./screen-scope.js";

/** Where an app's entry usually is, in order. */
const ENTRY_CANDIDATES = ["src/main.tsx", "src/main.jsx", "src/index.tsx", "src/index.jsx", "src/main.ts", "src/main.js", "src/index.ts", "src/index.js"];
const MAX_WALK_FILES = 40;
const MAX_WALK_DEPTH = 3;
const SOURCE = /\.(?:tsx|jsx|ts|js)$/;
const COMPONENT = /\.(?:tsx|jsx)$/;
const SKIP = /(?:\.test|\.spec|\.stories|\.d)\.[^.]+$/;

const toPosix = (p: string) => p.split("\\").join("/");

/** The project file a relative import names, root-relative, or undefined (a package, a stylesheet, outside the root). */
function resolveImport(root: string, from: string, spec: string): string | undefined {
  if (!spec.startsWith(".")) return undefined;
  const base = join(root, dirname(from), spec);
  const stem = base.replace(/\.(?:js|jsx|mjs)$/, "");
  for (const candidate of [base, `${stem}.tsx`, `${stem}.ts`, `${stem}.jsx`, `${stem}.js`, join(base, "index.tsx"), join(base, "index.ts")]) {
    const rel = toPosix(relative(root, candidate));
    if (rel.startsWith("..") || !SOURCE.test(rel) || SKIP.test(rel)) continue;
    if (existsSync(candidate)) return rel;
  }
  return undefined;
}

/** The app's entry and the project source files it reaches through local imports, entry first (breadth first). */
export function entryFiles(root: string): string[] {
  const entry = ENTRY_CANDIDATES.find((f) => existsSync(join(root, f)));
  if (!entry) return [];
  return walkImports(root, entry, { depth: MAX_WALK_DEPTH, max: MAX_WALK_FILES });
}

/**
 * `start` (root-relative) and the project source files it reaches through relative imports, breadth first, at most
 * `depth` hops and `max` files. Packages, stylesheets and files outside the root are not followed. Shared with the
 * screen scope (#1138, screen-scope.ts).
 */
export function walkImports(root: string, start: string, limits: { depth: number; max: number }): string[] {
  const seen = [start];
  let level = [start];
  for (let depth = 0; depth < limits.depth && level.length && seen.length < limits.max; depth++) {
    const next: string[] = [];
    for (const file of level) {
      let source: string;
      try {
        source = readFileSync(join(root, file), "utf8");
      } catch {
        continue;
      }
      for (const m of source.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+["']([^"'\n]+)["']/g)) {
        const rel = resolveImport(root, file, m[1]!);
        if (!rel || seen.includes(rel)) continue;
        seen.push(rel);
        next.push(rel);
        if (seen.length >= limits.max) break;
      }
    }
    level = next;
  }
  return seen;
}

/** The walked file that draws `route`, by name (see the module comment), or undefined. */
function pageFileFor(route: string, files: readonly string[]): string | undefined {
  const segment = route
    .split("/")
    .find((s) => s && !s.startsWith(":") && s !== "*")
    ?.toLowerCase();
  if (!segment || segment.length < 3) return undefined;
  const stem = segment.replace(/[-_]/g, "").replace(/s$/, "");
  const named = files.filter((f) => COMPONENT.test(f) && posix.basename(f).toLowerCase().replace(/[-_]/g, "").startsWith(stem));
  return named.find((f) => /page\.[jt]sx$/i.test(f)) ?? named.sort((a, b) => a.length - b.length)[0];
}

/**
 * An open run's context for the project at `root` (see the module comment), plus `anchor`: the `file:line` the run is
 * anchored on in place of a selection (the entry, else the first route's file), or undefined for an empty project.
 */
export function openRunContext(root: string, view: { visible?: string[]; focus?: string } = {}): { openRun: OpenRunContext; anchor?: string } {
  const discovery = discoverRoutes(root);
  const walked = entryFiles(root);
  const screens: OpenScreen[] = [];
  const shells: OpenShellFile[] = [];
  let shelled = 0;
  for (const { route: r, shell } of discoveredScreens(discovery)) {
    const page = r.page?.file;
    const file = page ?? pageFileFor(r.path, walked);
    screens.push({ route: r.path, name: r.label, ...(file ? { file, source: page ? ("page" as const) : ("guess" as const) } : {}) });
    if (shell.length) shelled++;
    for (const f of shell) {
      const known = shells.find((s) => s.file === f);
      if (known) known.screens.push(r.path);
      else shells.push({ file: f, screens: [r.path] });
    }
  }
  // The shell every screen has; a links-only or hand-rolled app has none from discovery, so the entry's component.
  const common = shells.filter((s) => s.screens.length === shelled).map((s) => s.file);
  const guessedShell = walked.slice(1).find((f) => COMPONENT.test(f));
  const shellFiles = common.length ? common : guessedShell ? [guessedShell] : [];
  const openRun: OpenRunContext = {
    screens,
    ...(view.visible?.length ? { visible: view.visible } : {}),
    ...(view.focus ? { focus: view.focus } : {}),
    ...(screens.length && shellFiles.length ? { shell: shellFiles } : {}),
    ...(screens.length && shells.length ? { shells } : {}),
    ...(!screens.length && walked.length ? { entry: walked } : {}),
  };
  const anchorFile = walked[0] ?? discovery.routes[0]?.file;
  return { openRun, ...(anchorFile ? { anchor: `${anchorFile}:1` } : {}) };
}
