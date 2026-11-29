/**
 * Source locations live in `@inspa/protocol` (#200): the agent adapters read them without importing core.
 * Re-exported here so core's callers and its barrel keep their `./source.js` imports.
 */
export { formatSourceLabel, parseSourceLocation, type SourceLocation } from "@inspa/protocol";
