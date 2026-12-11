/**
 * Client workspaces (#1014, master doc › PANEL-Actions › P2-4): a freelancer's or agency's clients, each with its own
 * agent provider, model, cloud account (its "keys") and house rules. Stored per user in
 * `<config dir>/workspaces.json` (the same folder as `settings.json`, user-settings.ts), never in the repo
 * (`.inspa/` or `inspa/`), so one client's account never lands in another client's repo.
 *
 * ```json
 * { "schemaVersion": 1,
 *   "workspaces": [{ "id": "acme", "name": "Acme", "provider": "claude", "model": "opus",
 *                    "rules": "- Visual only; no new colours", "agentProvider": { "kind": "bedrock", ... } }],
 *   "projects": { "/abs/path/to/repo": "acme" } }
 * ```
 *
 * `projects` remembers which workspace each project runs under. While a project is under a workspace, every run
 * uses the workspace's provider, model, house rules and cloud provider in place of the project's (`settings.ts`
 * `resolveAgentSettings`, `rules.ts` `readHouseRules`, `agent/index.ts` `getAgentFor`). A field the workspace
 * leaves out falls back to the project's (provider and model) or the user's own login (cloud provider).
 * `INSPA_AGENT` and the other env overrides still win, as they do over the project's settings.
 *
 * The editor sees only {@link workspacesBody}: id, name, provider, model and a one-line summary of the rules. The
 * cloud provider (account ids, key variable names) never leaves this machine. Read on every run, never cached.
 */
import { readFileSync, realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { userConfigDir } from "./user-settings.js";
import { parseAgentProvider, type AgentProviderConfig } from "@inspa/agents";

export const CLIENT_WORKSPACES_FILE = "workspaces.json";
export const CLIENT_WORKSPACES_SCHEMA_VERSION = 1;

type Env = Readonly<Record<string, string | undefined>>;

/** Where the store lives: `$INSPA_CONFIG_DIR`, `$XDG_CONFIG_HOME/inspa`, … (`userConfigDir`). */
export interface ClientWorkspaceStoreOptions {
  env?: Env;
  platform?: string;
  home?: string;
}

/** One client, as stored. `agentProvider` is the client's own cloud account (#241 shape); it is never sent to the editor. */
export interface ClientWorkspace {
  id: string;
  name: string;
  provider?: string;
  model?: string;
  /** House rules, plain Markdown, used in place of the project's `inspa/rules.md`. */
  rules?: string;
  agentProvider?: AgentProviderConfig;
}

export interface ClientWorkspaceStore {
  workspaces: ClientWorkspace[];
  /** Absolute project root → workspace id. */
  projects: Record<string, string>;
}

/** One client as `GET /api/workspaces` lists it: never a key or the cloud account. */
export interface ClientWorkspaceSummary {
  id: string;
  name: string;
  provider?: string;
  model?: string;
  rulesSummary?: string;
}

export interface ClientWorkspacesBody {
  current: string | null;
  workspaces: ClientWorkspaceSummary[];
}

/** An unknown workspace id, or a bad request body: the route answers 400 with its one-line message. */
export class ClientWorkspaceError extends Error {}

const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
/** The agents a workspace may name: `settings.ts` `PROVIDERS` (not imported: settings.ts imports this file). */
export const CLIENT_WORKSPACE_AGENTS = ["claude", "openai", "fake"] as const;
/** The model ids `settings.ts` accepts. */
const MODEL_ID = /^[A-Za-z0-9][\w.:@/-]{0,99}$/;

export function clientWorkspacesPath(opts: ClientWorkspaceStoreOptions = {}): string {
  const platform = opts.platform ?? process.platform;
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  return join(userConfigDir(opts.env ?? process.env, platform, opts.home ?? homedir()), CLIENT_WORKSPACES_FILE);
}

/** The key a project is remembered under: its real absolute path (a symlinked checkout is the same project). */
export function projectKey(root: string): string {
  const abs = path.resolve(root);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function line(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.replace(/\s+/g, " ").trim();
  return t ? t.slice(0, 200) : undefined;
}

/** One stored workspace, or undefined when it has no usable id and name (a bad entry is skipped, never fatal). */
function parseWorkspace(v: unknown): ClientWorkspace | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const id = typeof o.id === "string" ? o.id.trim() : "";
  const name = line(o.name);
  if (!ID.test(id) || !name) return undefined;
  const out: ClientWorkspace = { id, name };
  // An agent or model runs can't use is dropped, so the editor never shows a client agent that isn't the one running.
  const provider = line(o.provider)?.toLowerCase();
  if (provider && (CLIENT_WORKSPACE_AGENTS as readonly string[]).includes(provider)) out.provider = provider;
  const model = line(o.model);
  if (model && MODEL_ID.test(model)) out.model = model;
  if (typeof o.rules === "string" && o.rules.trim()) out.rules = o.rules;
  if (o.agentProvider !== undefined && o.agentProvider !== null) {
    try {
      out.agentProvider = parseAgentProvider(o.agentProvider);
    } catch {
      // A cloud account that can't be read is dropped from this workspace, never borrowed from another one:
      // runs then use the user's own login, and the doctor reports the saved provider as usual.
    }
  }
  return out;
}

/** Read the store. A missing or unreadable file is an empty store; never throws. */
export function readClientWorkspaces(opts: ClientWorkspaceStoreOptions = {}): ClientWorkspaceStore {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(clientWorkspacesPath(opts), "utf8"));
  } catch {
    return { workspaces: [], projects: {} };
  }
  const o = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  const workspaces: ClientWorkspace[] = [];
  for (const w of Array.isArray(o.workspaces) ? o.workspaces : []) {
    const ws = parseWorkspace(w);
    if (ws && !workspaces.some((x) => x.id === ws.id)) workspaces.push(ws);
  }
  const projects: Record<string, string> = {};
  if (o.projects && typeof o.projects === "object" && !Array.isArray(o.projects)) {
    for (const [root, id] of Object.entries(o.projects as Record<string, unknown>)) {
      if (typeof id === "string" && workspaces.some((w) => w.id === id)) projects[root] = id;
    }
  }
  return { workspaces, projects };
}

/**
 * The id of the workspace `root` is under. A run in an option or lane worktree (`<project>/.inspa/worktrees/<id>`,
 * scheduler.ts, variants) is under its project's workspace.
 */
function workspaceIdFor(store: ClientWorkspaceStore, root: string): string | undefined {
  const key = projectKey(root);
  const own = store.projects[key];
  if (own) return own;
  const m = /^(.*?)[\\/]\.inspa[\\/]worktrees[\\/][^\\/]+$/.exec(key);
  return m ? store.projects[m[1]!] : undefined;
}

/** The workspace the project at `root` runs under, or undefined (the project's own settings and rules apply). */
export function currentClientWorkspace(root: string, opts: ClientWorkspaceStoreOptions = {}): ClientWorkspace | undefined {
  const store = readClientWorkspaces(opts);
  const id = workspaceIdFor(store, root);
  return id ? store.workspaces.find((w) => w.id === id) : undefined;
}

/** The first line of the rules with its list marker dropped, one line for the editor's sheet. */
export function rulesSummary(rules: string | undefined): string | undefined {
  for (const raw of (rules ?? "").split(/\r?\n/)) {
    const t = raw.replace(/^\s*(?:#+|[-*+]|\d+[.)])\s*/, "").trim();
    if (t) return t.length > 120 ? `${t.slice(0, 119).trimEnd()}…` : t;
  }
  return undefined;
}

/** `GET /api/workspaces` for the project at `root`: 200 with an empty list when there are no workspaces. */
export function clientWorkspacesBody(root: string, opts: ClientWorkspaceStoreOptions = {}): ClientWorkspacesBody {
  const store = readClientWorkspaces(opts);
  const id = workspaceIdFor(store, root);
  return {
    current: id ?? null,
    workspaces: store.workspaces.map((w) => {
      const summary = rulesSummary(w.rules);
      return {
        id: w.id,
        name: w.name,
        ...(w.provider ? { provider: w.provider } : {}),
        ...(w.model ? { model: w.model } : {}),
        ...(summary ? { rulesSummary: summary } : {}),
      };
    }),
  };
}

/**
 * Put the project at `root` under workspace `id`, or none (`null`), and save the store. Throws a
 * {@link ClientWorkspaceError} on an id that isn't a known workspace. Every other key in the file is kept.
 */
export async function setCurrentClientWorkspace(root: string, id: unknown, opts: ClientWorkspaceStoreOptions = {}): Promise<ClientWorkspacesBody> {
  if (id !== null && typeof id !== "string") throw new ClientWorkspaceError('"id" must be a workspace id or null');
  const store = readClientWorkspaces(opts);
  if (id !== null && !store.workspaces.some((w) => w.id === id)) throw new ClientWorkspaceError("No client workspace with that id");
  const file = clientWorkspacesPath(opts);
  let current: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) current = parsed as Record<string, unknown>;
  } catch {
    /* a missing or unreadable file starts empty */
  }
  const projects = { ...store.projects };
  const key = projectKey(root);
  if (id === null) delete projects[key];
  else projects[key] = id;
  const out = { ...current, schemaVersion: CLIENT_WORKSPACES_SCHEMA_VERSION, projects };
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFileAtomic(file, JSON.stringify(out, null, 2) + "\n", "utf8", 0o600);
  return clientWorkspacesBody(root, opts);
}
