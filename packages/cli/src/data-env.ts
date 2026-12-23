/**
 * Data without a backend (DA-2): the env a dev server inspa STARTS gets so its server-side fetch is answered from
 * `inspa/fixtures` (the `@inspa/data/register` preload). Only for a project with the new fixtures layout; a server inspa
 * attaches to is never touched. The app's code and env files stay as they are.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FIXTURES_DIR } from "@inspa/core";
import { hasDataLayout, sampleDirOf } from "@inspa/data/node";

export interface DataEnvOptions {
  /** The preload as a `file:` URL. Default: `@inspa/data/register` as this package resolves it. */
  registerUrl?: string | undefined;
  /** Default `hasDataLayout`. */
  hasLayout?: (fixturesDir: string) => boolean;
}

const SERVER_RENDERED = /^(?:next|@remix-run\/.+|@react-router\/dev|astro|nuxt|@sveltejs\/kit|@tanstack\/(?:react-)?start|vike|waku)$/;

/** Whether this app can load data on the server, where the page can't stand in for its backend. */
export function rendersOnServer(dir: string): boolean {
  try {
    const p = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    return Object.keys({ ...p.dependencies, ...p.devDependencies }).some((d) => SERVER_RENDERED.test(d));
  } catch {
    return false;
  }
}

/**
 * Sample data for the requests a dev server Inspa starts makes itself (`@inspa/data`'s register-sample). `--require`, as
 * every Node a project may pin knows it. It does nothing until sample data is switched on.
 */
export function sampleEnv(dir: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (!rendersOnServer(dir)) return {};
  try {
    const file = fileURLToPath(new URL("./register-sample.cjs", import.meta.resolve("@inspa/data/register")));
    if (!existsSync(file)) return {};
    const mine = `--require ${JSON.stringify(file)}`;
    const existing = env.NODE_OPTIONS?.trim();
    return { NODE_OPTIONS: existing?.includes(mine) ? existing : [existing, mine].filter(Boolean).join(" "), INSPA_SAMPLE_DATA: sampleDirOf(dir) };
  } catch {
    return {};
  }
}

/** `{ NODE_OPTIONS, INSPA_DATA_FIXTURES }` for the project in `dir`, or nothing. An existing NODE_OPTIONS is kept, ours appended. */
export function dataEnv(dir: string, env: NodeJS.ProcessEnv = process.env, opts: DataEnvOptions = {}): Record<string, string> {
  const fixtures = path.join(dir, FIXTURES_DIR);
  if (!(opts.hasLayout ?? hasDataLayout)(fixtures)) return {};
  let url = opts.registerUrl;
  if (!("registerUrl" in opts)) {
    try {
      url = import.meta.resolve("@inspa/data/register");
    } catch {
      return {};
    }
  }
  if (!url) return {};
  // A file URL has no spaces (they are %20), so the path needs no quoting on Windows or elsewhere.
  const href = url.startsWith("file:") ? url : pathToFileURL(url).href;
  const existing = env.NODE_OPTIONS?.trim();
  const mine = `--import ${href}`;
  return { NODE_OPTIONS: existing?.includes(href) ? existing : existing ? `${existing} ${mine}` : mine, INSPA_DATA_FIXTURES: fixtures };
}
