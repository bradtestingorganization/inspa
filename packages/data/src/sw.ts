/** The service worker's entry (DA-1): installs the data worker on the real scope. Bundled by `scripts/build-sw.mjs` into `dist/sw.bundle.js`. */
import { installDataWorker, type WorkerScope } from "./worker.js";

installDataWorker(globalThis as unknown as WorkerScope);
