/** The service worker's entry (DA-1): installs the data worker on the real scope. Bundled by `scripts/build-sw.mjs` into `dist/sw.bundle.js`. */
import { installDataWorker, type WorkerScope } from "./worker.js";

// A snapshot (DA-8) registers it as `...sw.js?static=<fixtures.json, relative to the worker>`; the daemon's has `?t=<token>`.
const scope = globalThis as unknown as WorkerScope;
const where = new URL(scope.location.href);
const fixtures = where.searchParams.get("static");
installDataWorker(scope, Date.now, fixtures ? { staticFixturesUrl: new URL(fixtures, where).href } : {});
