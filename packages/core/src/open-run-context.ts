/**
 * What an open run is told about the project (#1133): its screens with their page files, the files every screen
 * shares, and, for an app with no router, its entry and what that imports. Built from route discovery (routes.ts)
 * plus a bounded walk of the entry's local imports (depth ≤ 3, ≤ 40 files, project files only).
 *
 * A screen's page file: a file route is its own page. Otherwise (react-router, links, a hand-rolled router) it is the
 * walked file whose name starts with the route's first segment, singular or plural (`/invoices` →
 * `src/billing/InvoicesPage.tsx`), a `…Page` file first. A route with no such file has no page file yet.
 * The shell: the component the entry renders (its first imported `.tsx`/`.jsx`), shared by every screen.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";
import {
  buildOpenPlanPrompt,
  describeOpenPlan,
  EditPlanError,
  OpenPlanMissing,
  parseOpenPlan,
  type AgentAdapter,
  type EditTask,
  type OpenPlan,
  type OpenRunContext,
  type OpenScreen,
} from "@inspa/agents";
import { discoverRoutes } from "./routes.js";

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
  for (const r of discovery.routes) {
    if (screens.some((s) => s.route === r.path)) continue;
    const file = r.source === "file" ? r.file : pageFileFor(r.path, walked);
    screens.push({ route: r.path, name: r.label, ...(file ? { file } : {}) });
  }
  const shellFile = walked.slice(1).find((f) => COMPONENT.test(f));
  const openRun: OpenRunContext = {
    screens,
    ...(view.visible?.length ? { visible: view.visible } : {}),
    ...(view.focus ? { focus: view.focus } : {}),
    ...(screens.length && shellFile ? { shell: [shellFile] } : {}),
    ...(!screens.length && walked.length ? { entry: walked } : {}),
  };
  const anchorFile = walked[0] ?? discovery.routes[0]?.file;
  return { openRun, ...(anchorFile ? { anchor: `${anchorFile}:1` } : {}) };
}

/** Plan first on an open run (#1308, OP-3): the plan as `POST /api/edit-plan` answers it, plus the open plan's lines. */
export interface OpenEditPlan {
  steps: string[];
  files: string[];
  components: string[];
  tokens: string[];
  questions: string[];
  open: OpenPlan;
}

/**
 * Plan first with nothing selected (#1308, OP-3): the open run's plan step alone (one read-only agent turn, no file
 * changed), as the plan the designer approves. Approving sends it back with `files`; the run then edits only those.
 * Throws `EditPlanError` when the agent can't plan an open run or names no file.
 */
export async function planOpenEdit(opts: {
  agent: AgentAdapter;
  prompt: string;
  openRun: OpenRunContext;
  /** The run's anchor (`openRunContext().anchor`): only where the task's context points before the plan. */
  anchor: string;
  cwd: string;
  signal?: AbortSignal;
}): Promise<OpenEditPlan> {
  const planOpen = opts.agent.planOpen?.bind(opts.agent);
  if (!planOpen) throw new EditPlanError(`The ${opts.agent.name} agent can't plan a prompt with nothing selected yet. Select what to change first.`);
  const file = opts.anchor.replace(/:\d+(?::\d+)?$/, "");
  // Only `prompt` and `openRun` are read by the plan step (buildOpenPlanPrompt, the adapters' planOpen).
  const task = { prompt: opts.prompt, openRun: opts.openRun, context: { target: { file, line: 1 } } } as unknown as EditTask;
  const reply = await planOpen(task, buildOpenPlanPrompt(task), { cwd: opts.cwd, ...(opts.signal ? { signal: opts.signal } : {}) });
  const open = parseOpenPlan(reply);
  if (!open) throw new EditPlanError(new OpenPlanMissing(reply).message);
  return {
    steps: describeOpenPlan(open),
    files: [...new Set(open.items.map((i) => i.file))],
    components: [],
    tokens: [],
    questions: [],
    open,
  };
}
