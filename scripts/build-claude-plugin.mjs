#!/usr/bin/env node
// Build inspa's Claude Code plugin from what `inspa init --agent claude` writes (#1479, MCP-8).
//
//   node scripts/build-claude-plugin.mjs [--out <dir>] [--check]
//
// The plugin is never kept by hand: the script runs the built CLI's `inspa init --agent claude` in an empty
// temp project and maps every file it writes into the plugin layout (Claude Code plugins reference):
//   .mcp.json                         -> .mcp.json             (the `inspa mcp` server)
//   .claude/settings.json `hooks`     -> hooks/hooks.json
//   .claude/skills/<name>/SKILL.md    -> skills/<name>/SKILL.md
//   .claude/commands/<name>.md        -> commands/<name>.md    (prompts, once init writes them; MCP-5)
//   .claude/agents/<name>.md          -> agents/<name>.md
// plus `.claude-plugin/plugin.json` and a marketplace manifest `.claude-plugin/marketplace.json`, so the
// output folder is both the plugin and a one-plugin marketplace (`/plugin marketplace add <dir>`).
// A file init writes that this map doesn't know fails the build, so the plugin can't silently fall behind.
//
// Output (git-ignored): <out>/inspa/ (the plugin) and <out>/inspa-claude-plugin.zip. Default out: dist/claude-plugin.
// --check validates the result: manifest shapes, `claude plugin validate` when the Claude CLI is on PATH, and that
// the plugin's .mcp.json command starts `inspa mcp` and answers tools/list with the same tools as `inspa mcp` run
// directly (INSPA_AGENT=fake). Needs `npm run build` first.
//
// The plugin is installed on other machines, so its .mcp.json and hooks must say `inspa …` (the published form),
// never this machine's Node and checkout paths. init writes the ON-7 helper's form, which is `inspa …` only when
// `inspa` is on PATH, so init (and the --check run) get a PATH with an `inspa` shim on it: a temp folder holding a
// symlink to this checkout's bin/inspa.js, as the desktop app's "Install the inspa command" installs it (ON-7b).
// Whatever init writes, assemblePlugin also swaps a `<node> <…>/bin/inspa.js` launcher for the published command from
// @inspa/protocol (#1954), and the shape check rejects any absolute path, so a shipped plugin never carries this machine's.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { inspaCommand, inspaCommandParts } from "@inspa/protocol";
import { diffNames, listMcpTools } from "./mcp-stdio.mjs";

export const REPO = fileURLToPath(new URL("..", import.meta.url));
export const CLI_BIN = join(REPO, "packages", "cli", "bin", "inspa.js");
const CLI_PKG = join(REPO, "packages", "cli", "package.json");

export const PLUGIN_NAME = "inspa";
const DESCRIPTION = "Design on your running app with inspa: its MCP tools, skills and edit hooks for Claude Code.";
const HOMEPAGE = "https://inspa.app";

/** Every file under `dir`, as { "posix/relative/path": content }. */
export function readTree(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p).split(sep).join("/")] = readFileSync(p, "utf8");
    }
  };
  walk(dir);
  return out;
}

/** Write { "rel/path": content } under `dir`. */
export function writeTree(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const p = join(dir, ...rel.split("/"));
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
}

const json = (v) => `${JSON.stringify(v, null, 2)}\n`;

// The launcher init writes when inspa isn't on PATH (`@inspa/core`'s resolveInspaLauncher): this Node and the CLI's bin.
const NODE_WORD = /(^|[/\\])node(\.exe)?$/i;
const BIN_WORD = /[/\\]bin[/\\]inspa\.js$/;
const unquote = (w) => (/^".*"$/.test(w) ? w.slice(1, -1).replace(/\\(["\\$`])/g, "$1") : w);

/** `{ command, args }` for an MCP server, with a `<node> <…>/bin/inspa.js` launcher swapped for the published one. */
export function publishedServer(entry) {
  const [first, second, ...rest] = [entry.command, ...entry.args];
  if (NODE_WORD.test(first) && BIN_WORD.test(second ?? "")) return { ...entry, ...inspaCommandParts(rest) };
  return entry;
}

/** A hook command line with a leading `<node> <…>/bin/inspa.js` (quoted or not) swapped for the published command. */
export function publishedCommandLine(line) {
  const m = line.match(/^("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)(?=\s|$)/);
  if (!m || !NODE_WORD.test(unquote(m[1])) || !BIN_WORD.test(unquote(m[2]))) return line;
  return inspaCommand() + line.slice(m[0].length);
}

/** init's .mcp.json with every server in the published form. */
function publishedMcpJson(content) {
  const doc = JSON.parse(content);
  for (const [name, entry] of Object.entries(doc.mcpServers ?? {})) doc.mcpServers[name] = publishedServer(entry);
  return json(doc);
}

/** init's hooks with every hook command in the published form. */
function publishedHooks(hooks) {
  const out = {};
  for (const [event, list] of Object.entries(hooks))
    out[event] = list.map((e) => ({
      ...e,
      hooks: (e.hooks ?? []).map((h) => (typeof h.command === "string" ? { ...h, command: publishedCommandLine(h.command) } : h)),
    }));
  return out;
}

/**
 * Map what `inspa init --agent claude` wrote (relative path -> content) to the plugin's files.
 * Pure, so the mapping is unit-tested; throws on a file it doesn't know.
 */
export function assemblePlugin(initFiles, { version, license }) {
  const out = {};
  const unknown = [];
  for (const [rel, content] of Object.entries(initFiles)) {
    let m;
    if (rel === ".mcp.json") out[".mcp.json"] = publishedMcpJson(content);
    else if (rel === ".claude/settings.json") {
      const doc = JSON.parse(content);
      const other = Object.keys(doc).filter((k) => k !== "hooks");
      if (other.length) throw new Error(`init wrote .claude/settings.json keys a plugin can't carry: ${other.join(", ")}`);
      if (doc.hooks) out["hooks/hooks.json"] = json({ hooks: publishedHooks(doc.hooks) });
    } else if ((m = rel.match(/^\.claude\/skills\/([^/]+)\/SKILL\.md$/))) out[`skills/${m[1]}/SKILL.md`] = content;
    else if ((m = rel.match(/^\.claude\/commands\/([^/]+\.md)$/))) out[`commands/${m[1]}`] = content;
    else if ((m = rel.match(/^\.claude\/agents\/([^/]+\.md)$/))) out[`agents/${m[1]}`] = content;
    else unknown.push(rel);
  }
  if (unknown.length) throw new Error(`init --agent claude wrote files the plugin build doesn't map (add them to assemblePlugin): ${unknown.join(", ")}`);
  if (!out[".mcp.json"]) throw new Error("init --agent claude wrote no .mcp.json");
  const author = { name: "inspa", url: HOMEPAGE };
  out[".claude-plugin/plugin.json"] = json({
    name: PLUGIN_NAME,
    version,
    description: DESCRIPTION,
    author,
    homepage: HOMEPAGE,
    license,
    keywords: ["design", "mcp", "ui", "canvas"],
  });
  out[".claude-plugin/marketplace.json"] = json({
    name: PLUGIN_NAME,
    owner: author,
    metadata: { description: "inspa's Claude Code plugin." },
    plugins: [{ name: PLUGIN_NAME, source: "./", description: DESCRIPTION, version, homepage: HOMEPAGE }],
  });
  return out;
}

/** An absolute path (POSIX or Windows, quoted or not): a shipped plugin must not carry the build machine's. */
const isMachinePath = (w) => /^"?(\/|[A-Za-z]:[/\\]|\\\\)/.test(w);

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** Shape checks for the built plugin (the schema check CI runs when the Claude CLI isn't there). Returns problems. */
export function checkPluginShape(files) {
  const problems = [];
  const parse = (rel) => {
    try {
      return JSON.parse(files[rel]);
    } catch (e) {
      problems.push(`${rel}: ${files[rel] === undefined ? "missing" : `not JSON (${e.message})`}`);
      return null;
    }
  };
  const plugin = parse(".claude-plugin/plugin.json");
  if (plugin) {
    if (!KEBAB.test(plugin.name ?? "")) problems.push(`plugin.json: name "${plugin.name}" isn't kebab-case`);
    if (!SEMVER.test(plugin.version ?? "")) problems.push(`plugin.json: version "${plugin.version}" isn't semver`);
    if (typeof plugin.description !== "string" || !plugin.description) problems.push("plugin.json: description missing");
  }
  const market = parse(".claude-plugin/marketplace.json");
  if (market) {
    if (!KEBAB.test(market.name ?? "")) problems.push("marketplace.json: name isn't kebab-case");
    if (!market.owner?.name) problems.push("marketplace.json: owner.name missing");
    const entry = Array.isArray(market.plugins) ? market.plugins.find((p) => p.name === plugin?.name) : null;
    if (!entry) problems.push("marketplace.json: plugins[] doesn't list the plugin");
    else if (entry.source !== "./") problems.push(`marketplace.json: plugin source is "${entry.source}", expected "./"`);
  }
  const mcp = parse(".mcp.json");
  const server = mcp?.mcpServers?.inspa;
  if (mcp && (!server || typeof server.command !== "string" || !Array.isArray(server.args)))
    problems.push(".mcp.json: mcpServers.inspa needs command and args");
  else if (server && ![server.command, ...server.args].join(" ").match(/\binspa mcp\b/))
    problems.push(`.mcp.json: inspa server runs "${server.command} ${server.args.join(" ")}", not inspa mcp`);
  else if (server && [server.command, ...server.args].some(isMachinePath))
    problems.push(`.mcp.json: inspa server runs "${server.command} ${server.args.join(" ")}", a path on the build machine`);
  if (files["hooks/hooks.json"] !== undefined) {
    const hooks = parse("hooks/hooks.json");
    for (const [event, list] of Object.entries(hooks?.hooks ?? {})) {
      if (!Array.isArray(list)) problems.push(`hooks.json: ${event} isn't an array`);
      else
        for (const e of list)
          if (!Array.isArray(e.hooks) || e.hooks.some((h) => h.type !== "command" || !h.command))
            problems.push(`hooks.json: a ${event} entry has a hook without type "command" and a command`);
          else
            for (const h of e.hooks)
              if (!/\binspa hook\b/.test(h.command)) problems.push(`hooks.json: a ${event} hook runs "${h.command}", not inspa hook`);
              else if (isMachinePath(h.command.split(" ")[0])) problems.push(`hooks.json: a ${event} hook runs "${h.command}", a path on the build machine`);
    }
  }
  const skills = Object.keys(files).filter((r) => /^skills\/[^/]+\/SKILL\.md$/.test(r));
  if (!skills.length) problems.push("no skills/<name>/SKILL.md");
  for (const rel of skills) {
    const fm = files[rel].match(/^---\n([\s\S]*?)\n---\n/);
    if (!fm || !/^name: \S/m.test(fm[1]) || !/^description: \S/m.test(fm[1])) problems.push(`${rel}: front matter needs name and description`);
  }
  return problems;
}

/**
 * A temp folder with an `inspa` symlink to this checkout's CLI, the shape of the desktop app's shim (ON-7b). Not a
 * `node_modules/.bin`: the ON-7 helper skips those, since npm puts them on PATH for its scripts only.
 */
export function makeInspaShimDir() {
  const dir = mkdtempSync(join(tmpdir(), "inspa-plugin-shim-"));
  symlinkSync(CLI_BIN, join(dir, "inspa"));
  return dir;
}

/** `env` with `dir` first on PATH. */
export const withPathDir = (env, dir) => ({ ...env, PATH: env.PATH ? `${dir}${delimiter}${env.PATH}` : dir });

/** Run the built CLI's `init --agent claude` in an empty project, with `inspa` on PATH, and return what it wrote. */
export function runInit(project, shimDir) {
  if (!existsSync(join(REPO, "packages", "cli", "dist"))) throw new Error("packages/cli isn't built: run `npm run build` first");
  execFileSync(process.execPath, [CLI_BIN, "init", "--agent", "claude", "--yes"], {
    cwd: project,
    // Not this person's Claude Code settings: with the plugin on there, init writes nothing.
    env: withPathDir({ ...process.env, INSPA_AGENT: "fake", CLAUDE_CONFIG_DIR: join(project, "no-settings") }, shimDir),
    stdio: "pipe",
  });
  return readTree(project);
}

/** A temp project whose `npx inspa` resolves to this checkout's CLI, as an installed `inspa` would. */
export function makeProjectWithLocalInspa() {
  const project = mkdtempSync(join(tmpdir(), "inspa-plugin-project-"));
  writeFileSync(join(project, "package.json"), json({ name: "plugin-check", private: true, devDependencies: { inspa: "*" } }));
  mkdirSync(join(project, "node_modules", ".bin"), { recursive: true });
  symlinkSync(join(REPO, "packages", "cli"), join(project, "node_modules", "inspa"), "dir");
  symlinkSync(CLI_BIN, join(project, "node_modules", ".bin", "inspa"));
  return project;
}

export function build(outDir) {
  const { version, license } = JSON.parse(readFileSync(CLI_PKG, "utf8"));
  const initDir = mkdtempSync(join(tmpdir(), "inspa-plugin-init-"));
  const shimDir = makeInspaShimDir();
  try {
    const files = assemblePlugin(runInit(initDir, shimDir), { version, license: license.startsWith("SEE LICENSE") ? "FSL-1.1-ALv2" : license });
    const pluginDir = join(outDir, PLUGIN_NAME);
    rmSync(pluginDir, { recursive: true, force: true });
    writeTree(pluginDir, files);
    const zip = join(outDir, "inspa-claude-plugin.zip");
    rmSync(zip, { force: true });
    execFileSync("zip", ["-qrX", zip, "."], { cwd: pluginDir });
    return { pluginDir, zip, files };
  } finally {
    rmSync(initDir, { recursive: true, force: true });
    rmSync(shimDir, { recursive: true, force: true });
  }
}

export async function check({ pluginDir, files }) {
  const problems = checkPluginShape(files);
  if (problems.length) throw new Error(`plugin manifest check failed:\n  ${problems.join("\n  ")}`);
  console.log("ok: plugin.json, marketplace.json, .mcp.json, hooks.json and skills have the plugin shape");
  let claude = null;
  try {
    claude = execFileSync("claude", ["--version"], { stdio: "pipe" }).toString().trim();
  } catch {
    // No Claude CLI on PATH (CI): the shape check stands in.
  }
  if (claude) {
    execFileSync("claude", ["plugin", "validate", pluginDir], { stdio: "inherit" });
    console.log(`ok: claude plugin validate (${claude})`);
  } else console.log("skip: claude plugin validate (Claude CLI not on PATH; the shape check above stands in)");

  const project = makeProjectWithLocalInspa();
  // The plugin's command is `inspa mcp`: run it as a machine with the shim installed would.
  const shimDir = makeInspaShimDir();
  const env = withPathDir({ ...process.env, INSPA_AGENT: "fake", npm_config_yes: "false", npm_config_offline: "true" }, shimDir);
  try {
    const server = JSON.parse(files[".mcp.json"]).mcpServers.inspa;
    const viaPlugin = await listMcpTools(server.command, server.args, { cwd: project, env });
    const direct = await listMcpTools(process.execPath, [CLI_BIN, "mcp", "--root", project], { cwd: project, env });
    const { missing, extra } = diffNames(direct, viaPlugin);
    if (!direct.length || missing.length || extra.length)
      throw new Error(`tools differ: plugin is missing [${missing}] and adds [${extra}] (direct listed ${direct.length})`);
    console.log(
      `ok: the plugin's .mcp.json (\`${server.command} ${server.args.join(" ")}\`) lists the same ${viaPlugin.length} tools as \`inspa mcp\`: ${viaPlugin.join(", ")}`,
    );
  } finally {
    rmSync(project, { recursive: true, force: true });
    rmSync(shimDir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--out");
  const outDir = at >= 0 ? args[at + 1] : join(REPO, "dist", "claude-plugin");
  mkdirSync(outDir, { recursive: true });
  const built = build(outDir);
  console.log(`built ${relative(process.cwd(), built.pluginDir) || "."} (${Object.keys(built.files).length} files) and ${relative(process.cwd(), built.zip)}`);
  for (const rel of Object.keys(built.files).sort()) console.log(`  ${rel}`);
  if (args.includes("--check")) {
    check(built).catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
  }
}
