/**
 * The dev server does not watch Inspa's scratch folder (`.inspa/`): each option is a git worktree of the whole project
 * in there, and the dev server took its files for the app's own, reloading every page of the app when options were made.
 */
import path from "node:path";
import { mergeConfig, type ConfigEnv, type UserConfig } from "vite";
import { describe, expect, it } from "vitest";
import inspa from "../src/index.js";

const configOf = (env: ConfigEnv, root?: string): UserConfig | null | void => {
  const hook = inspa().config;
  const fn = typeof hook === "function" ? hook : hook?.handler;
  return fn?.call({} as never, { root }, env) as UserConfig | null | void;
};

describe("the dev server's watcher", () => {
  it("leaves .inspa/ (the options' worktrees) out, and keeps the project's own ignores", () => {
    const root = path.resolve("app");
    const own = configOf({ command: "serve", mode: "development" }, root);
    const [ignored] = own?.server?.watch?.ignored as [(file: string) => boolean];
    expect(ignored(path.join(root, ".inspa/worktrees/a/src/App.tsx"))).toBe(true);
    expect(ignored(path.join(root, "src/App.tsx"))).toBe(false);
    const merged = mergeConfig({ server: { watch: { ignored: ["**/tmp/**"] } } }, own ?? {});
    expect(merged.server.watch.ignored).toEqual(["**/tmp/**", ignored]);
  });

  it("watches a design's own files, though the design is inside the original's .inspa/", () => {
    const root = path.resolve("app/.inspa/worktrees/designs/a");
    const [ignored] = configOf({ command: "serve", mode: "development" }, root)?.server?.watch?.ignored as [(file: string) => boolean];
    expect(ignored(path.join(root, "src/App.tsx"))).toBe(false);
    expect(ignored(path.join(root, ".inspa/state.json"))).toBe(true);
  });

  it("changes nothing for a build", () => {
    expect(configOf({ command: "build", mode: "production" })).toBeUndefined();
  });
});
