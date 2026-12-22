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
  return fn?.call({} as never, root ? { root } : {}, env) as UserConfig | null | void;
};

describe("the dev server's watcher", () => {
  it("leaves .inspa/ (the options' worktrees) out, and keeps the project's own ignores", () => {
    const own = configOf({ command: "serve", mode: "development" });
    const merged = mergeConfig({ server: { watch: { ignored: ["**/tmp/**"] } } }, own ?? {});
    expect(merged.server.watch.ignored).toEqual(["**/tmp/**", expect.any(Function)]);
  });

  it("watches a design's app, whose folder is in its project's .inspa/", () => {
    const root = path.resolve("shop");
    const ignores = (at: string, file: string) =>
      (configOf({ command: "serve", mode: "development" }, at)?.server?.watch?.ignored as Array<(f: string) => boolean>)[0]!(file);
    const design = path.join(root, ".inspa", "worktrees", "designs", "calm");
    expect(ignores(root, path.join(root, "src", "App.tsx"))).toBe(false);
    expect(ignores(root, path.join(design, "src", "App.tsx"))).toBe(true);
    expect(ignores(design, path.join(design, "src", "App.tsx"))).toBe(false);
    expect(ignores(design, path.join(design, ".inspa"))).toBe(true);
  });

  it("changes nothing for a build", () => {
    expect(configOf({ command: "build", mode: "production" })).toBeUndefined();
  });
});
