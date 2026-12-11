/**
 * Screen runs (#1138, SR-2): a prompt aimed at a SCREEN (a route on the canvas) edits that screen's page only, never
 * the router or the shared shell. The server (core `screenScope`) resolves the screen from route discovery plus a
 * bounded import walk; this module turns that into the run's scope and prompt lines.
 *
 * - Scope (`screenScopeFiles`): the page file, its exclusive imports (used by no other route) and their stylesheets.
 * - Shared files (layouts, the router file, components other routes import) are read-only: the prompt names them with
 *   their use counts, and a change that truly needs them goes through the scoped run's `NEEDS_WIDER_SEARCH` escape,
 *   whose open retry is told which files are shared.
 *
 * Provider-neutral: route discovery and the walk happen in core; adapters only read `EditContext.screen`.
 */
import { withStylesheets } from "./mode.js";

/** A file a screen uses but other screens use too: read-only in a screen run. */
export interface SharedScreenFile {
  /** Root-relative, forward slashes. */
  file: string;
  /** How many screens (routes) use it. */
  uses: number;
}

/** The screen a run is aimed at, as the server resolved it. */
export interface ScreenScope {
  /** The route, e.g. `/invoices` (the concrete URL the frame shows, e.g. `/projects/orchard`). */
  route: string;
  /** The route pattern it matched, when it differs (`/projects/:id`). */
  pattern?: string;
  /** The page component that draws the screen. */
  page: { file: string; line: number; component?: string };
  /** The files the run may edit: the page first, then its exclusive imports. Root-relative. */
  own: string[];
  /** Files the screen uses that other screens share (layouts, the router, shared components), most used first. */
  shared: SharedScreenFile[];
  /** How many screens the app has. */
  screens: number;
  /** Where the route is declared (`src/App.tsx:18`), when that is not the page: a selection there means the screen. */
  declaredAt?: string;
}

/** The edit scope of a screen run: its own files, plus (with `cwd`) the stylesheets each imports. */
export function screenScopeFiles(screen: ScreenScope, cwd?: string): string[] {
  return withStylesheets([screen.page.file, ...screen.own], cwd);
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The shared files as the prompt names them: `src/App.tsx (4 screens), src/layout/Layout.tsx (4 screens)`. */
export function describeSharedFiles(shared: readonly SharedScreenFile[]): string {
  return shared.map((s) => `${s.file} (${plural(s.uses, "screen")})`).join(", ");
}

/**
 * The prompt lines of a screen run (beside `describeScope`): change this screen only, the shared files are read-only.
 * `target` is the selected element's file: an element outside the screen's own files (a shell element the designer
 * chose, SR-4) keeps its own path, and is only warned that the screens sharing its file all change.
 */
export function describeScreen(screen: ScreenScope | undefined, target?: string, marker = "NEEDS_WIDER_SEARCH"): string[] {
  if (!screen) return [];
  if (target && target !== screen.page.file && !screen.own.includes(target)) {
    const uses = screen.shared.find((s) => s.file === target)?.uses;
    return [
      `Scope: the designer is on the SCREEN ${screen.route}, but selected an element in ${target}${uses && uses > 1 ? `, which ${uses} screens share: a change here shows on all of them` : ""}.`,
    ];
  }
  const drawn = `${screen.page.component ? `${screen.page.component} (${screen.page.file})` : screen.page.file}`;
  const lines = [
    `Scope: the designer selected the SCREEN ${screen.route}${screen.pattern && screen.pattern !== screen.route ? ` (route ${screen.pattern})` : ""}, drawn by ${drawn}. Change this screen only.`,
  ];
  if (screen.shared.length) {
    const all = screen.shared.every((s) => s.uses >= screen.screens) && screen.screens > 1;
    lines.push(
      all
        ? `${describeSharedFiles(screen.shared)} ${screen.shared.length === 1 ? "is" : "are"} shared by all ${screen.screens} screens: don't edit ${screen.shared.length === 1 ? "it" : "them"}.`
        : `${describeSharedFiles(screen.shared)} ${screen.shared.length === 1 ? "is" : "are"} shared with other screens: don't edit ${screen.shared.length === 1 ? "it" : "them"}.`,
      `If the change truly needs ${screen.shared.length === 1 ? "it" : "them"}, change nothing and reply ${marker}.`,
    );
  }
  return lines;
}
