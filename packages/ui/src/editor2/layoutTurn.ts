const turns = new WeakMap<object, Promise<unknown>>();

/**
 * Runs one change of the canvas layout: `change` reads the layout and saves it. The changes of one project's layout go
 * one after another whichever part of the editor makes them, so each reads what the one before it saved. Two at once
 * would both read the same layout, and the second save would take back the first. `change` must not start another turn
 * and wait for it.
 */
export function layoutTurn<T>(api: object, change: () => Promise<T>): Promise<T> {
  const run = (turns.get(api) ?? Promise.resolve()).then(change);
  turns.set(
    api,
    run.catch(() => undefined),
  );
  return run;
}
