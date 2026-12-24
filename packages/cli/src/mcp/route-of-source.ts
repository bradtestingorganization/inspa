import { discoverRoutes } from "@inspa/core";

/** The page an element (`file:line[:col]`) is on, when it is written in one page's own file; undefined for any other. */
export function routeOfSource(root: string, src: string): string | undefined {
  const file = src.replace(/(:\d+){1,2}$/, "");
  try {
    const on = discoverRoutes(root).routes.filter((r) => (r.page?.file ?? r.file) === file);
    return on.length === 1 && !on[0]!.dynamic ? on[0]!.path : undefined;
  } catch {
    return undefined;
  }
}
