/**
 * @inspa/data: the matcher for "Data without a backend" (DA-3). Pure, with no Node or DOM API, so the service
 * worker (DA-1) can import it; `@inspa/data/node` has the file reader/writer and the migration.
 */
export * from "./codec.js";
export * from "./match.js";
export * from "./shape-hash.js";
export * from "./worker-constants.js";
export * from "./shape.js";
export * from "./gap.js";
export * from "./writes.js";
