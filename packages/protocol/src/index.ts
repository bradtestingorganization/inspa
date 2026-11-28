/**
 * @inspa/protocol: the contracts between inspa's processes, as zod schemas (docs/architecture.md, Packages).
 * One schema gives the TypeScript type (`z.infer`), the runtime check and, later, the MCP tool schema.
 *
 * Today: the editor ⇄ overlay postMessage messages (`./overlay`). Commands, events, MCP tools and the canvas
 * document follow.
 */
export * from "./overlay/index.js";
