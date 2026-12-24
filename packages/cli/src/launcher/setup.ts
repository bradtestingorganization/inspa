/**
 * What Settings and Agents show and change, for a project: how it starts, where its pull requests go, which coding
 * agents are here, signed in and connected, and GitHub. Home (routes/setup.ts) and the project's own editor
 * (../routes/launcher.ts) answer the same requests with {@link setupReply}.
 */
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir, release } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findAgentExecutable, nodeFindAgentDeps } from "@inspa/agents";
import {
  branchBase,
  FigmaError,
  figmaConnected,
  forgetFigmaToken,
  readAgentControls,
  readFigmaDesign,
  saveFigmaToken,
  writeAgentControls,
  writeSettings,
} from "@inspa/core";
import { agentAccounts, isAccountId, SignInRefused, type AgentAccount } from "../agent-sign-in.js";
import { githubAccount } from "../github-account.js";
import { devCommand } from "../attach/start.js";
import { detectProject, nodeDetectFs } from "../detect/index.js";
import { AGENTS, claudePluginOn, codexToml, isAgentName, mcpServerEntry, planAgent, runInitAgent, type AgentName } from "../init-agent.js";
import type { LauncherReply } from "./server.js";
import { OpenError, projectFramework } from "./session.js";
import { projectName } from "../routes/meta.js";

export const SETUP_PATH = "/api/launcher/setup";

const run = (cwd: string, command: string, args: string[]): Promise<string | null> =>
  new Promise((done) => execFile(command, args, { cwd, timeout: 5000, windowsHide: true }, (e, out) => done(e ? null : out.trim())));

const json = (file: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
};

/** The scripts of the project's package.json. */
/** The scripts to choose from, without the hooks npm runs around another one (`predev`, `postbuild`). */
function scriptsOf(root: string): string[] {
  const names = Object.keys((json(path.join(root, "package.json"))?.scripts as Record<string, unknown> | undefined) ?? {});
  return names.filter((n) => !/^(pre|post)/.test(n) || !names.includes(n.replace(/^(pre|post)/, "")));
}

async function branches(root: string): Promise<string[]> {
  const out = await run(root, "git", ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"]);
  const names = (out ?? "").split(/\r?\n/).map((r) => r.replace(/^refs\/(heads|remotes\/origin)\//, ""));
  return [...new Set(names)].filter((n) => n && n !== "HEAD" && !n.startsWith("inspa/")).sort();
}

async function projectSettings(root: string) {
  const { packageManager, devScript } = detectProject(root, nodeDetectFs);
  const command = (script: string) => {
    const { command, args } = devCommand(packageManager, script);
    return [command, ...args].join(" ");
  };
  const all = await branches(root);
  const base = all.length ? await branchBase(root).catch(() => null) : null;
  return {
    path: root,
    name: projectName(root) ?? path.basename(root),
    // An HTML project has no command: Inspa serves its files.
    start: devScript ? { script: devScript.name, choices: scriptsOf(root).map((script) => ({ script, command: command(script) })) } : null,
    base: base ? { branch: base, choices: all.includes(base) ? all : [base, ...all] } : null,
    askPackages: readAgentControls(root).approval.newDependencies,
  };
}

async function save(root: string, body: Record<string, unknown>) {
  const { script, branch, askPackages } = body;
  if (script !== undefined && !scriptsOf(root).includes(String(script))) throw new OpenError(400, "This project's package.json has no such script.");
  if (branch !== undefined && !(await branches(root)).includes(String(branch))) throw new OpenError(400, "This project has no such branch.");
  if (askPackages !== undefined) writeAgentControls(root, { approval: { newDependencies: askPackages } });
  await writeSettings(root, { ...(script !== undefined ? { devScript: script } : {}), ...(branch !== undefined ? { baseBranch: branch } : {}) });
  return projectSettings(root);
}

/** The agent Inspa's own chat runs. */
function chat(accounts: AgentAccount[]) {
  const now = accounts.find((a) => a.inUse);
  if (!now) return { name: "Cursor", state: "ready" as const, detail: "Uses its own sign-in" };
  const state = now.state === "ready" ? ("ready" as const) : now.state === "missing" || now.state === "getting" ? ("missing" as const) : ("sign-in" as const);
  return { name: now.name, state, detail: now.detail };
}

/** What a button on an agent does (../agent-sign-in.ts); each answers with how they all are now. */
async function onAccount(action: string, { agent, code }: Record<string, unknown>): Promise<LauncherReply | null> {
  const accounts = agentAccounts();
  if (!isAccountId(agent)) throw new OpenError(400, "Say which agent.");
  try {
    if (action === "sign-in") accounts.signIn(agent);
    else if (action === "code") accounts.code(agent, String(code ?? ""));
    else if (action === "cancel") accounts.cancel(agent);
    else if (action === "sign-out") await accounts.signOut(agent);
    else if (action === "use") await accounts.use(agent);
    else if (action === "get") accounts.get(agent);
    else if (action === "key") await accounts.addKey(agent, String(code ?? ""));
    else return null;
  } catch (e) {
    throw e instanceof SignInRefused ? new OpenError(e.status, e.message) : e;
  }
  return { body: { accounts: await accounts.list() } };
}

/** Connect, stop waiting or sign out; answers with how it is now. */
async function onGithub(action: string): Promise<LauncherReply | null> {
  const github = githubAccount();
  if (action === "connect") github.connect();
  else if (action === "cancel") github.cancel();
  else if (action === "sign-out") github.signOut();
  else return null;
  return { body: { github: await github.state() } };
}

/** Connect with a token, disconnect, or read the frame a link is to. The token never comes back. */
async function onFigma(action: string, { token, link }: Record<string, unknown>): Promise<LauncherReply | null> {
  try {
    if (action === "read") return { body: { design: await readFigmaDesign(String(link ?? "")) } };
    if (action === "connect") await saveFigmaToken(String(token ?? "").trim());
    else if (action === "disconnect") await forgetFigmaToken();
    else return null;
  } catch (e) {
    if (e instanceof FigmaError) return { status: e.connect ? 401 : 422, body: { error: e.message, ...(e.connect ? { connect: true } : {}) } };
    throw e;
  }
  return { body: { figma: { connected: figmaConnected() } } };
}

const added = (root: string, agent: AgentName): boolean => {
  if (agent === "codex") {
    // Codex reads its servers from the home folder, which Inspa never writes to.
    try {
      return readFileSync(path.join(homedir(), ".codex", "config.toml"), "utf8").includes("[mcp_servers.inspa]");
    } catch {
      return false;
    }
  }
  try {
    return (agent === "claude" && claudePluginOn(root)) || planAgent(root, agent)[0]!.outcome === "unchanged";
  } catch {
    return false; // its config file can't be read: adding says why
  }
};

/** Is the agent on this computer? Its program on PATH, or the folder it keeps in the home folder. */
const here = (agent: AgentName): boolean =>
  existsSync(path.join(homedir(), `.${agent}`)) || (agent !== "cursor" && findAgentExecutable(agent, nodeFindAgentDeps()) !== undefined);

async function agents(root: string | null) {
  const github = (await githubAccount().state()).state;
  const { command, args } = mcpServerEntry();
  const accounts = await agentAccounts().list();
  return {
    chat: chat(accounts),
    accounts,
    github: github === "connected" || github === "missing" ? github : "sign-in",
    own: AGENTS.map((id) => ({ id, state: root && added(root, id) ? "added" : here(id) ? "found" : "missing" })),
    command: [command, ...args].map((w) => (/\s/.test(w) ? `"${w}"` : w)).join(" "),
  };
}

/** Write what connects `agent` to this project. Codex also needs lines the person pastes: `paste`. */
async function add(root: string, agent: unknown) {
  if (typeof agent !== "string" || !isAgentName(agent)) throw new OpenError(400, `"agent" must be one of: ${AGENTS.join(", ")}.`);
  let said = "";
  const code = await runInitAgent({ out: () => {}, err: (t) => void (said += t) }, root, { agent, yes: true });
  if (code !== 0) throw new OpenError(409, said.replace(/^inspa init: /, "").trim());
  return { ...(await agents(root)), ...(agent === "codex" && !added(root, "codex") ? { paste: { file: "~/.codex/config.toml", text: codexToml() } } : {}) };
}

/** Every package Inspa ships or runs on, with the license it names. */
function licenses() {
  const seen = new Map<string, { name: string; version: string; license: string }>();
  const visit = (dir: string) => {
    const pkg = json(path.join(dir, "package.json"));
    for (const name of Object.keys((pkg?.dependencies as Record<string, string> | undefined) ?? {})) {
      if (seen.has(name)) continue;
      for (let at = dir; ; at = path.dirname(at)) {
        const found = path.join(at, "node_modules", name);
        const dep = json(path.join(found, "package.json"));
        if (dep) {
          seen.set(name, { name, version: String(dep.version ?? ""), license: typeof dep.license === "string" ? dep.license : "See the package" });
          visit(found);
          break;
        }
        if (path.dirname(at) === at) break;
      }
    }
  };
  visit(fileURLToPath(new URL("../../", import.meta.url)));
  return { packages: [...seen.values()].filter((p) => !p.name.startsWith("@inspa/")).sort((a, b) => a.name.localeCompare(b.name)) };
}

const SYSTEM: Partial<Record<NodeJS.Platform, string>> = { darwin: "macOS", win32: "Windows", linux: "Linux" };

/** What a problem report says about where Inspa runs: nothing of the person or their projects. */
async function about() {
  const os = (process.platform === "darwin" && (await run(homedir(), "sw_vers", ["-productVersion"]))) || release();
  const version = json(fileURLToPath(new URL("../../package.json", import.meta.url)))?.version;
  return { version: String(version ?? ""), system: `${SYSTEM[process.platform] ?? process.platform} ${os} (${process.arch})` };
}

/** Answer `<SETUP_PATH><action>` for the project at `root` (null: no project yet); null when there is no such action. */
export async function setupReply(root: string | null, method: string, action: string, body: () => Promise<unknown>): Promise<LauncherReply | null> {
  const asked = `${method} ${action}`;
  if (asked === "GET /licenses") return { body: licenses() };
  if (asked === "GET /about") return { body: await about() };
  if (asked === "GET /agents") return { body: await agents(root) };
  if (asked === "GET /accounts") return { body: { accounts: await agentAccounts().list() } };
  if (asked === "GET /github") return { body: { github: await githubAccount().state() } };
  if (asked === "GET /figma") return { body: { figma: { connected: figmaConnected() } } };
  if (asked === "GET ") return { body: { project: root ? await projectSettings(root) : null } };
  if (method === "POST" && action.startsWith("/accounts/"))
    return onAccount(action.slice("/accounts/".length), ((await body()) ?? {}) as Record<string, unknown>);
  if (method === "POST" && action.startsWith("/github/")) return onGithub(action.slice("/github/".length));
  if (method === "POST" && action.startsWith("/figma/")) return onFigma(action.slice("/figma/".length), ((await body()) ?? {}) as Record<string, unknown>);
  if (method !== "POST" || !["", "/agents"].includes(action)) return null;
  if (!root || projectFramework(root) === "unknown") throw new OpenError(400, "Open a project first.");
  const sent = ((await body()) ?? {}) as Record<string, unknown>;
  return { body: action === "" ? { project: await save(root, sent) } : await add(root, sent.agent) };
}
