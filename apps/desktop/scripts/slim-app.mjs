#!/usr/bin/env node
// Make the app's installed packages (bundle-runtime.mjs, resources/app) small: only the code that runs, in few files.
//
//   node apps/desktop/scripts/slim-app.mjs <app folder>
//
// An install holds every file of every package: thousands, most never read. Starting the launcher from it loaded
// about 950 files, the whole TypeScript compiler among them. This
//   1. packs the CLI with the packages it uses (Rolldown, the bundler Vite already brings). Each file Node opens by its
//      path (a route module, an MCP tool, a worker) stays where it was and shares its code through `inspa/dist/chunks/`;
//   2. keeps, of every other package, only the files something can still reach, plus its package.json and licence
//      (the app lists them: launcher/setup.ts, `licenses`).
//
// `import.meta.url` in a packed module still answers the address of the file it came from, so every path the code works
// out from where it is stays right.
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, join, normalize, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { rolldown } from "rolldown";
import { parseAst } from "rolldown/parseAst";

/** Loaded from their own folders at run time, never packed: by name when first needed, or shared with a worker. */
const EXTERNAL = ["typescript", "playwright-core", "@anthropic-ai/claude-agent-sdk", "@openai/codex-sdk"];

/** The files Node opens by path, in the installed `node_modules`. A folder means every module directly in it. */
export const ENTRIES = [
  "inspa/dist/index.js",
  "inspa/dist/launcher/routes",
  "inspa/dist/mcp/tools",
  "inspa/dist/library-bundler-child.js",
  "inspa/dist/stand-in/mysql-server.js",
  "inspa/dist/stand-in/mongo-server.js",
  "inspa/dist/stand-in/appwrite-server.js",
  "inspa/dist/stand-in/firebase-server.js",
  "inspa/dist/proxy/runtime-parser-worker.js",
  "@inspa/core/dist/edit/check-types-worker.js",
  "@inspa/data/dist/register.js",
  "@inspa/data/dist/sample/index.js", // register-sample.cjs opens it by its path
  "@inspa/data/dist/sample/read-app.js",
  // Its date is the build's identity (reach.ts, `buildIdentity`).
  "inspa/dist/launcher/reach.js",
];

/** Files the packed code reads or hands to another program, kept as they are. */
export const KEPT = [
  "inspa/bin",
  "inspa/dist/overlay",
  "inspa/dist/kit",
  "@inspa/data/dist/register-sample.cjs",
  "@inspa/data/dist/sw.bundle.js",
  "@inspa/ui/dist",
  // The sample app gets its own copy of the plugin and what it needs (sample-setup.mjs).
  "@inspa/vite-plugin",
  "@inspa/overlay",
  "@inspa/protocol",
  "playwright-core",
  "typescript/lib/typescript.js",
];

/** Kept when the build made it: only a build with GitHub sign-in on has this one. */
const OPTIONAL = ["inspa/dist/github-client.json"];

/** Parts of kept packages that nothing in the app opens: Playwright's trace viewer and test tools. */
const DROPPED = /^playwright-core\/lib\/vite\//;
const TYPE_LIBRARY = /^typescript\/lib\/lib\.[\w.]*d\.ts$/;
const NOTICE = /^(?:package\.json|(?:licen[sc]e|notice|copying)[^/]*)$/i;

const posix = (p) => p.split(sep).join("/");

function walk(root) {
  const out = [];
  for (const e of readdirSync(root, { withFileTypes: true })) {
    const p = join(root, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/** Where every `import.meta.url` in `code` is, first to last. */
function metaUrls(code) {
  const found = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (node.type === "MemberExpression" && node.object?.type === "MetaProperty" && node.property?.name === "url" && !node.computed) {
      found.push([node.start, node.end]);
      return;
    }
    for (const key in node) if (key !== "type") visit(node[key]);
  };
  visit(parseAst(code));
  return found.sort((a, b) => a[0] - b[0]);
}

const LOADS_TYPESCRIPT = /^const ts = __require\("typescript"\);$/m;

/**
 * TypeScript's compiler is 9 MB of code that the home screen never needs, and every module that uses it loads it on
 * its first line. Here each loads it when it first uses it: `ts.x` becomes `(__ts()).x`.
 */
export function loadTypeScriptLate(code) {
  const line = LOADS_TYPESCRIPT.exec(code);
  if (!line) return code;
  const uses = [];
  const visit = (node, parent, key) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach((n) => visit(n, parent, key));
    if (node.type === "Identifier" && node.name === "ts" && node.start !== line.index + "const ".length) {
      const isName =
        (parent.type === "MemberExpression" && key === "property" && !parent.computed) || (parent.type === "Property" && key === "key" && !parent.shorthand);
      if (isName) return;
      if (parent.type !== "MemberExpression" && parent.type !== "CallExpression")
        throw new Error(`slim-app: \`ts\` is used in a way it can't be loaded late (${parent.type})`);
      uses.push(node.start);
    }
    for (const k in node) if (k !== "type") visit(node[k], node, k);
  };
  visit(parseAst(code), {}, "");
  let out = code;
  for (const at of uses.sort((a, b) => b - a)) out = `${out.slice(0, at)}(__ts())${out.slice(at + 2)}`;
  return out.replace(LOADS_TYPESCRIPT, 'let __tsLoaded;\nconst __ts = () => (__tsLoaded ??= __require("typescript"));');
}

/** Marks each `import.meta.url` with the module it is in, and once the output's place is known writes that address. */
function keepAddresses(modules) {
  return {
    name: "inspa-keep-addresses",
    transform(code, id) {
      if (!/\.[cm]?js$/.test(id)) return null;
      const ours = /[\\/]node_modules[\\/](?:@inspa[\\/][^\\/]+|inspa)[\\/]dist[\\/]/.test(id) && !/[\\/]dist[\\/].*[\\/]node_modules[\\/]/.test(id);
      code = ours ? loadTypeScriptLate(code) : code;
      let out = code;
      if (code.includes("import.meta.url")) {
        const at = JSON.stringify(posix(relative(modules, id)));
        for (const [start, end] of metaUrls(code).reverse()) out = `${out.slice(0, start)}__inspaAddress(${at})${out.slice(end)}`;
      }
      // inspa's own modules only declare things: one whose exports go unused does not run.
      return { code: out, map: null, ...(ours ? { moduleSideEffects: false } : {}) };
    },
    renderChunk(code, chunk) {
      if (!code.includes("__inspaAddress(")) return null;
      const from = dirname(chunk.fileName);
      return code.replace(/__inspaAddress\(\s*(["'`])([^"'`]+)\1\s*\)/g, (_, _quote, file) => {
        const to = relative(from, file);
        return posix(to) === chunk.fileName.split("/").at(-1)
          ? "import.meta.url"
          : `new URL(${JSON.stringify(to.startsWith(".") ? posix(to) : `./${posix(to)}`)}, import.meta.url).href`;
      });
    },
  };
}

function warn(warning, handler) {
  // A name that does not resolve would only fail when the app runs: stop here instead.
  if (warning.code === "UNRESOLVED_IMPORT") throw new Error(warning.message);
  if (warning.code === "CIRCULAR_DEPENDENCY" || warning.code === "EVAL") return;
  handler(warning);
}

/** The entry files as `{ "inspa/dist/index": "<path>" }`. */
function entriesIn(modules) {
  const out = {};
  for (const entry of ENTRIES) {
    const path = join(modules, entry);
    if (!existsSync(path)) throw new Error(`slim-app: ${entry} is not in the install (moved? update ENTRIES)`);
    const files = lstatSync(path).isDirectory()
      ? readdirSync(path)
          .filter((f) => f.endsWith(".js"))
          .map((f) => `${entry}/${f}`)
      : [entry];
    for (const f of files) out[f.replace(/\.js$/, "")] = join(modules, f);
  }
  return out;
}

/** Every file reachable from `from` by import or require, inside `modules`: what a package kept as it is needs. */
async function reachable(modules, from) {
  const ids = new Set();
  const build = await rolldown({
    input: from,
    platform: "node",
    treeshake: false,
    // The project's own bundler, and TypeScript's file, which is kept anyway.
    external: ["typescript", "vite", /^node:/],
    onwarn: (w, handler) => (w.code === "UNRESOLVED_IMPORT" ? undefined : warn(w, handler)),
    plugins: [{ name: "inspa-trace", transform: (_code, id) => void ids.add(id.replace(/^\0/, "").replace(/\?.*$/, "")) }],
  });
  await build.generate({ format: "esm" });
  await build.close();
  const files = [...ids].map((id) => normalize(id)).filter((id) => id.startsWith(modules + sep));
  if (!from.every((f) => files.includes(f))) throw new Error("slim-app: could not tell which files the kept packages need");
  return files;
}

/** Slims the install in `app` in place. Returns the number of files before and after. */
export async function slimApp(app) {
  const modules = realpathSync(join(resolve(app), "node_modules"));
  const before = walk(modules).length;
  const slim = `${modules}.slim`;
  rmSync(slim, { recursive: true, force: true });
  try {
    const build = await rolldown({
      input: entriesIn(modules),
      platform: "node",
      external: EXTERNAL,
      onwarn: warn,
      plugins: [keepAddresses(modules)],
    });
    await build.write({
      dir: slim,
      format: "esm",
      entryFileNames: "[name].js",
      chunkFileNames: "inspa/dist/chunks/[name]-[hash].js",
      // Names stay readable, so an error's stack in a problem report still says where.
      minify: { compress: false, mangle: false, codegen: { removeWhitespace: true } },
    });
    await build.close();

    const keep = new Set();
    for (const kept of [...KEPT, ...OPTIONAL.filter((f) => existsSync(join(modules, f)))]) {
      const path = join(modules, kept);
      if (!existsSync(path)) throw new Error(`slim-app: ${kept} is not in the install (moved? update KEPT)`);
      for (const f of lstatSync(path).isDirectory() ? walk(path) : [path]) keep.add(f);
    }
    const js = (...folders) => [...keep].filter((f) => /\.[cm]?js$/.test(f) && folders.some((d) => f.startsWith(join(modules, d) + sep)));
    const sdks = ["@anthropic-ai/claude-agent-sdk/sdk.mjs", "@openai/codex-sdk/dist/index.js"].map((f) => join(modules, f));
    for (const f of await reachable(modules, [...sdks, ...js("@inspa/vite-plugin", "@inspa/protocol")])) keep.add(f);
    for (const f of walk(modules)) {
      const name = posix(relative(modules, f));
      const inPackage = name
        .split("node_modules/")
        .at(-1)
        .replace(/^(?:@[^/]+\/)?[^/]+\//, "");
      if (NOTICE.test(inPackage) || TYPE_LIBRARY.test(name)) keep.add(f);
    }
    for (const f of keep) {
      const name = relative(modules, f);
      if (DROPPED.test(posix(name)) || existsSync(join(slim, name))) continue;
      mkdirSync(dirname(join(slim, name)), { recursive: true });
      cpSync(f, join(slim, name));
    }
    rmSync(modules, { recursive: true, force: true });
    renameSync(slim, modules);
  } finally {
    rmSync(slim, { recursive: true, force: true });
  }
  return { before, after: walk(modules).length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { before, after } = await slimApp(process.argv[2]);
  console.log(`app: ${before} files, now ${after}`);
}
