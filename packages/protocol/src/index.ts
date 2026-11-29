/**
 * @inspa/protocol: the contracts between inspa's processes, as zod schemas (docs/architecture.md, Packages).
 * One schema gives the TypeScript type (`z.infer`), the runtime check and the MCP tool schema.
 *
 * Today: the editor ⇄ overlay postMessage messages (`./overlay`), the local API's commands (`./commands`, in part),
 * the History step's credit (`./history`) and the MCP tools' schemas (`./mcp`). Events and the canvas document follow.
 */
export * from "./overlay/index.js";
export * from "./commands/index.js";
export * from "./history.js";
export * from "./run.js";
export * from "./run-events.js";
export * from "./mcp/index.js";
export * from "./fixtures.js";
