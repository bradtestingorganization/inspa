/**
 * The globals the capture (../react19/capture.ts) and the bundler runtimes it hooks leave on
 * `window`: webpack's chunk array, Turbopack's chunk queue and update listeners, and the capture
 * itself. The capture replays what it finds there, and the merge train runs unit tests with
 * `isolate: false`, so a test file that leaves them behind changes what the next file's capture sees
 * (QA on PR #1629: `bundlers.test.ts` after `reader.test.ts` got `via` null). Every test file that
 * installs a capture on the real window clears them before and after each test. (The DevTools hook,
 * `__INSPA__` and a UMD React stay each file's own business: some load React once per file.)
 */
export const BUNDLER_GLOBALS = ["__INSPA_R19__", "webpackChunk_N_E", "TURBOPACK", "TURBOPACK_CHUNK_UPDATE_LISTENERS"] as const;

export function clearBundlerGlobals(win: object = window): void {
  const bag = win as Record<string, unknown>;
  for (const name of BUNDLER_GLOBALS) delete bag[name];
}
