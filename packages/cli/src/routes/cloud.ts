import { cloudStatus, CloudError, type CloudDeps } from "../cloud-auth.js";
import { createCloudSignIn } from "../cloud-sign-in.js";
import { asBundle, bundleCachePath, CLOUD_BUNDLE_MAX_BYTES, fetchCloudBundle, readBundleCache, writeBundleCache } from "../cloud-bundle.js";
import { bodyErrorStatus, readJsonBody } from "../http.js";
import { isRead, reply, type RouteFactory } from "./types.js";

/** One Cloud answer is reused this long, so opening the Share menu never waits on the network twice in a row. */
const CACHE_MS = 60_000;

/** The most a cache write body is read: the bundle's limit and the JSON around it. */
const BUNDLE_BODY_MAX = CLOUD_BUNDLE_MAX_BYTES + 64 * 1024;

/**
 * `GET /api/cloud` (Ink v8): whether this computer is signed in to Inspa Cloud (`inspa login`), as whom, the
 * account's workspaces and whether it is on a paid plan (#1062), for the editor's Share menu, the "you" avatar and the
 * Cloud UI slots. The token stays on the server.
 *
 * `/api/cloud/bundle` (#1062; master doc › E15 SY-8 "Cloud bundle"): the signed UI bundle from Cloud, passed on
 * unverified (`GET`), and the last verified one kept in the per-user config dir (`GET`/`POST .../cache`). The editor
 * verifies every bundle against the key built into the app; this side never runs one.
 *
 * `/api/cloud/sign-in` and `/api/cloud/sign-out` (#1789; master doc › E15 FR-17): sign in from the editor with the
 * same device flow and credentials file as `inspa login` (`../cloud-sign-in.ts`). `POST` starts it and returns the link
 * for the editor to open, `GET` is where it got to, `POST .../sign-out` revokes the token and deletes the file.
 */
export const createCloudRoutes =
  (deps: CloudDeps = {}): RouteFactory =>
  () => {
    let cached: { at: number; body: unknown } | null = null;
    const cacheFile = () => bundleCachePath(deps.env ?? process.env);
    const signIn = createCloudSignIn(deps);
    const failed = (res: Parameters<typeof reply>[0]) => (e: unknown) =>
      reply(res, { error: e instanceof Error ? e.message : String(e) }, e instanceof CloudError ? 502 : 500);
    return (req, res, path) => {
      if (path === "/api/cloud/sign-in") {
        cached = null;
        if (isRead(req)) {
          void signIn.status().then((body) => reply(res, body), failed(res));
          return true;
        }
        if (req.method !== "POST") return reply(res, { error: "method not allowed" }, 405);
        void signIn.start().then((body) => reply(res, body), failed(res));
        return true;
      }
      if (path === "/api/cloud/sign-out") {
        if (req.method !== "POST") return reply(res, { error: "method not allowed" }, 405);
        cached = null;
        void signIn.signOut().then((body) => reply(res, body), failed(res));
        return true;
      }
      if (path === "/api/cloud/bundle") {
        if (!isRead(req)) return reply(res, { error: "method not allowed" }, 405);
        void fetchCloudBundle(deps).then(
          ([status, body]) => reply(res, body, status),
          (e: unknown) => reply(res, { error: e instanceof Error ? e.message : String(e) }, 502),
        );
        return true;
      }
      if (path === "/api/cloud/bundle/cache") {
        if (isRead(req)) return reply(res, { bundle: readBundleCache(cacheFile()) });
        if (req.method !== "POST") return reply(res, { error: "method not allowed" }, 405);
        void readJsonBody(req, { maxBytes: BUNDLE_BODY_MAX })
          .then((body) => {
            const bundle = asBundle(body);
            if (!bundle) return reply(res, { error: "Expected a bundle: {apiVersion, version, code, signature}." }, 400);
            if (Buffer.byteLength(JSON.stringify(bundle)) > CLOUD_BUNDLE_MAX_BYTES) return reply(res, { error: "Request body too large" }, 413);
            try {
              writeBundleCache(cacheFile(), bundle);
            } catch (e) {
              return reply(res, { error: `Couldn't keep the bundle: ${e instanceof Error ? e.message : String(e)}` }, 500);
            }
            return reply(res, { ok: true });
          })
          .catch((e: unknown) => reply(res, { error: e instanceof Error ? e.message : "bad request" }, bodyErrorStatus(e)));
        return true;
      }
      if (path !== "/api/cloud") return false;
      if (!isRead(req)) return reply(res, { error: "method not allowed" }, 405);
      if (cached && Date.now() - cached.at < CACHE_MS && !/[?&]fresh=1/.test(req.url ?? "")) return reply(res, cached.body);
      void cloudStatus(deps).then((body) => {
        cached = { at: Date.now(), body };
        reply(res, body);
      });
      return true;
    };
  };
