/**
 * The composer's built-in commands (master doc › E10 Composer, CM-3b): a list other slices add to with
 * `registerCommand`, so a command and its button share a name and a key. No git words (Decisions 29 Nov): /compare
 * reads "with the live version", never "with main" as the E10 board still draws it.
 */

export interface ComposerCommand {
  /** Typed after the slash: "go-to". */
  name: string;
  /** What it does, after the name: "a screen, layer or token". */
  description: string;
  /** Its key as shown: "⌘P"; none for a command without one. */
  key?: string;
  /** Runs it. Left out, the composer does it itself (go-to) or the row is shown but does nothing yet. */
  run?: () => void;
  /** A skill, listed under Skills rather than Commands. */
  skill?: boolean;
}

const registry: ComposerCommand[] = [];
const listeners = new Set<() => void>();

/** Adds a command (or replaces the one of that name). Returns a function that takes it off again. */
export function registerCommand(cmd: ComposerCommand): () => void {
  const i = registry.findIndex((c) => c.name === cmd.name);
  if (i >= 0) registry[i] = cmd;
  else registry.push(cmd);
  listeners.forEach((l) => l());
  return () => {
    const j = registry.indexOf(cmd);
    if (j >= 0) registry.splice(j, 1);
    listeners.forEach((l) => l());
  };
}

export const BUILT_IN_COMMANDS: readonly ComposerCommand[] = Object.freeze([
  // V3-08 state C: the board's own commands (#1310). Without a `run` of their own, picking one sends it to the agent.
  { name: "tidy", description: "spacing to tokens" },
  { name: "states", description: "add loading, empty, error" },
  { name: "a11y", description: "fix contrast and labels" },
  { name: "go-to", description: "a screen, layer or token", key: "⌘P" },
  { name: "compare", description: "this screen with the live version" },
]);

/** The built-ins (unless a slice registered its own of that name), then every registered command in order. */
export function commandList(): readonly ComposerCommand[] {
  const names = new Set(registry.map((c) => c.name));
  return [...BUILT_IN_COMMANDS.filter((c) => !names.has(c.name)), ...registry];
}

export function onCommandsChange(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
