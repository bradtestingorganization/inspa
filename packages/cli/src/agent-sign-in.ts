/**
 * The coding agents the chat can run, Claude Code and Codex, and the model services the person added with a key
 * (agents `model-services.ts`; those run in Claude Code): is each one here, is it signed in, and which is in use.
 * Everything about an account is done by the agent's own program, started here and never through a shell:
 *
 *   status    `claude auth status` (JSON)    `codex login status`
 *   sign in   `claude auth login`            `codex login`
 *   sign out  `claude auth logout`           `codex logout`
 *
 * The login opens the browser itself and prints the page's address; Claude Code may also ask for a code the page
 * shows, which goes to its stdin and nowhere else. Inspa never reads the agents' credential files, and nothing they
 * print is logged. A failed login's last line is shown with addresses, the code and anything like a key taken out.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import {
  agentDataDir,
  bundledAgentPath,
  checkServiceKey,
  CLAUDE_INSTALL_HINT,
  CODEX_INSTALL_HINT,
  fetchClaudeCode,
  fetchCodexInstaller,
  fetchServiceModels,
  findAgentExecutable,
  firstModel,
  MODEL_SERVICES,
  nodeFindAgentDeps,
  signInHint,
  type FindAgentDeps,
} from "@inspa/agents";
import {
  agentInUse,
  claudeSignInStatus,
  nodeDoctorDeps,
  openaiSignInStatus,
  readAgentChoice,
  readModelService,
  userConfigDir,
  userSettingsPath,
  writeAgentChoice,
  writeModelService,
  type AgentChoice,
  type DoctorDeps,
} from "@inspa/core";
import { isModelService, MODEL_SERVICE_IDS, MODEL_SERVICE_NAMES, type AgentInstall, type AgentSignInEvent, type ModelServiceId } from "@inspa/protocol";
import { createRedactor } from "./diagnose/redact.js";

/** Why something was refused: the HTTP status and one line for the person. */
export class SignInRefused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type ProgramId = "claude" | "codex" | "fake";
export type AccountId = ProgramId | ModelServiceId;

/** One agent, as Home, Agents and the message box show it. */
export interface AgentAccount {
  id: AccountId;
  name: string;
  /** The chat runs this one. */
  inUse: boolean;
  /** `no-key`: a model service that isn't added. */
  state: "missing" | "getting" | "signed-out" | "waiting" | "ready" | "unknown" | "no-key";
  /** One line: who is signed in, what is going on, or what is wrong. */
  detail: string;
  /** The last sign-in or download didn't work, or was cancelled. */
  problem?: string;
  /** `waiting`: the sign-in page, for when the browser didn't open. */
  url?: string;
  /** `waiting`: the agent takes a code the page may show. */
  takesCode?: boolean;
  /** `missing`: Inspa can get it. Otherwise `link` is where to. */
  canGet?: boolean;
  link?: string;
  canSignOut?: boolean;
  /** A model service, which runs on the person's key. `link` is where to get one. */
  service?: true;
}

export interface AgentAccountsOptions {
  deps?: Pick<DoctorDeps, "env" | "readFile" | "platform" | "homeDir">;
  findDeps?: FindAgentDeps;
  /** Where the copy an SDK ships with is. */
  bundled?: (bin: "claude" | "codex") => string | undefined;
  fetch?: typeof fetch;
  /** How long a sign-in may take: a person is signing in in a browser. Default 10 minutes. */
  timeoutMs?: number;
}

export interface AgentAccounts {
  list(): Promise<AgentAccount[]>;
  /** The agent in use, in the words of `GET /api/setup`. */
  current(): Promise<{ agent: string; signIn: { signedIn: boolean; message: string; fix?: string } | null; install: AgentInstall | null }>;
  install(id: AccountId): AgentInstall | null;
  /** Start the agent's own login. `done` settles when it ended; how it went is in `list`. */
  signIn(id: AccountId, opts?: { apiKey?: string; publish?: (event: AgentSignInEvent) => void }): { done: Promise<void> };
  /** The code the sign-in page showed. */
  code(id: AccountId, code: string): void;
  /** Stop a sign-in or a download. */
  cancel(id: AccountId): void;
  signOut(id: AccountId): Promise<void>;
  /** Check a model service's key, save it, and run the chat with that service. */
  addKey(id: AccountId, key: string): Promise<void>;
  /** Run the chat with this one from now on. */
  use(id: AccountId): Promise<void>;
  get(id: AccountId): void;
  close(): void;
}

const TOOLS = {
  claude: {
    name: "Claude Code",
    agent: "claude",
    status: ["auth", "status"],
    login: ["auth", "login"],
    logout: ["auth", "logout"],
    link: "https://code.claude.com/docs/en/setup",
    missing: CLAUDE_INSTALL_HINT,
    settings: claudeSignInStatus,
  },
  codex: {
    name: "Codex",
    agent: "openai",
    status: ["login", "status"],
    login: ["login"],
    logout: ["logout"],
    link: "https://learn.chatgpt.com/docs/codex/cli",
    missing: CODEX_INSTALL_HINT,
    settings: openaiSignInStatus,
  },
} as const;
type ToolId = keyof typeof TOOLS;
const IDS: ToolId[] = ["claude", "codex"];

export const accountOf = (agent: string): AccountId | undefined =>
  agent === "openai" || agent === "codex" ? "codex" : agent === "claude" || agent === "fake" || isModelService(agent) ? agent : undefined;

/** The name a run is started by and credited to. */
const agentOf = (id: AccountId): AgentChoice | "fake" => (id === "codex" ? "openai" : id);

export const isAccountId = (id: unknown): id is AccountId => id === "claude" || id === "codex" || id === "fake" || isModelService(id);

export const GET_CLAUDE_CODE = { id: "get-claude-code", label: "Get Claude Code" } as const;

/** Is the agent's program on this computer: the person's own, Inspa's copy, or the one its SDK ships with. */
export function agentInstallInfo(agent: string, find: FindAgentDeps, bundled: (bin: ToolId) => string | undefined): AgentInstall | null {
  // A model service runs in Claude Code.
  const id = isModelService(agent) ? "claude" : accountOf(agent);
  if (!id || id === "fake" || isModelService(id)) return null;
  const found = findAgentExecutable(id, find);
  if (found) return { state: "installed", source: found.source, path: found.path };
  if (bundled(id)) return { state: "installed", source: "bundled" };
  return { state: "not-installed", message: TOOLS[id].missing, ...(id === "claude" ? { action: GET_CLAUDE_CODE } : {}) };
}

// eslint-disable-next-line no-control-regex
const plain = (text: string) => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

interface Started {
  child: ChildProcess;
  /** Everything printed, and how it ended (null: it was stopped or never started). */
  done: Promise<{ code: number | null; out: string }>;
  stop(): void;
}

/** Start `bin` with no shell; `stop` ends it and what it started. */
function start(bin: string, args: string[], opts: { env: NodeJS.ProcessEnv; cwd?: string; onOutput?: (all: string) => void }): Started {
  const group = process.platform !== "win32";
  const child = spawn(bin, args, {
    env: opts.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    detached: group,
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
  });
  let out = "";
  const read = (chunk: Buffer) => {
    out = (out + plain(chunk.toString("utf8"))).slice(-20_000);
    opts.onOutput?.(out);
  };
  child.stdout.on("data", read);
  child.stderr.on("data", read);
  child.stdin.on("error", () => {});
  const kill = (signal: NodeJS.Signals) => {
    try {
      if (group && child.pid) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      // It has ended.
    }
  };
  let last: NodeJS.Timeout | undefined;
  const stop = () => {
    kill("SIGTERM");
    // One that won't stop would leave the sign-in waiting for good.
    last ??= setTimeout(() => kill("SIGKILL"), 3000).unref();
  };
  process.once("exit", stop);
  const done = new Promise<{ code: number | null; out: string }>((resolve) => {
    child.once("error", () => resolve({ code: null, out }));
    child.once("close", (code) => resolve({ code, out }));
  }).finally(() => {
    clearTimeout(last);
    process.off("exit", stop);
  });
  return { child, done, stop };
}

type Status = { state: "ready" | "signed-out" | "unknown"; detail: string; canSignOut?: boolean };

/** `claude auth status`: the account is shown only when it names one. */
function claudeStatus(out: string): Status | null {
  let said: { loggedIn?: unknown; authMethod?: unknown; email?: unknown };
  try {
    said = JSON.parse(out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1)) as typeof said;
  } catch {
    return null;
  }
  if (said.loggedIn === false) return { state: "signed-out", detail: "Not signed in" };
  if (said.loggedIn !== true) return null;
  const who = typeof said.email === "string" && said.email ? `Signed in as ${said.email}` : "Signed in";
  return { state: "ready", detail: said.authMethod === "claude.ai" ? `${who}, on your own plan` : who, canSignOut: true };
}

/** `codex login status` names how, never who, and prints part of a key: only the "how" is taken from it. */
function codexStatus(out: string): Status | null {
  if (/not logged in/i.test(out)) return { state: "signed-out", detail: "Not signed in" };
  if (!/logged in/i.test(out)) return null;
  return { state: "ready", detail: /chatgpt/i.test(out) ? "Signed in with ChatGPT, on your own plan" : "Signed in with a key", canSignOut: true };
}

const mb = (n: number) => `${(n / 1048576).toFixed(0)} MB`;

interface Login {
  run: Started;
  stopped?: "cancelled" | "timed-out";
  url?: string;
  takesCode: boolean;
  sent?: string;
}
interface Download {
  abort: AbortController;
  received: number;
  total?: number;
  version?: string;
}

export function createAgentAccounts(opts: AgentAccountsOptions = {}): AgentAccounts {
  const deps = opts.deps ?? nodeDoctorDeps();
  const env = deps.env as NodeJS.ProcessEnv;
  const find = opts.findDeps ?? nodeFindAgentDeps(agentDataDir(userConfigDir(deps.env, deps.platform, deps.homeDir)));
  // INSPA_NO_BUNDLED_AGENT=1 acts like the desktop build, which has none (e2e).
  const bundled = opts.bundled ?? ((bin: ToolId) => (env.INSPA_NO_BUNDLED_AGENT === "1" ? undefined : bundledAgentPath(bin)));
  const where = { env: deps.env, ...(deps.platform ? { platform: deps.platform } : {}), ...(deps.homeDir ? { home: deps.homeDir } : {}) };
  const keysAt = { ...where, readFile: deps.readFile };
  const settingsFile = userSettingsPath(deps.env, deps.platform, deps.homeDir);
  const redact = createRedactor({ env });

  const logins = new Map<ToolId, Login>();
  const downloads = new Map<ToolId, Download>();
  const problems = new Map<ToolId, string>();
  const known = new Map<ToolId, { at: number; status: Promise<Status> }>();

  const inUse = () => agentInUse(deps);
  const tool = (id: AccountId): ToolId => {
    if (id === "fake") throw new SignInRefused(409, "The fake agent has nothing to set up.");
    return isModelService(id) ? "claude" : id;
  };
  const binOf = (id: ToolId) => findAgentExecutable(id, find)?.path ?? bundled(id);
  const mustHave = (id: ToolId) => {
    const bin = binOf(id);
    if (!bin) throw new SignInRefused(409, `${TOOLS[id].name} isn't on this computer yet.`);
    return bin;
  };

  const askTool = async (id: ToolId): Promise<Status> => {
    const { name, status, settings } = TOOLS[id];
    // A company's cloud account, or a key set for this computer: only Inspa's own settings file is read for it.
    const set = settings({ ...deps, readFile: (file: string) => (file === settingsFile ? deps.readFile(file) : undefined) } as DoctorDeps);
    if (set.signedIn) return { state: "ready", detail: set.provider ? `Signed in through ${set.provider}` : "Uses the key set up on this computer" };
    if (set.message) return { state: "unknown", detail: `${set.message} ${set.fix ?? ""}`.trim() };
    const bin = binOf(id);
    const failed: Status = { state: "unknown", detail: `Couldn't ask ${name} if you are signed in. It may need an update.` };
    if (!bin) return failed;
    const run = start(bin, [...status], { env, ...(deps.homeDir ? { cwd: deps.homeDir } : {}) });
    run.child.stdin?.end();
    const timer = setTimeout(run.stop, 15_000);
    const { out } = await run.done;
    clearTimeout(timer);
    return (id === "claude" ? claudeStatus(out) : codexStatus(out)) ?? failed;
  };
  /** Asked again after 2 s, so several places that ask at once start the program once. */
  const statusOf = (id: ToolId, fresh = false): Promise<Status> => {
    const now = known.get(id);
    if (!fresh && now && Date.now() - now.at < 2000) return now.status;
    const status = askTool(id);
    known.set(id, { at: Date.now(), status });
    return status;
  };

  /** A model service: ready with a key, once Claude Code, which runs it, is here. */
  const serviceAccount = (id: ModelServiceId, claude: AgentAccount): AgentAccount => {
    const { keyUrl, about } = MODEL_SERVICES[id];
    const base = { id, name: MODEL_SERVICE_NAMES[id], inUse: inUse() === id, service: true as const, link: keyUrl };
    if (!readModelService(id, keysAt)) return { ...base, state: "no-key", detail: about };
    if (claude.state === "getting") return { ...base, state: "getting", detail: claude.detail };
    if (claude.state === "missing") {
      const { problem } = claude;
      return {
        ...base,
        state: "missing",
        detail: "It runs in Claude Code, which isn't on this computer yet",
        canGet: true,
        canSignOut: true,
        ...(problem ? { problem } : {}),
      };
    }
    return { ...base, state: "ready", detail: "Runs on your own key", canSignOut: true };
  };

  const canGet = (id: ToolId) => id === "claude" || process.platform !== "win32";

  const account = async (id: ToolId): Promise<AgentAccount> => {
    const { name, agent, link } = TOOLS[id];
    const base = { id, name, inUse: inUse() === agent };
    const problem = problems.get(id);
    const down = downloads.get(id);
    if (down) {
      const how = down.total ? `: ${mb(down.received)} of ${mb(down.total)}` : "";
      return { ...base, state: "getting", detail: `Getting ${name}${how}` };
    }
    const login = logins.get(id);
    if (login) {
      return {
        ...base,
        state: "waiting",
        detail: login.sent ? "Checking the code" : login.url ? "Finish signing in in your browser" : "Opening your browser",
        ...(login.url ? { url: login.url } : {}),
        ...(login.takesCode && !login.sent ? { takesCode: true } : {}),
      };
    }
    if (!binOf(id)) return { ...base, state: "missing", detail: "Not on this computer yet", canGet: canGet(id), link, ...(problem ? { problem } : {}) };
    const s = await statusOf(id);
    if (s.state === "ready") problems.delete(id);
    return { ...base, ...s, ...(problem && s.state !== "ready" ? { problem } : {}) };
  };

  /** The fake agent (tests) is signed out while its fail file says so. */
  const fakeAccount = (): AgentAccount => {
    const file = env.INSPA_FAKE_FAIL_FILE?.trim();
    const out = !!file && deps.readFile(file)?.trim() === "auth";
    return { id: "fake", name: "Fake agent", inUse: true, state: out ? "signed-out" : "ready", detail: out ? "Not signed in" : "Runs without signing in" };
  };

  const list = async (): Promise<AgentAccount[]> => {
    if (inUse() === "fake") return [fakeAccount()];
    const programs = await Promise.all(IDS.map(account));
    const all = [...programs, ...MODEL_SERVICE_IDS.map((id) => serviceAccount(id, programs[0]!))];
    // Nobody chose yet, and only the other one is ready: that is the one to run.
    const other = all.find((a) => !a.inUse && a.state === "ready");
    const now = all.find((a) => a.inUse);
    if (!env.INSPA_AGENT?.trim() && readAgentChoice(where) === undefined && other && (now?.state === "missing" || now?.state === "signed-out")) {
      await writeAgentChoice(agentOf(other.id) as AgentChoice, where);
      return all.map((a) => ({ ...a, inUse: a === other }));
    }
    return all;
  };

  const install = (account: AccountId): AgentInstall | null => {
    if (account === "fake") return null;
    const id = tool(account);
    const down = downloads.get(id);
    const action = id === "claude" ? { action: GET_CLAUDE_CODE } : {};
    if (down) {
      const { received, total, version } = down;
      const message = `Getting ${TOOLS[id].name}${total ? `: ${mb(received)} of ${mb(total)}` : ""}.`;
      return { state: "downloading", message, received, ...(total ? { total } : {}), ...(version ? { version } : {}) };
    }
    const now = agentInstallInfo(TOOLS[id].agent, find, bundled);
    const problem = problems.get(id);
    return problem && now?.state === "not-installed" ? { state: "failed", message: problem, ...action } : now;
  };

  /** What went wrong, from the last thing the agent said. */
  const reason = (id: ToolId, out: string, login: Login): string => {
    const { name } = TOOLS[id];
    const line = out
      .split(/\r?\n/)
      .map((l) => l.replace(/^.*paste code[^>]*>\s*/i, "").trim())
      .filter((l) => l && !/https?:\/\//.test(l) && !/^(warning:|opening browser|if (the|your) browser)/i.test(l))
      .at(-1);
    if (!line) return `${name} didn't finish signing you in. Try again.`;
    const said = login.sent ? line.split(login.sent).join("…") : line;
    return `${name} says: ${redact(said).slice(0, 240)}`;
  };

  const signIn: AgentAccounts["signIn"] = (account, { apiKey, publish } = {}) => {
    const tell = (state: AgentSignInEvent["state"], more: { url?: string; message?: string } = {}) =>
      publish?.({ type: "agent.signin", agent: agentOf(account), state, ...more });
    if (account === "fake") {
      const file = env.INSPA_FAKE_FAIL_FILE?.trim();
      if (file) rmSync(file, { force: true });
      tell("signed-in", { message: "Signed in." });
      return { done: Promise.resolve() };
    }
    if (isModelService(account)) throw new SignInRefused(400, `Add your ${MODEL_SERVICE_NAMES[account]} key instead.`);
    const id = account;
    if (logins.has(id)) throw new SignInRefused(409, `You are already signing in to ${TOOLS[id].name}.`);
    if (apiKey && id === "claude") {
      throw new SignInRefused(400, "Claude Code takes a key only from ANTHROPIC_API_KEY. Use Sign in to sign in with your Claude account.");
    }
    const bin = mustHave(id);
    problems.delete(id);
    tell("started");
    const login: Login = {
      takesCode: false,
      run: start(bin, apiKey ? ["login", "--with-api-key"] : [...TOOLS[id].login], {
        env,
        ...(deps.homeDir ? { cwd: deps.homeDir } : {}),
        onOutput: (all) => {
          const url = /https:\/\/[^\s"'<>]+(?=\s)/.exec(all)?.[0];
          if (url && !login.url && !apiKey) {
            login.url = url;
            tell("waiting", { url });
          }
          if (/paste (the )?code/i.test(all)) login.takesCode = true;
        },
      }),
    };
    // Only on stdin, so the key is in no process list.
    if (apiKey) login.run.child.stdin?.end(`${apiKey}\n`);
    logins.set(id, login);
    const timer = setTimeout(
      () => {
        login.stopped = "timed-out";
        login.run.stop();
      },
      opts.timeoutMs ?? 10 * 60_000,
    );
    const finish = async () => {
      const { code, out } = await login.run.done;
      clearTimeout(timer);
      // Ask the agent itself: it is signed in when it says so.
      const now = await statusOf(id, true);
      if (now.state === "ready") {
        const used = accountOf(inUse());
        // They chose this one by signing in to it, unless the one in use works.
        if (!env.INSPA_AGENT?.trim() && used !== id && !(await works(used))) await use(id);
      } else if (login.stopped === "cancelled") problems.set(id, "You cancelled signing in.");
      else if (login.stopped === "timed-out") problems.set(id, "Signing in took too long. Try again.");
      else if (code === null) problems.set(id, `Couldn't start ${TOOLS[id].name}. Check again, or get it again.`);
      else problems.set(id, reason(id, apiKey ? out.split(apiKey).join("…") : out, login));
      logins.delete(id);
      if (now.state === "ready") tell("signed-in", { message: now.detail });
      else tell("failed", { message: problems.get(id)! });
    };
    return {
      done: finish().catch(() => {
        logins.delete(id);
        problems.set(id, `${TOOLS[id].name} didn't finish signing you in. Try again.`);
      }),
    };
  };

  /** Can the chat run with it as things are? */
  const works = async (id: AccountId | undefined): Promise<boolean> => {
    if (!id || id === "fake" || !binOf(tool(id))) return false;
    return isModelService(id) ? !!readModelService(id, keysAt) : (await statusOf(id as ToolId)).state === "ready";
  };

  const use = async (id: AccountId): Promise<void> => {
    const agent = agentOf(id);
    const name = isModelService(id) ? MODEL_SERVICE_NAMES[id] : TOOLS[tool(id)].name;
    if (isModelService(id) && !readModelService(id, keysAt)) throw new SignInRefused(409, `Add your ${name} key first.`);
    const pinned = env.INSPA_AGENT?.trim();
    if (pinned && inUse() !== agent)
      throw new SignInRefused(409, `Inspa was started to use another agent, so it can't switch to ${name}. Start it again without INSPA_AGENT.`);
    await writeAgentChoice(agent as AgentChoice, where);
  };

  const get = (account: AccountId): void => {
    const id = tool(account);
    if (downloads.has(id) || binOf(id)) return;
    if (!canGet(id)) throw new SignInRefused(409, `Get ${TOOLS[id].name} from its own site, then check again.`);
    problems.delete(id);
    const down: Download = { abort: new AbortController(), received: 0 };
    downloads.set(id, down);
    const common = { env, signal: down.abort.signal, ...(opts.fetch ? { fetch: opts.fetch } : {}) };
    const work =
      id === "claude"
        ? fetchClaudeCode({
            ...common,
            dataDir: find.dataDir ?? agentDataDir(userConfigDir(deps.env, deps.platform, deps.homeDir)),
            onProgress: (p) => Object.assign(down, p),
          })
        : fetchCodexInstaller(common).then(async ({ file, remove }) => {
            // OpenAI's own installer: it checks what it downloads and puts Codex in ~/.local/bin.
            const run = start("/bin/sh", [file], { env: { ...env, CODEX_NON_INTERACTIVE: "1" } });
            run.child.stdin?.end();
            down.abort.signal.addEventListener("abort", run.stop, { once: true });
            const { code } = await run.done;
            remove();
            if (code !== 0 || !binOf(id)) throw new Error("Codex didn't install. Check your connection and try again, or get it from OpenAI's site.");
          });
    void work
      .then(
        () => undefined,
        (e: Error) => void (down.abort.signal.aborted || problems.set(id, e.message)),
      )
      .finally(() => {
        if (downloads.get(id) === down) downloads.delete(id);
        known.delete(id);
      });
  };

  const addKey = async (id: AccountId, text: string): Promise<void> => {
    if (!isModelService(id)) throw new SignInRefused(400, "This agent signs in instead of taking a key.");
    const name = MODEL_SERVICE_NAMES[id];
    const key = text.trim();
    if (!/^[\x21-\x7e]{8,500}$/.test(key)) throw new SignInRefused(400, `That doesn't look like a key. Copy all of it from ${name}.`);
    const get = { ...(opts.fetch ? { fetch: opts.fetch } : {}), signal: AbortSignal.timeout(20_000) };
    const checked = await checkServiceKey(id, key, get);
    if (!checked.ok) throw new SignInRefused(400, checked.message);
    const models = await fetchServiceModels(id, checked.address, get);
    const before = readModelService(id, keysAt);
    const offered = models ?? MODEL_SERVICES[id].models;
    const keep = before && offered.some((m) => m.id === before.model) ? before.model : firstModel(id, offered);
    await writeModelService(id, { key, address: checked.address, model: keep, models: offered, readAt: models ? Date.now() : 0 }, keysAt);
    // They chose it by adding it.
    if (!env.INSPA_AGENT?.trim()) await use(id);
  };

  const accounts: AgentAccounts = {
    list,
    addKey,
    install,
    signIn,
    use,
    get,
    async current() {
      const agent = inUse();
      const id = accountOf(agent);
      if (!id) return { agent, signIn: null, install: null };
      const now = (await list()).find((a) => a.inUse);
      const used = now ? agentOf(now.id) : agent;
      if (now?.id === "fake" && now.state === "ready") return { agent: used, signIn: null, install: null };
      const signedIn = now?.state === "ready";
      const fix = used === "claude" || used === "openai" ? signInHint(used) : isModelService(used) ? "Add your key to go on." : "Sign in to go on.";
      return { agent: used, signIn: { signedIn, message: now?.detail ?? "", ...(signedIn ? {} : { fix }) }, install: install(now?.id ?? id) };
    },
    code(account, code) {
      const login = logins.get(tool(account));
      const text = code.trim();
      if (!login?.takesCode || login.sent) throw new SignInRefused(409, "No code is needed now. Sign in again if the page still shows one.");
      if (!text || /\s/.test(text) || text.length > 2000) throw new SignInRefused(400, "That doesn't look like the code. Copy all of it from the page.");
      login.sent = text;
      login.run.child.stdin?.write(`${text}\n`);
    },
    cancel(account) {
      const id = tool(account);
      const login = logins.get(id);
      if (login && !login.stopped) {
        login.stopped = "cancelled";
        login.run.stop();
      }
      downloads.get(id)?.abort.abort();
      downloads.delete(id);
    },
    async signOut(account) {
      if (isModelService(account)) return writeModelService(account, null, keysAt);
      const id = tool(account);
      const run = start(mustHave(id), [...TOOLS[id].logout], { env, ...(deps.homeDir ? { cwd: deps.homeDir } : {}) });
      run.child.stdin?.end();
      const timer = setTimeout(run.stop, 30_000);
      await run.done;
      clearTimeout(timer);
      problems.delete(id);
      if ((await statusOf(id, true)).state === "ready") throw new SignInRefused(502, `${TOOLS[id].name} is still signed in. Try again.`);
    },
    close() {
      for (const id of IDS) accounts.cancel(id);
    },
  };
  return accounts;
}

let shared: AgentAccounts | undefined;
/** This process's: a sign-in started in Settings is the one the message box shows. */
export const agentAccounts = (): AgentAccounts => (shared ??= createAgentAccounts());
