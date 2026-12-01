/**
 * Data without a backend (DA-2): the env a dev server inspa STARTS gets so its server-side fetch is answered from
 * `inspa/fixtures` (the `@inspa/data/register` preload). Only for a project with the new fixtures layout; a server inspa
 * attaches to is never touched. The app's code and env files stay as they are.
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { FIXTURES_DIR } from "@inspa/core";
import { hasDataLayout } from "@inspa/data/node";

export interface DataEnvOptions {
  /** The preload as a `file:` URL. Default: `@inspa/data/register` as this package resolves it. */
  registerUrl?: string | undefined;
  /** Default `hasDataLayout`. */
  hasLayout?: (fixturesDir: string) => boolean;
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
