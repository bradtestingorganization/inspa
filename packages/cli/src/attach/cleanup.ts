/**
 * One cleanup for every way the CLI can end while a dev server it started is running (#1568, #1447).
 *
 * A started dev server runs in its own process group (./start.ts), so nothing that ends the CLI reaches
 * it by itself: not Ctrl+C, not a closed terminal window (SIGHUP), not `kill`. `startDevServer` registers
 * each server here from the moment it is spawned until its `stop()`:
 *
 *   const forget = killOnExit(() => killTree(child));   // sync: there is no time to wait
 *   ...
 *   forget();                                           // in stop()
 *
 * - On the process's "exit" event (a normal end, `process.exit`, an uncaught error) every registered
 *   kill runs.
 * - On SIGINT, SIGTERM, SIGHUP (and SIGBREAK on Windows) it depends on who else listens. When the
 *   command has its own handler for that signal (`inspa` stops its session and resolves), that handler
 *   does the stopping, and the "exit" event is the net under it. When nobody else listens (`inspa`
 *   while it still waits for the server, `inspa doctor`), the kills run and the process exits with the
 *   usual 128 + signal number, as it would have without a listener.
 *
 * `onExitSignal` is the same list of signals for a command's own handler, so no command handles two of
 * them and forgets the third.
 */

/** The signals that end a CLI command. */
export const EXIT_SIGNALS: readonly NodeJS.Signals[] =
  process.platform === "win32" ? ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] : ["SIGINT", "SIGTERM", "SIGHUP"];

const SIGNAL_NUMBERS: Partial<Record<NodeJS.Signals, number>> = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15, SIGBREAK: 21 };

/** The part of `process` this needs. Tests pass a fake. */
export interface ExitHost {
  on(event: string, listener: () => void): unknown;
  off(event: string, listener: () => void): unknown;
  listenerCount(event: string): number;
  exit(code?: number): unknown;
}

const theProcess = process as unknown as ExitHost;

/** Call `handler` on each of `EXIT_SIGNALS`. Returns the function that removes it again. */
export function onExitSignal(handler: (signal: NodeJS.Signals) => void, host: ExitHost = theProcess): () => void {
  const listeners = EXIT_SIGNALS.map((signal) => [signal, () => handler(signal)] as const);
  for (const [signal, listener] of listeners) host.on(signal, listener);
  return () => {
    for (const [signal, listener] of listeners) host.off(signal, listener);
  };
}

const registries = new WeakMap<ExitHost, { kills: Set<() => void>; uninstall: () => void }>();

/**
 * Run `kill` (synchronously) when the process ends in any of the ways the header lists. Returns the
 * function that takes it out again: call it once the server is stopped.
 */
export function killOnExit(kill: () => void, host: ExitHost = theProcess): () => void {
  let registry = registries.get(host);
  if (!registry) {
    const kills = new Set<() => void>();
    const killAll = () => {
      for (const k of [...kills]) {
        try {
          k();
        } catch {
          /* already gone */
        }
      }
    };
    const onExit = () => killAll();
    const signalListeners = EXIT_SIGNALS.map(
      (signal) =>
        [
          signal,
          () => {
            // Someone else handles this signal (the command's own shutdown): leave the stopping to them.
            if (host.listenerCount(signal) > 1) return;
            killAll();
            host.exit(128 + (SIGNAL_NUMBERS[signal] ?? 0));
          },
        ] as const,
    );
    host.on("exit", onExit);
    for (const [signal, listener] of signalListeners) host.on(signal, listener);
    registry = {
      kills,
      uninstall: () => {
        host.off("exit", onExit);
        for (const [signal, listener] of signalListeners) host.off(signal, listener);
        registries.delete(host);
      },
    };
    registries.set(host, registry);
  }
  const { kills, uninstall } = registry;
  kills.add(kill);
  return () => {
    if (kills.delete(kill) && kills.size === 0) uninstall();
  };
}
