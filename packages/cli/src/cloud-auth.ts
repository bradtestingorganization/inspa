/**
 * `inspa login` / `inspa logout` / `inspa whoami` (#665): sign the CLI in to Inspa
 * Cloud so `inspa share` can upload review packets.
 *
 * login: `POST <cloud>/api/cli/login/start` → open `<cloud>/cli/login?code=…` in the browser →
 * the signed-in user clicks Allow → poll `POST /api/cli/login/poll {code}` until it returns a
 * personal access token named "Inspa CLI on <hostname>". The code lasts 10 minutes, once.
 *
 * The token lives in the user's config dir (`~/.config/inspa/credentials.json`, mode 0600;
 * `$XDG_CONFIG_HOME`, `%APPDATA%` on Windows, or `$INSPA_CONFIG_DIR` override it), never in
 * the project. logout revokes it on the server (`DELETE /api/tokens/current`) and deletes the file.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname as osHostname } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_CLOUD_URL = "http://localhost:4500";

/** Cloud's endpoint for the signed UI bundle (#1062, `cloud-bundle.ts`; private Cloud repo, which enforces payment). */
export const CLOUD_BUNDLE_PATH = "/api/ui-bundle";

export const LOGIN_HELP = `Usage: inspa login [--cloud <url>] [--no-open]

Sign the Inspa CLI in to Inspa Cloud. Opens a page in your browser that asks
"Allow the Inspa CLI on <this computer>?"; once you click Allow, the CLI stores a
personal access token in ~/.config/inspa/credentials.json (readable only by you).
The link works for 10 minutes, once.

Options:
      --cloud <url>  Inspa Cloud to sign in to (default: $INSPA_CLOUD_URL, else ${DEFAULT_CLOUD_URL})
      --no-open      Don't open the browser, just print the link
  -h, --help         Show this help
`;

export const LOGOUT_HELP = `Usage: inspa logout

Revoke this computer's Inspa Cloud token on the server and delete it from
~/.config/inspa/credentials.json.
`;

export const WHOAMI_HELP = `Usage: inspa whoami

Print the Inspa Cloud you are signed in to, your account and your workspaces.
`;

export type CloudCommand = "login" | "logout" | "whoami";

export interface CloudArgs {
  help: boolean;
  cloud?: string;
  open: boolean;
}

export class CloudUsageError extends Error {}

export function parseCloudArgs(command: CloudCommand, argv: readonly string[]): CloudArgs {
  const opts: CloudArgs = { help: false, open: true };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    const eq = raw.indexOf("=");
    const name = raw.startsWith("--") && eq > 0 ? raw.slice(0, eq) : raw;
    const inline = raw.startsWith("--") && eq > 0 ? raw.slice(eq + 1) : undefined;
    const loginOnly = () => {
      if (command !== "login") throw new CloudUsageError(`Unknown option for inspa ${command}: ${name}`);
    };
    switch (name) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "--cloud": {
        loginOnly();
        const v = inline ?? argv[++i];
        if (v === undefined || v === "" || (inline === undefined && v.startsWith("-"))) throw new CloudUsageError("Option --cloud needs a value");
        opts.cloud = v;
        break;
      }
      case "--no-open":
        loginOnly();
        opts.open = false;
        break;
      default:
        throw new CloudUsageError(name.startsWith("-") ? `Unknown option: ${name}` : `Unexpected argument: ${name}`);
    }
  }
  return opts;
}

/** `https://cloud.example.com/` → `https://cloud.example.com`; throws on non-http(s) URLs. */
export function normalizeCloudUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CloudUsageError(`--cloud must be a URL like https://cloud.example.com (got "${raw}")`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new CloudUsageError(`--cloud must be an http(s) URL (got "${raw}")`);
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

// ---------------------------------------------------------------- credentials file

export interface Credentials {
  cloud: string;
  token: string;
  tokenId: string;
  tokenName: string;
  user: { id: string; name: string | null; email: string | null };
  createdAt: string;
}

export type Env = Readonly<Record<string, string | undefined>>;

/** The per-user config dir: $INSPA_CONFIG_DIR, else $XDG_CONFIG_HOME/inspa, %APPDATA%\inspa, ~/.config/inspa. */
export function configDir(env: Env = process.env, platform: NodeJS.Platform = process.platform, home: string = homedir()): string {
  if (env.INSPA_CONFIG_DIR) return env.INSPA_CONFIG_DIR;
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, "inspa");
  if (platform === "win32" && env.APPDATA) return join(env.APPDATA, "inspa");
  return join(home, ".config", "inspa");
}

export const credentialsPath = (env: Env = process.env) => join(configDir(env), "credentials.json");

export function readCredentials(file: string): Credentials | null {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  try {
    const c = JSON.parse(raw) as Partial<Credentials>;
    return typeof c.cloud === "string" && typeof c.token === "string" ? (c as Credentials) : null;
  } catch {
    return null;
  }
}

/** Write atomically with mode 0600 (dir 0700), so the token is never readable by others, even briefly. */
export function writeCredentials(file: string, creds: Credentials): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(creds, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

// ---------------------------------------------------------------- commands

export interface CloudIO {
  out: (text: string) => void;
  err: (text: string) => void;
}

export interface CloudDeps {
  env?: Env;
  fetch?: typeof fetch;
  openBrowser?: (url: string) => void;
  sleep?: (ms: number) => Promise<void>;
  hostname?: () => string;
}

export class CloudError extends Error {}

export interface ApiReply {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- ad-hoc JSON from Cloud
  body: any;
}

/** One request to Cloud. Throws {@link CloudError} when Cloud can't be reached (or doesn't answer within `timeoutMs`). */
export async function api(
  deps: CloudDeps,
  cloud: string,
  method: string,
  path: string,
  opts: { body?: unknown; token?: string; timeoutMs?: number } = {},
): Promise<ApiReply> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(`${cloud}${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
    });
  } catch (e) {
    const why = e instanceof Error && e.cause instanceof Error ? e.cause.message : e instanceof Error ? e.message : String(e);
    throw new CloudError(`Can't reach Inspa Cloud at ${cloud} (${why}). Is the URL right? (--cloud <url>)`);
  }
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  return { status: res.status, body };
}

const messageOf = (r: ApiReply) => (r.body && typeof r.body.message === "string" ? r.body.message : `HTTP ${r.status}`);
const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const display = (u: Credentials["user"]) => (u.name && u.email ? `${u.name} <${u.email}>` : (u.name ?? u.email ?? u.id));

/** Shared argument handling: help, usage errors and CloudError → exit codes. */
async function command(name: CloudCommand, help: string, argv: readonly string[], io: CloudIO, body: (args: CloudArgs) => Promise<number>): Promise<number> {
  let args: CloudArgs;
  try {
    args = parseCloudArgs(name, argv);
    if (args.help) {
      io.out(help);
      return 0;
    }
    if (args.cloud !== undefined) args.cloud = normalizeCloudUrl(args.cloud);
  } catch (e) {
    if (e instanceof CloudUsageError) {
      io.err(`${e.message}\n\n${help}`);
      return 1;
    }
    throw e;
  }
  try {
    return await body(args);
  } catch (e) {
    if (e instanceof CloudError) {
      io.err(`inspa ${name}: ${e.message}\n`);
      return 1;
    }
    throw e;
  }
}

/** A device-flow sign-in Cloud started (`POST /api/cli/login/start`): the link to open, its code, how often to poll and when it ends. */
export interface LoginStart {
  cloud: string;
  code: string;
  url: string;
  expiresAt: string;
  intervalMs: number;
  /** When the code stops working (ms since epoch). */
  deadline: number;
}

/** One poll of a sign-in (`POST /api/cli/login/poll`). On `approved` the token is already saved. */
export type LoginPoll =
  | { status: "pending" }
  | { status: "approved"; creds: Credentials; file: string }
  /** The code ran out: past its deadline (`message` absent) or Cloud said so (410/404, its `message`). */
  | { status: "expired"; message?: string }
  | { status: "cancelled" }
  | { status: "failed"; message: string };

/** The Cloud `inspa login` talks to by default: $INSPA_CLOUD_URL, else {@link DEFAULT_CLOUD_URL}. */
export const defaultCloud = (env: Env = process.env) => normalizeCloudUrl(env.INSPA_CLOUD_URL || DEFAULT_CLOUD_URL);

/** Start a sign-in on `cloud` for this computer. Throws {@link CloudError} when Cloud can't be reached or refuses. */
export async function startLogin(deps: CloudDeps, cloud: string): Promise<LoginStart> {
  const host = (deps.hostname ?? osHostname)() || "unknown computer";
  const started = await api(deps, cloud, "POST", "/api/cli/login/start", { body: { hostname: host.slice(0, 64) } });
  if (started.status !== 201 || typeof started.body?.code !== "string") {
    throw new CloudError(`Inspa Cloud at ${cloud} couldn't start a sign-in: ${messageOf(started)}`);
  }
  const { code, url, expiresAt } = started.body as { code: string; url: string; expiresAt: string };
  const deadline = new Date(expiresAt).getTime() || Date.now() + 10 * 60_000;
  return { cloud, code, url, expiresAt: new Date(deadline).toISOString(), intervalMs: Math.max(1, Number(started.body.interval) || 2) * 1000, deadline };
}

/**
 * Ask Cloud once whether the sign-in was allowed. When it was, write the credentials file (replacing, and revoking best
 * effort, an older login's token). Throws {@link CloudError} only when Cloud can't be reached.
 */
export async function pollLogin(deps: CloudDeps, start: LoginStart): Promise<LoginPoll> {
  const env = deps.env ?? process.env;
  const r = await api(deps, start.cloud, "POST", "/api/cli/login/poll", { body: { code: start.code } });
  if (r.status === 200 && r.body?.status === "approved") {
    const file = credentialsPath(env);
    const previous = readCredentials(file);
    const creds: Credentials = {
      cloud: start.cloud,
      token: r.body.secret,
      tokenId: r.body.token.id,
      tokenName: r.body.token.name,
      user: r.body.user,
      createdAt: new Date().toISOString(),
    };
    writeCredentials(file, creds);
    // Replacing an older login: revoke its token too, best effort, so it doesn't linger.
    if (previous && previous.token !== creds.token) {
      await api(deps, previous.cloud, "DELETE", "/api/tokens/current", { token: previous.token }).catch(() => undefined);
    }
    return { status: "approved", creds, file };
  }
  if (r.status === 200 && r.body?.status === "pending") return Date.now() > start.deadline + 30_000 ? { status: "expired" } : { status: "pending" };
  if (r.status === 403) return { status: "cancelled" };
  if (r.status === 410 || r.status === 404) return { status: "expired", message: messageOf(r) };
  return { status: "failed", message: messageOf(r) };
}

export function runLogin(argv: readonly string[], io: CloudIO, deps: CloudDeps = {}): Promise<number> {
  return command("login", LOGIN_HELP, argv, io, async (args) => {
    const env = deps.env ?? process.env;
    const start = await startLogin(deps, args.cloud ?? defaultCloud(env));
    const { cloud, url } = start;
    io.out(`${args.open ? "Opening this link in your browser" : "Open this link in your browser"} to sign in:\n\n  ${url}\n\n`);
    if (args.open) (deps.openBrowser ?? (() => {}))(url);
    io.out(`Waiting for you to click Allow (the link works for 10 minutes)...\n`);
    const sleep = deps.sleep ?? sleepMs;
    for (;;) {
      const r = await pollLogin(deps, start);
      switch (r.status) {
        case "approved":
          io.out(`Signed in to ${cloud} as ${display(r.creds.user)}.\nToken "${r.creds.tokenName}" saved to ${r.file}.\n`);
          return 0;
        case "pending":
          await sleep(start.intervalMs);
          continue;
        case "cancelled":
          throw new CloudError("Sign-in was cancelled in the browser. Nothing was saved.");
        case "expired":
          throw new CloudError(r.message ? `${r.message} Nothing was saved.` : "The sign-in link expired. Run `inspa login` again.");
        case "failed":
          throw new CloudError(`Sign-in failed: ${r.message}`);
      }
    }
  });
}

/** What signing out did: nothing to do, the token revoked (or already revoked), or the file deleted but the token not revoked. */
export type SignOutResult =
  | { status: "not-signed-in" }
  | { status: "revoked" | "already-revoked"; creds: Credentials; file: string }
  | { status: "not-revoked"; creds: Credentials; file: string; why: string };

/** Revoke this computer's token on Cloud (`DELETE /api/tokens/current`) and delete the credentials file either way. */
export async function signOut(deps: CloudDeps = {}): Promise<SignOutResult> {
  const file = credentialsPath(deps.env ?? process.env);
  const creds = readCredentials(file);
  if (!creds) return { status: "not-signed-in" };
  let revoked: ApiReply | null = null;
  let unreachable = "";
  try {
    revoked = await api(deps, creds.cloud, "DELETE", "/api/tokens/current", { token: creds.token });
  } catch (e) {
    if (!(e instanceof CloudError)) throw e;
    unreachable = e.message;
  }
  rmSync(file, { force: true });
  if (revoked?.status === 204) return { status: "revoked", creds, file };
  if (revoked?.status === 401) return { status: "already-revoked", creds, file };
  return { status: "not-revoked", creds, file, why: unreachable || messageOf(revoked!) };
}

export function runLogout(argv: readonly string[], io: CloudIO, deps: CloudDeps = {}): Promise<number> {
  return command("logout", LOGOUT_HELP, argv, io, async () => {
    const r = await signOut(deps);
    if (r.status === "not-signed-in") {
      io.out("Not signed in to Inspa Cloud. Nothing to do.\n");
      return 0;
    }
    const { creds, file } = r;
    if (r.status !== "not-revoked") {
      io.out(
        `Signed out of ${creds.cloud}: token "${creds.tokenName}" ${r.status === "revoked" ? "revoked" : "was already revoked"} and deleted from ${file}.\n`,
      );
      return 0;
    }
    io.err(
      `inspa logout: deleted ${file}, but couldn't revoke the token on ${creds.cloud} (${r.why}).\n` +
        `It keeps working until it is revoked: delete "${creds.tokenName}" (${creds.tokenId}) with DELETE /api/tokens/${creds.tokenId} while signed in.\n`,
    );
    return 1;
  });
}

export function runWhoami(argv: readonly string[], io: CloudIO, deps: CloudDeps = {}): Promise<number> {
  return command("whoami", WHOAMI_HELP, argv, io, async () => {
    const creds = readCredentials(credentialsPath(deps.env ?? process.env));
    if (!creds) {
      io.err("Not signed in to Inspa Cloud. Run `inspa login`.\n");
      return 1;
    }
    const r = await api(deps, creds.cloud, "GET", "/api/me", { token: creds.token });
    if (r.status === 401) throw new CloudError(`Your token for ${creds.cloud} was revoked or expired. Run \`inspa login\` again.`);
    if (r.status !== 200 || !r.body?.user) throw new CloudError(`Couldn't load your account from ${creds.cloud}: ${messageOf(r)}`);
    const user = r.body.user as Credentials["user"];
    const workspaces = (r.body.workspaces ?? []) as { name: string; slug: string; role: string }[];
    const lines = [`Signed in to ${creds.cloud} as ${display(user)}`, `Token: ${creds.tokenName}`, ""];
    if (workspaces.length) {
      lines.push("Workspaces:");
      for (const w of workspaces) lines.push(`  ${w.slug}  ${w.name} (${w.role})`);
    } else lines.push("No workspaces yet.");
    io.out(`${lines.join("\n")}\n`);
    return 0;
  });
}

/** What the editor may know about the Inspa Cloud sign-in (Ink v8: Share and the "you" avatar). Never the token. */
export interface CloudStatus {
  signedIn: boolean;
  cloud?: string;
  user?: { name: string | null; email: string | null };
  workspaces?: Array<{ slug: string; name: string; role: string }>;
  /** The account's plan (#1062): only "paid" mounts the Cloud bundle (#953). Absent when Cloud didn't answer. */
  plan?: "free" | "paid";
  /** Set when the account couldn't be read (offline, revoked): the editor says so, the sign-in still shows. */
  error?: string;
  /**
   * Set when signing in would fix it (#1789): signed out, or the token was revoked or expired. The editor offers its own
   * Sign in (`POST /api/cloud/sign-in`); no message here names a terminal command.
   */
  signIn?: true;
}

/** Plain words for a token Cloud no longer accepts (revoked, or expired), for the editor. */
export const SIGN_IN_ENDED = "Your inspa Cloud sign-in was revoked or has expired. Sign in again.";

/** Plan names Cloud may use that are not paid. Anything else Cloud names (paid, team, trial, enterprise…) is paid. */
const FREE_PLANS = new Set(["", "free", "none", "expired", "canceled", "cancelled"]);

const isPaidName = (v: unknown) => typeof v === "string" && !FREE_PLANS.has(v.trim().toLowerCase());

/**
 * Whether Cloud's `GET /api/me` answer is a paid account (#1062). Cloud's contract lives in the private Cloud repo; this
 * reads the account's `plan` (top level, or on `user`/`account`), or `paid: true`, or any workspace whose `plan` is
 * paid (Cloud is billed per workspace; a trial counts as paid for its 7 days). Anything unknown is free: the bundle
 * only mounts on a clear yes, and payment is enforced by Cloud's bundle endpoint either way.
 */
export function planOf(me: unknown): "free" | "paid" {
  if (!me || typeof me !== "object") return "free";
  const m = me as { plan?: unknown; paid?: unknown; user?: { plan?: unknown }; account?: { plan?: unknown }; workspaces?: unknown };
  if (m.paid === true) return "paid";
  if ([m.plan, m.user?.plan, m.account?.plan].some(isPaidName)) return "paid";
  const ws = Array.isArray(m.workspaces) ? (m.workspaces as Array<{ plan?: unknown } | null>) : [];
  return ws.some((w) => isPaidName(w?.plan)) ? "paid" : "free";
}

/** The sign-in from the credentials file, and the account's workspaces from Cloud (`GET /api/me`) when it answers. */
export async function cloudStatus(deps: CloudDeps = {}): Promise<CloudStatus> {
  const creds = readCredentials(credentialsPath(deps.env ?? process.env));
  if (!creds) return { signedIn: false, signIn: true };
  const base: CloudStatus = { signedIn: true, cloud: creds.cloud, user: { name: creds.user?.name ?? null, email: creds.user?.email ?? null } };
  try {
    const r = await api(deps, creds.cloud, "GET", "/api/me", { token: creds.token });
    if (r.status === 401) return { ...base, error: SIGN_IN_ENDED, signIn: true };
    if (r.status !== 200 || !r.body?.user) return { ...base, error: `Inspa Cloud answered ${r.status}` };
    const u = r.body.user as Credentials["user"];
    const ws = Array.isArray(r.body.workspaces) ? (r.body.workspaces as Array<{ slug?: unknown; name?: unknown; role?: unknown }>) : [];
    return {
      ...base,
      plan: planOf(r.body),
      user: { name: u.name ?? null, email: u.email ?? null },
      workspaces: ws
        .filter((w) => typeof w.slug === "string" && typeof w.name === "string")
        .map((w) => ({ slug: w.slug as string, name: w.name as string, role: typeof w.role === "string" ? w.role : "member" })),
    };
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : String(e) };
  }
}
