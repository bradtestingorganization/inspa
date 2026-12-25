/** The environment every app's own server is started with, whoever starts it: the CLI, the desktop app, a design. */
import { dataEnv, sampleEnv } from "./data-env.js";
import { kitEnv } from "./kit-dir.js";
import { nextEnv } from "./next-root.js";
import { serverOnly } from "./server-only.js";
import { standIns, type StandInNote } from "./stand-in/index.js";
import { tsJsxEnv } from "./ts-jsx-env.js";
import { viteRootEnv } from "./vite-root.js";
import { buildPackages } from "./workspace-builds.js";

/** What to add to `base` for the app in `dir`, and what is stood in for. INSPA_KIT_DIR (#713): where inspa's wireframe kit is, for drafts that import it. */
export async function appEnv(
  dir: string,
  opts: { port?: number | string | undefined; script?: string | undefined; say?: (text: string) => void; base?: NodeJS.ProcessEnv } = {},
): Promise<{ env: Record<string, string>; standIn: StandInNote; run: string[] | null }> {
  const base = opts.base ?? process.env;
  const stand = await standIns(dir, { port: opts.port, ...(opts.say ? { say: opts.say } : {}) });
  await buildPackages(dir, { ...base, ...stand.env, NODE_OPTIONS: "" }, opts.say).catch(() => undefined);
  // `run`: what starts its server alone, when its script would first set up a database it now has.
  const alone = stand.note.database && opts.script ? serverOnly(dir, opts.script) : null;
  // Each adds to the NODE_OPTIONS of the one before.
  let env: Record<string, string> = { ...alone?.env, ...kitEnv(), ...stand.env };
  for (const more of [viteRootEnv, dataEnv, sampleEnv, tsJsxEnv, nextEnv]) env = { ...env, ...more(dir, { ...base, ...env }) };
  return { env, standIn: stand.note, run: alone?.argv ?? null };
}
