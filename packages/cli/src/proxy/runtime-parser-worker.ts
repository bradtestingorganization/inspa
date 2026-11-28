/**
 * The webpack runtime parser, in a thread of its own (#1614, ./webpack-runtime.ts): parsing a development
 * bundle takes 100 to 400 ms the first time, and the proxy must not stop answering meanwhile. It imports
 * only the parser's module of @inspa/core (TypeScript), and parses a small runtime once to warm up.
 */
import { parentPort } from "node:worker_threads";
import { webpackRuntimeEdits } from "@inspa/core/webpack-runtime";

const port = parentPort;
if (port) {
  port.on("message", (message: { id: number; text: string }) => {
    let edits: unknown;
    try {
      edits = webpackRuntimeEdits(message.text);
    } catch {
      edits = null; // any doubt: the script is served as it is
    }
    port.postMessage({ id: message.id, edits });
  });
}
