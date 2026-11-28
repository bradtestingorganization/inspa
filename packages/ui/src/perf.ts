// Performance marks for the speed budgets (#742). e2e/perf.spec.ts reads them with
// performance.getEntriesByName() and checks them against e2e/perf-budgets.json. Marks are cheap
// and the browser drops them on reload; failures (old browsers, jsdom without the API) are ignored.

/** Mark a point in time, e.g. "inspa:inspector-filled". */
export function perfMark(name: string): void {
  try {
    performance.mark(name);
  } catch {
    // no User Timing API: nothing to measure
  }
}

/** Mark `name` on the next animation frame: the frame that shows what was just rendered. */
export function perfMarkNextFrame(name: string): void {
  try {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => perfMark(name));
    else perfMark(name);
  } catch {
    // ignore
  }
}
