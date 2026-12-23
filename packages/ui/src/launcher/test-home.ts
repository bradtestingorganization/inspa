/** For tests: `api` with an empty Home, so a test only fakes the routes it is about. */
import type { LauncherApi } from "./api.js";

export const withHome = (api: LauncherApi, home: unknown = { projects: [] }): LauncherApi => ({
  ...api,
  get: (async (path: string) =>
    path === "/api/launcher/new"
      ? { folder: "/work" }
      : path.startsWith("/api/launcher/home/pages")
        ? { stack: [], pages: [] }
        : path.startsWith("/api/launcher/home")
          ? home
          : api.get(path)) as LauncherApi["get"],
});
