#!/usr/bin/env node
// Build inspa.mcpb, the Claude Desktop extension (#1479, MCP-8).
//
//   node scripts/build-mcpb.mjs [--out <dir>] [--check]
//
// The bundle is a manifest plus a tiny launcher: Claude Desktop asks for the project folder (`user_config`) and
// runs `node server/index.js --root <folder>`, which starts `inspa mcp --root <folder>` with the project's own
// inspa (node_modules/.bin/inspa). It never falls back to `npx -y inspa`: that would fetch whatever the registry
// serves under the name, so a folder without inspa gets a message instead. Packed with the pinned `mcpb pack` and
// checked with `mcpb validate`; nothing is added to package.json (the pinned CLI comes through npx).
// --check also runs the packed launcher against a temp project and compares its tools/list with `inspa mcp` run
// directly (INSPA_AGENT=fake). Needs `npm run build` first. Output (git-ignored): <out>/inspa.mcpb, default dist/claude-plugin.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { CLI_BIN, makeProjectWithLocalInspa, REPO, writeTree } from "./build-claude-plugin.mjs";
import { diffNames, listMcpTools } from "./mcp-stdio.mjs";

/** The `mcpb` CLI, pinned so CI and releases pack with the same version. */
export const MCPB = "@anthropic-ai/mcpb@2.1.2";

const LAUNCHER = `#!/usr/bin/env node
// inspa's Claude Desktop extension: start \`inspa mcp --root <project folder>\` over stdio.
// Uses the project's own inspa (the version it pinned); never downloads one.
"use strict";
const { spawn } = require("node:child_process");
const { existsSync } = require("node:fs");
const path = require("node:path");

const at = process.argv.indexOf("--root");
const root = at >= 0 ? process.argv[at + 1] : "";
if (!root || root.includes("\${")) {
  process.stderr.write("inspa: choose your project folder in the extension's settings.\\n");
  process.exit(2);
}
const win = process.platform === "win32";
const local = path.join(root, "node_modules", ".bin", win ? "inspa.cmd" : "inspa");
if (!existsSync(local)) {
  process.stderr.write(\`inspa: \${root} has no inspa installed (node_modules/.bin/inspa). Add inspa to the project, then restart the extension.\\n\`);
  process.exit(2);
}
const cmd = local;
const child = spawn(cmd, ["mcp", "--root", root], { cwd: root, stdio: "inherit", shell: win });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("error", (err) => {
  process.stderr.write(\`inspa: couldn't start \${cmd}: \${err.message}\\n\`);
  process.exit(1);
});
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
`;

/** manifest.json for the bundle (MCPB manifest 0.3). */
export function mcpbManifest({ version }) {
  return {
    manifest_version: "0.3",
    name: "inspa",
    display_name: "inspa",
    version,
    description: "Design on your running app: inspa's MCP tools for Claude Desktop.",
    long_description:
      "Connects Claude to inspa in one project folder: read the canvas, tokens and components, resolve elements to source, take screenshots, make options and record steps. Needs Node.js and inspa installed in the project; it runs the project's own inspa.",
    author: { name: "inspa", url: "https://inspa.app" },
    homepage: "https://inspa.app",
    license: "FSL-1.1-ALv2",
    keywords: ["design", "ui", "canvas", "react"],
    server: {
      type: "node",
      entry_point: "server/index.js",
      mcp_config: {
        command: "node",
        args: ["${__dirname}/server/index.js", "--root", "${user_config.project_folder}"],
        env: {},
      },
    },
    user_config: {
      project_folder: {
        type: "directory",
        title: "Project folder",
        description: "The app you design on with inspa (the folder with its package.json).",
        required: true,
      },
    },
    compatibility: { platforms: ["darwin", "win32", "linux"], runtimes: { node: ">=20.0.0" } },
  };
}

const npx = (args, opts = {}) => execFileSync(process.platform === "win32" ? "npx.cmd" : "npx", ["-y", MCPB, ...args], { stdio: "pipe", ...opts }).toString();

export function build(outDir) {
  const { version } = JSON.parse(readFileSync(join(REPO, "packages", "cli", "package.json"), "utf8"));
  const stage = mkdtempSync(join(tmpdir(), "inspa-mcpb-"));
  const manifest = mcpbManifest({ version });
  writeTree(stage, { "manifest.json": `${JSON.stringify(manifest, null, 2)}\n`, "server/index.js": LAUNCHER });
  console.log(npx(["validate", join(stage, "manifest.json")]).trim());
  const out = join(outDir, "inspa.mcpb");
  rmSync(out, { force: true });
  console.log(npx(["pack", stage, out]).trim());
  return { stage, out, manifest };
}

export async function check({ stage, out, manifest }) {
  const info = npx(["info", out]);
  console.log(info.trim());
  const unpacked = mkdtempSync(join(tmpdir(), "inspa-mcpb-unpacked-"));
  const project = makeProjectWithLocalInspa();
  const env = { ...process.env, INSPA_AGENT: "fake" };
  try {
    npx(["unpack", out, unpacked]);
    // Claude Desktop substitutes ${__dirname} and ${user_config.*} in mcp_config; do the same.
    const args = manifest.server.mcp_config.args.map((a) => a.replace("${__dirname}", unpacked).replace("${user_config.project_folder}", project));
    const viaBundle = await listMcpTools(manifest.server.mcp_config.command, args, { cwd: unpacked, env });
    const direct = await listMcpTools(process.execPath, [CLI_BIN, "mcp", "--root", project], { cwd: project, env });
    const { missing, extra } = diffNames(direct, viaBundle);
    if (!direct.length || missing.length || extra.length) throw new Error(`tools differ: bundle is missing [${missing}] and adds [${extra}]`);
    console.log(`ok: inspa.mcpb's manifest (\`node server/index.js --root <project_folder>\`) lists the same ${viaBundle.length} tools as \`inspa mcp\``);
  } finally {
    rmSync(unpacked, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--out");
  const outDir = at >= 0 ? args[at + 1] : join(REPO, "dist", "claude-plugin");
  mkdirSync(outDir, { recursive: true });
  const built = build(outDir);
  console.log(`built ${relative(process.cwd(), built.out)}`);
  console.log(`manifest server.mcp_config: ${JSON.stringify(built.manifest.server.mcp_config)}`);
  console.log(`manifest user_config: ${JSON.stringify(built.manifest.user_config)}`);
  const done = args.includes("--check") ? check(built) : Promise.resolve(rmSync(built.stage, { recursive: true, force: true }));
  done.catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
