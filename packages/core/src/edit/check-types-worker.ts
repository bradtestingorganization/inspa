/**
 * The type check in a thread of its own (./check-types.ts): a first look at a project reads and checks a few hundred
 * files, which held up every other answer of the local server for seconds.
 */
import { parentPort } from "node:worker_threads";
import { checkTypes, type TypeCheckInput } from "./check-types.js";

const port = parentPort;
port?.on("message", ({ id, input, budgetMs }: { id: number; input: TypeCheckInput; budgetMs?: number }) => {
  try {
    port.postMessage({ id, findings: checkTypes(input, { budgetMs }) });
  } catch (err) {
    port.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
});
