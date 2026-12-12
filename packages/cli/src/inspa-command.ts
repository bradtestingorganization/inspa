/**
 * The inspa command for lines this CLI prints or writes on this machine (ON-7): `inspa` when it is
 * on PATH, else this Node with this package's own `bin/inspa.js`. See `@inspa/protocol`'s
 * `inspa-command.ts` for P-03's switch and when to use the published form instead.
 */
import { fileURLToPath } from "node:url";
import { localInspaCommand, localInspaCommandParts } from "@inspa/core";

/** This package's `bin/inspa.js` (from `src/` in tests and `dist/` when built alike). */
export const CLI_BIN = fileURLToPath(new URL("../bin/inspa.js", import.meta.url));

/** The command line that runs `inspa <sub>` here, ready to paste into a terminal. */
export const inspaHere = (sub?: string): string => localInspaCommand(sub, CLI_BIN);

/** {@link inspaHere} as `{ command, args }`. */
export const inspaHereParts = (sub?: string): { command: string; args: string[] } => localInspaCommandParts(sub, CLI_BIN);
