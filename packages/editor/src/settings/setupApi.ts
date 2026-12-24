import type { FigmaDesign, ModelServiceId } from "@inspa/protocol";

/** What Settings and Agents read and change: packages/cli/src/launcher/setup.ts, on Home and in a project alike. */
export interface ProjectSetup {
  path: string;
  name: string;
  /** The package.json script that starts the app; null: Inspa serves its files. */
  start: { script: string; choices: Array<{ script: string; command: string }> } | null;
  /** The branch pull requests go into; null without git. */
  base: { branch: string; choices: string[] } | null;
  /** A change that adds a package waits for a yes before it is installed. */
  askPackages: boolean;
}

export type OwnAgent = "claude" | "codex" | "cursor";

/** An agent the chat can run (packages/cli/src/agent-sign-in.ts `AgentAccount`). */
export interface AgentAccount {
  id: "claude" | "codex" | "fake" | ModelServiceId;
  name: string;
  /** The chat runs this one. */
  inUse: boolean;
  state: "missing" | "getting" | "signed-out" | "waiting" | "ready" | "unknown" | "no-key";
  /** One line: who is signed in, what is going on, or what is wrong. */
  detail: string;
  /** The last sign-in or download didn't work, or was cancelled. */
  problem?: string;
  /** `waiting`: the sign-in page. */
  url?: string;
  /** `waiting`: the page may show a code, which goes here. */
  takesCode?: boolean;
  /** `missing`: Inspa can get it; else `link` is where to. */
  canGet?: boolean;
  link?: string;
  canSignOut?: boolean;
  /** A model service, on the person's own key (`no-key`: not added). `link` is where to get one. */
  service?: true;
}

export type AccountAction = "sign-in" | "code" | "cancel" | "sign-out" | "use" | "get" | "key";

export interface AgentsSetup {
  /** The agent the chat runs. */
  chat: { name: string; state: "ready" | "sign-in" | "missing"; detail: string };
  accounts: AgentAccount[];
  github: "connected" | "sign-in" | "missing";
  own: Array<{ id: OwnAgent; state: "added" | "found" | "missing" }>;
  /** Connects any other agent. */
  command: string;
  /** What the person still pastes, after adding an agent whose settings are in their home folder. */
  paste?: { file: string; text: string };
}

/** GitHub on this computer (packages/cli/src/github-account.ts). */
export interface GithubAccount {
  /** `missing`: this build can't sign in, and GitHub's own tool isn't here. */
  state: "connected" | "waiting" | "signed-out" | "missing";
  /** `connected` through Inspa, which can sign out. */
  login?: string;
  /** `waiting`: what to type at `url`. */
  code?: string;
  url?: string;
  problem?: string;
}

export type GithubAction = "connect" | "cancel" | "sign-out";

export interface LicenseEntry {
  name: string;
  version: string;
  license: string;
}

export interface SetupApi {
  project(): Promise<{ project: ProjectSetup | null }>;
  save(patch: { script?: string; branch?: string; askPackages?: boolean }): Promise<{ project: ProjectSetup }>;
  agents(): Promise<AgentsSetup>;
  addAgent(agent: OwnAgent): Promise<AgentsSetup>;
  licenses(): Promise<{ packages: LicenseEntry[] }>;
  /** Inspa's version and the system it runs on. */
  about(): Promise<{ version: string; system: string }>;
  accounts(): Promise<AgentAccount[]>;
  onAccount(action: AccountAction, agent: AgentAccount["id"], code?: string): Promise<AgentAccount[]>;
  github(): Promise<GithubAccount>;
  onGithub(action: GithubAction): Promise<GithubAccount>;
  figma(): Promise<{ connected: boolean }>;
  onFigma(action: "connect" | "disconnect", token?: string): Promise<{ connected: boolean }>;
  /** The frame a link is to. Refused with a {@link SetupError}: `connect` when a token is what it takes. */
  readFigma(link: string): Promise<FigmaDesign>;
}

export class SetupError extends Error {
  constructor(
    message: string,
    readonly connect = false,
  ) {
    super(message);
  }
}

/** `project`: the folder to ask Home about. In a project's own editor there is one, so none is named. */
export function createSetupApi(project?: string | null, fetchImpl: typeof fetch = (...a) => fetch(...a)): SetupApi {
  const call = async <T>(action: string, body?: unknown): Promise<T> => {
    const query = project ? `?path=${encodeURIComponent(project)}` : "";
    const res = await fetchImpl(
      `/api/launcher/setup${action}${query}`,
      body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    ).catch(() => {
      throw new Error("Inspa isn't answering. Quit Inspa and start it again.");
    });
    const reply = (await res.json().catch(() => null)) as (T & { error?: string; connect?: boolean }) | null;
    if (!res.ok || !reply) throw new SetupError(reply?.error ?? `Something went wrong (${res.status}). Try again.`, reply?.connect);
    return reply;
  };
  return {
    project: () => call(""),
    save: (patch) => call("", patch),
    agents: () => call("/agents"),
    addAgent: (agent) => call("/agents", { agent }),
    licenses: () => call("/licenses"),
    about: () => call("/about"),
    accounts: () => call<{ accounts: AgentAccount[] }>("/accounts").then((r) => r.accounts),
    onAccount: (action, agent, code) => call<{ accounts: AgentAccount[] }>(`/accounts/${action}`, { agent, ...(code ? { code } : {}) }).then((r) => r.accounts),
    github: () => call<{ github: GithubAccount }>("/github").then((r) => r.github),
    onGithub: (action) => call<{ github: GithubAccount }>(`/github/${action}`, {}).then((r) => r.github),
    figma: () => call<{ figma: { connected: boolean } }>("/figma").then((r) => r.figma),
    onFigma: (action, token) => call<{ figma: { connected: boolean } }>(`/figma/${action}`, token ? { token } : {}).then((r) => r.figma),
    readFigma: (link) => call<{ design: FigmaDesign }>("/figma/read", { link }).then((r) => r.design),
  };
}
