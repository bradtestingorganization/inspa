/**
 * @inspa/protocol: the contracts between inspa's processes, as zod schemas (docs/architecture.md, Packages).
 * One schema gives the TypeScript type (`z.infer`), the runtime check and the MCP tool schema.
 *
 * Today: the editor ⇄ overlay postMessage messages (`./overlay`), the local API's commands (`./commands`, in part),
 * the History step's credit (`./history`), the critics' input and findings (`./critic`), the MCP tools' schemas
 * (`./mcp`), fixtures (`./fixtures`), per-frame states (`./frame-states`), the daemon's events on the event socket
 * (`./events`), the check pass's result and on-system score (`./check`), the source location every package shares
 * (`./source`, from core), and frame status (`./frame-status`, FR-8). The canvas document follows.
 */
export * from "./overlay/index.js";
export * from "./commands/index.js";
export * from "./history.js";
export * from "./history-turns.js";
export * from "./run.js";
export * from "./run-events.js";
export * from "./check.js";
export * from "./base64.js";
export * from "./mcp/index.js";
export * from "./fixtures.js";
export * from "./data-fixtures.js";
export * from "./frame-states.js";
export * from "./events.js";
export * from "./frame-snapshots.js";
export * from "./source.js";
export * from "./explore.js";
export * from "./decisions.js";
export * from "./frame-status.js";
export * from "./scene.js";
export * from "./scene-host.js";
export * from "./inspa-command.js";
export * from "./token-usage.js";
export * from "./draft-motion-preview.js";
export * from "./said.js";
export * from "./drawing.js";
export * from "./model-services.js";
export * from "./figma.js";
export * from "./component-jsx.js";
