/**
 * Next's static export behind a share-link snapshot (#445, FR-17 "Snapshot"; Decisions › Frameworks lists Next "in
 * full"). Vite builds with a relative base (build.ts); Next has none, so the export is pinned to the snapshot's own
 * sub-path: `output: "export"`, `basePath` and `assetPrefix` set to `<site path>/s/<id>/app`, `trailingSlash` so each
 * route exports as `<route>/index.html`, and unoptimized images (the optimizer needs a server).
 *
 * Next takes no config path on its CLI, and the designer's `next.config` is never edited. So the build runs on a
 * staged copy of the project: every file but `node_modules`, the build folders and `.git`, with
 * the designer's config renamed and a generated `next.config.mjs` that imports it and adds the overrides. A TypeScript
 * config (`next.config.ts`, `.mts`, `.cts`) is transpiled in the staged copy first, as Next does when it loads one,
 * since the wrapper is plain JavaScript ({@link transpileNextConfig}). Like the Vite build it runs with a bare env (bareBuildEnv), and the project's `.env*` files come along because Next reads them the
 * way Vite does; the publish scan searches the export for every `NEXT_PUBLIC_*` value (scan.ts).
 */
import { spawn } from "node:child_process";
import { cpSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import ts = require("typescript");
import { dropRoutes, failedRoutes, makeStatic } from "./next-static.js";
import { packagesRoot, stageProject } from "./staging.js";
import { bareBuildEnv, SnapshotBuildError } from "./build.js";

/** The config names Next looks for, in its own order. */
export const NEXT_CONFIGS = ["next.config.js", "next.config.mjs", "next.config.cjs", "next.config.ts", "next.config.mts", "next.config.cts"];

/** The name the designer's config gets inside the staged copy, next to the generated wrapper. */
const USER_CONFIG_BASENAME = "inspa-user.next.config";

/**
 * Where the wrapper writes the `env` the designer's config resolved to, in the staged copy (never in `out/`). Next
 * inlines every `env` value into the client bundle whatever its name, so the publish scan searches for them too.
 */
export const NEXT_ENV_REPORT = ".inspa-next-env.json";

/** How often a build that names pages it can't make is tried again without them. */
const MORE_TRIES = 3;

/** Never copied into the staged build: build output. */
const NOT_STAGED = new Set([".next", "out"]);

/** The designer's next.config file in `root`, or null when there is none. */
export function findNextConfig(root: string): string | null {
  return NEXT_CONFIGS.find((f) => existsSync(path.join(root, f))) ?? null;
}

/** True when the app at `root` builds with Next: a next.config, or `next` in its dependencies. */
export function isNextApp(root: string): boolean {
  if (findNextConfig(root)) return true;
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    return Boolean(pkg.dependencies?.next ?? pkg.devDependencies?.next);
  } catch {
    return false;
  }
}

/**
 * The `basePath` a snapshot's export needs: the path of `<site>/s/<id>/app`, with no trailing slash, as Next wants it.
 * `https://o.github.io/repo/` gives `/repo/s/<id>/app`; a user site or a custom domain gives `/s/<id>/app`.
 */
export function nextBasePath(siteUrl: string, id: string): string {
  return new URL(`s/${id}/app`, siteUrl.endsWith("/") ? siteUrl : `${siteUrl}/`).pathname;
}

/** The settings the export forces on top of the designer's config. */
export interface NextExportOverrides {
  output: "export";
  basePath: string;
  assetPrefix: string;
  trailingSlash: true;
  productionBrowserSourceMaps: false;
}

export function nextExportOverrides(basePath: string): NextExportOverrides {
  if (basePath && !/^\/[^\s?#]*[^/\s?#]$/.test(basePath)) throw new SnapshotBuildError(`Not a usable basePath for the export: "${basePath}".`);
  return {
    output: "export",
    basePath,
    assetPrefix: basePath,
    trailingSlash: true,
    productionBrowserSourceMaps: false,
  };
}

/**
 * The generated `next.config.mjs` for the staged build. It imports the designer's config (`userConfig`, a file next to
 * it, or null for none), resolves the function form the way Next does (`(phase, ctx)`, possibly async), and returns it
 * with the overrides and `images.unoptimized`. Settings a static export can't serve (`rewrites`, `redirects`,
 * `headers`) are dropped, since Next refuses or warns on them with `output: "export"`.
 */
export function nextWrapperConfig(userConfig: string | null, overrides: NextExportOverrides): string {
  // A config compiled to CommonJS (a transpiled next.config.ts, or Babel's output) keeps its default export under
  // `exports.default` with `__esModule` set; Next unwraps it, and so does the wrapper.
  const load = userConfig
    ? `import * as user from ${JSON.stringify(`./${userConfig}`)};\nconst loaded = user.default ?? user;\nconst base = loaded && loaded.__esModule && "default" in loaded ? loaded.default : loaded;`
    : "const base = {};";
  return `// Generated by inspa for a share-link snapshot. The designer's own config is ${userConfig ?? "absent"}.
import { writeFileSync as inspaWriteFileSync } from "node:fs";
${load}
const overrides = ${JSON.stringify(overrides)};
export default async function inspaSnapshotConfig(phase, ctx) {
  const resolved = typeof base === "function" ? await base(phase, ctx) : await base;
  const config = { ...(resolved ?? {}) };
  delete config.rewrites;
  delete config.redirects;
  delete config.headers;
  // With output: "export" a custom distDir is where the export lands; inspa reads it from out/.
  delete config.distDir;
  // Next inlines config.env into the client bundle: tell the publish scan what it holds.
  inspaWriteFileSync(new URL(${JSON.stringify(`./${NEXT_ENV_REPORT}`)}, import.meta.url), JSON.stringify(config.env ?? {}));
  // A design may be half done, and the copy has parts taken out.
  const typescript = { ...(config.typescript ?? {}), ignoreBuildErrors: true };
  // Every page that can't be made is named at once, not only the first.
  const experimental = { ...(config.experimental ?? {}), prerenderEarlyExit: false };
  // An export has no pages that are half static. "use cache" still means something without them.
  if (config.cacheComponents || experimental.dynamicIO) experimental.useCache = true;
  delete config.cacheComponents;
  delete config.partialPrefetching;
  delete experimental.ppr;
  delete experimental.dynamicIO;
  return { ...config, ...overrides, typescript, experimental, images: { ...(config.images ?? {}), unoptimized: true } };
}
`;
}

/** The Next CLI the app at `root` depends on, resolved the way Node would from it. */
export function resolveNextBin(root: string): string {
  try {
    const req = createRequire(path.join(path.resolve(root), "package.json"));
    const pkgPath = req.resolve("next/package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      bin?: string | Record<string, string>;
    };
    const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.next;
    if (!bin) throw new Error("no bin");
    return path.join(path.dirname(pkgPath), bin);
  } catch {
    throw new SnapshotBuildError(`Couldn't find Next for ${root}. Install the app's dependencies (npm install) and try again.`);
  }
}

export interface NextBuildResult {
  /** The `env` the designer's next.config resolved to: inlined into the bundle whatever the names, so scanned for. */
  env: Record<string, string>;
}

export interface NextBuildOptions {
  root: string;
  outDir: string;
  /** From {@link nextBasePath}. */
  basePath: string;
  /** What is shared: a page with a parameter is made for these (`/invoices/42`). */
  routes?: readonly string[];
  timeoutMs?: number;
}

const TS_CONFIG = /\.[mc]?ts$/;

/** The `type` field of the package.json at `root`, which a `.ts` file's module format follows, as a `.js` file's does. */
function packageType(root: string): "module" | "commonjs" {
  try {
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { type?: unknown };
    return pkg.type === "module" ? "module" : "commonjs";
  } catch {
    return "commonjs";
  }
}

/**
 * A TypeScript next.config as plain JavaScript the wrapper can import: types stripped, nothing type-checked. The
 * module format follows Node's rules for the file's name: `.mts` is ESM, `.cts` CommonJS, and `.ts` follows the
 * package's `type` (CommonJS unless it says `module`), so `__dirname` and `require` keep working in a CommonJS one as
 * they do when Next loads it. A file TypeScript can't parse is refused with the compiler's first error. Other `.ts`
 * files it imports are not transpiled, so such a config fails in the build with Node's error.
 */
export function transpileNextConfig(source: string, fileName: string, type: "module" | "commonjs" = "commonjs"): { code: string; ext: ".mjs" | ".cjs" } {
  const esm = fileName.endsWith(".mts") || (!fileName.endsWith(".cts") && type === "module");
  const out = ts.transpileModule(source, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      module: esm ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      sourceMap: false,
      inlineSourceMap: false,
    },
  });
  const error = out.diagnostics?.find((d) => d.category === ts.DiagnosticCategory.Error);
  if (error)
    throw new SnapshotBuildError(
      `Couldn't read ${fileName} to add the snapshot's export settings: ${ts.flattenDiagnosticMessageText(error.messageText, " ")}. Fix it, then share again.`,
    );
  return { code: `// ${fileName}, transpiled by inspa for a share-link snapshot.\n${out.outputText}`, ext: esm ? ".mjs" : ".cjs" };
}

/**
 * Copy the project at `root` into a fresh folder for the export: no build output or `.git`, `node_modules`,
 * the designer's config renamed and the wrapper written as `next.config.mjs`. Returns the folder; the caller removes it.
 */
export function stageNextProject(root: string, basePath: string): string {
  const abs = path.resolve(root);
  const userConfig = findNextConfig(abs);
  // Transpiled before anything is copied, so a config TypeScript can't read is refused without a staged folder.
  const transpiled =
    userConfig && TS_CONFIG.test(userConfig) ? transpileNextConfig(readFileSync(path.join(abs, userConfig), "utf8"), userConfig, packageType(abs)) : null;
  const overrides = nextExportOverrides(basePath);
  const stage = stageProject(abs, NOT_STAGED);
  try {
    let staged: string | null = null;
    if (userConfig && transpiled) {
      staged = `${USER_CONFIG_BASENAME}${transpiled.ext}`;
      writeFileSync(path.join(stage, staged), transpiled.code);
      rmSync(path.join(stage, userConfig));
    } else if (userConfig) {
      staged = `${USER_CONFIG_BASENAME}${path.extname(userConfig)}`;
      renameSync(path.join(stage, userConfig), path.join(stage, staged));
    }
    writeFileSync(path.join(stage, "next.config.mjs"), nextWrapperConfig(staged, overrides));
    return stage;
  } catch (e) {
    rmSync(stage, { recursive: true, force: true });
    throw e;
  }
}

function runNextBuild(bin: string, stage: string, opts: NextBuildOptions): Promise<{ ok: boolean; log: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, "build"], {
      cwd: stage,
      env: { ...bareBuildEnv(), NEXT_TELEMETRY_DISABLED: "1", NEXT_PRIVATE_OUTPUT_TRACE_ROOT: packagesRoot(opts.root) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    const keep = (d: Buffer) => {
      log = (log + d.toString("utf8")).slice(-100_000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs ?? 180_000);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new SnapshotBuildError(`Couldn't start the build: ${e.message}`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, log, timedOut: signal !== null });
    });
  });
}

/**
 * Export the Next app at `root` for a snapshot and put the static site in `outDir`. The designer's project is never
 * written to: the build runs on {@link stageNextProject}'s copy, which is removed afterwards. Rejects with the build's
 * last output lines on failure.
 */
export async function buildNextApp(opts: NextBuildOptions): Promise<NextBuildResult> {
  const bin = resolveNextBin(opts.root);
  const stage = stageNextProject(opts.root, opts.basePath);
  try {
    makeStatic(stage, opts.routes ?? []);
    // A page that can't be made without the server is known only once Next has tried: it goes, and the rest is built.
    for (let left = MORE_TRIES; ; left--) {
      const { ok, log, timedOut } = await runNextBuild(bin, stage, opts);
      if (ok) break;
      if (timedOut || !left || !dropRoutes(stage, failedRoutes(log)))
        throw new SnapshotBuildError(`The app's export failed${timedOut ? " (timed out)" : ""}:\n${log.trim().split("\n").slice(-12).join("\n")}`);
    }
    const exported = path.join(stage, "out");
    if (!existsSync(exported)) throw new SnapshotBuildError("The app's export finished but wrote no out/ folder.");
    rmSync(opts.outDir, { recursive: true, force: true });
    cpSync(exported, opts.outDir, { recursive: true });
    return { env: readEnvReport(path.join(stage, NEXT_ENV_REPORT)) };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/** The wrapper's {@link NEXT_ENV_REPORT}: every primitive value as a string. A missing report means the config never ran. */
function readEnvReport(file: string): Record<string, string> {
  if (!existsSync(file)) throw new SnapshotBuildError("The app's export finished without loading inspa's next.config wrapper, so its env couldn't be checked.");
  const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> | null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw ?? {})) if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[k] = String(v);
  return out;
}
