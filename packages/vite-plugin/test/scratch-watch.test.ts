/**
 * The dev server does not watch Inspa's scratch folder (`.inspa/`): each option is a git worktree of the whole project
 * in there, and the dev server took its files for the app's own, reloading every page of the app when options were made.
 */
import { mergeConfig, type ConfigEnv, type UserConfig } from "vite";
import { describe, expect, it } from "vitest";
import inspa from "../src/index.js";

const configOf = (env: ConfigEnv): UserConfig | null | void => {
  const hook = inspa().config;
  const fn = typeof hook === "function" ? hook : hook?.handler;
  return fn?.call({} as never, {}, env) as UserConfig | null | void;
};

describe("the dev server's watcher", () => {
  it("leaves .inspa/ (the options' worktrees) out, and keeps the project's own ignores", () => {
    const own = configOf({ command: "serve", mode: "development" });
    expect(own?.server?.watch?.ignored).toEqual(["**/.inspa/**"]);
    const merged = mergeConfig({ server: { watch: { ignored: ["**/tmp/**"] } } }, own ?? {});
    expect(merged.server.watch.ignored).toEqual(["**/tmp/**", "**/.inspa/**"]);
  });

  it("changes nothing for a build", () => {
    expect(configOf({ command: "build", mode: "production" })).toBeUndefined();
  });
});
