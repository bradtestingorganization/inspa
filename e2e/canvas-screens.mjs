// A canvas of N screens of the demo app (#126), shared by e2e/perf.spec.ts (`frame40`) and
// scripts/canvas-zoom-perf.mjs (`--screens N`): the demo's four routes in turn, desktop size, in rows of
// four with a gap, written into a project's .inspa/workspace.json (e2e/inspa-process.ts `seedWorkspace`).

/** The demo's routes (examples/ledgerly), one per screen in turn. */
export const SCREEN_ROUTES = ["/invoices", "/dashboard", "/customers", "/settings"];

/** Screens per row. */
export const SCREEN_COLS = 4;

/** `count` desktop screens laid out in rows of SCREEN_COLS: ids s1..sN, 1280×800, 1400 px apart across, 1000 down. */
export function canvasScreens(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `s${i + 1}`,
    route: SCREEN_ROUTES[i % SCREEN_ROUTES.length],
    viewport: "desktop",
    x: (i % SCREEN_COLS) * 1400,
    y: Math.floor(i / SCREEN_COLS) * 1000,
    w: 1280,
    h: 800,
  }));
}

/** A workspace.json body holding `count` screens. */
export function canvasWorkspace(count) {
  return { schemaVersion: 1, screens: canvasScreens(count) };
}
