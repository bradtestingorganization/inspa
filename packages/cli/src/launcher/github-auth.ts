/**
 * GitHub sign-in for the desktop app (#1470): GitHub's OAuth device flow, with no terminal and no `gh`.
 *
 * The designer clicks "Sign in with GitHub", gets a short code and a link, types the code on
 * github.com, and the app polls until GitHub hands over a token.
 *
 * ## Interface
 * `createGithubAuth({ env?, fetch?, now? })` returns a {@link GithubAuth}:
 * - `configured`: is there a client id (see Configuration)? Without one nothing can start.
 * - `start()` asks GitHub for a device code and resolves `{ userCode, verificationUri, expiresIn, interval }`.
 *   It replaces a sign-in that was still waiting.
 * - `poll()` asks GitHub at most once per `interval` seconds whether the code was entered, and resolves
 *   a {@link GithubStatus}: `{ signedIn, login, avatarUrl, pending, error?, message? }`. Call it as often
 *   as you like: calls inside the interval answer from memory.
 * - `cancel()` forgets a waiting sign-in (an answer that arrives later is thrown away).
 * - `login()` is the account that is signed in, from memory: GitHub is not asked.
 * - `logout()` cancels and deletes the stored token.
 * - `token()` is for code in this process that calls GitHub (clone, pull requests). Never send it on.
 *
 * ## Configuration
 * - The OAuth app's client id (public, not a secret). A release build carries it: the Actions variable
 *   `INSPA_GITHUB_CLIENT_ID`, which the CLI's build writes to `dist/github-client.json` (scripts/write-github-client.mjs).
 *   The environment variable of the same name wins over it. Neither = not configured.
 * - `INSPA_GITHUB_API`: one base URL for all three endpoints (`/login/device/code`,
 *   `/login/oauth/access_token`, `/user`), for tests against a fake GitHub. Unset = github.com and
 *   api.github.com. It must be https, or http on this computer, so a token never crosses the network in clear.
 *
 * ## Scopes
 * {@link GITHUB_SCOPES} is `repo` only: list and clone the designer's repositories including private
 * ones (#1471, #1472), push a branch and open a draft pull request (#1474). GitHub's OAuth scopes have
 * nothing narrower that reaches private repositories (`public_repo` is public only). `GET /user`
 * (login and avatar) needs no scope, so `read:user` and `user:email` are not requested.
 *
 * ## Where the token lives, and where it never goes
 * `github.json` next to the Cloud credentials (cloud-auth.ts `configDir`), written atomically with
 * mode 0600 in a 0700 folder. The operating system keychain is a later improvement. The token is kept
 * out of everything this module hands out: {@link GithubStatus}, {@link GithubAuthError} and every
 * message are built from fixed text, never from a GitHub response body, and nothing here logs.
 * Signing out deletes the file; it cannot revoke the token on GitHub (that call needs the app's client
 * secret, which a desktop app must not hold), so the designer revokes it under GitHub Settings >
 * Applications if the computer is lost.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configDir, type Env } from "../config-dir.js";

/** The client id this build was made with (`dist/github-client.json`), or null. */
export function builtClientId(file: string | URL = new URL("../github-client.json", import.meta.url)): string | null {
  try {
    const { clientId } = JSON.parse(readFileSync(file, "utf8")) as { clientId?: unknown };
    return typeof clientId === "string" && clientId ? clientId : null;
  } catch {
    return null;
  }
}

/** The narrowest scopes the app needs; see "Scopes" above. */
export const GITHUB_SCOPES: readonly string[] = ["repo"];

export type GithubAuthErrorCode = "not-configured" | "offline" | "slow-down" | "expired" | "denied" | "failed";

/** Plain words for every way sign-in can go wrong. Shown to a designer as is. */
export const GITHUB_MESSAGES: Readonly<Record<GithubAuthErrorCode, string>> = {
  "not-configured": "GitHub sign-in is not set up in this build of Inspa.",
  offline: "Can't reach GitHub. Check your internet connection; Inspa will keep trying.",
  "slow-down": "GitHub asked Inspa to check less often. Still waiting for you to enter the code.",
  expired: "The code ran out of time before it was entered. Start sign-in again to get a new code.",
  denied: "Sign-in was cancelled on GitHub. Start again when you are ready.",
  failed: "GitHub did not accept the sign-in. Start again, and if it keeps happening, update Inspa.",
};

/** A refusal with an HTTP status, so a launcher route can answer with it. The message is plain words. */
export class GithubAuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: GithubAuthErrorCode,
    message: string = GITHUB_MESSAGES[code],
  ) {
    super(message);
    this.name = "GithubAuthError";
  }
}

export interface GithubStatus {
  signedIn: boolean;
  login: string | null;
  avatarUrl: string | null;
  /** A sign-in is waiting for the designer to enter the code. */
  pending: boolean;
  /** With `pending`: why it is slow (`offline`, `slow-down`). Without: why the last sign-in ended. */
  error?: GithubAuthErrorCode;
  message?: string;
}

export interface GithubDeviceCode {
  userCode: string;
  verificationUri: string;
  /** Seconds until the code stops working. */
  expiresIn: number;
  /** Seconds GitHub wants between two checks. */
  interval: number;
}

export interface GithubAuth {
  readonly configured: boolean;
  start(): Promise<GithubDeviceCode>;
  poll(): Promise<GithubStatus>;
  cancel(): void;
  logout(): void;
  /** The account that is signed in. Reads the stored sign-in; asks GitHub nothing. */
  login(): string | null;
  token(): string | null;
}

export interface GithubAuthDeps {
  env?: Env;
  fetch?: typeof fetch;
  /** Milliseconds since the epoch; tests move the clock instead of waiting. */
  now?: () => number;
  /** The client id to use when the environment names none. Default: {@link builtClientId}. */
  clientId?: string | null;
}

// ---------------------------------------------------------------- the stored token

/** What `github.json` holds. Only this file and `GithubAuth.token()` ever carry the token. */
export interface StoredGithubAuth {
  token: string;
  login: string;
  avatarUrl: string | null;
  scopes: string[];
  /** The API base the token belongs to. */
  api: string;
  createdAt: string;
}

export const githubAuthPath = (env: Env = process.env) => join(configDir(env), "github.json");

export function readGithubAuth(file: string): StoredGithubAuth | null {
  try {
    const s = JSON.parse(readFileSync(file, "utf8")) as Partial<StoredGithubAuth>;
    return typeof s.token === "string" && s.token && typeof s.login === "string" ? (s as StoredGithubAuth) : null;
  } catch {
    return null;
  }
}

/** Written atomically with mode 0600 (folder 0700), so the token is never readable by others, even briefly. */
export function writeGithubAuth(file: string, stored: StoredGithubAuth): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

export const deleteGithubAuth = (file: string): void => rmSync(file, { force: true });

// ---------------------------------------------------------------- endpoints

interface Endpoints {
  api: string;
  /** Where repositories are cloned from and pushed to. */
  web: string;
  deviceCode: string;
  accessToken: string;
  user: string;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Where to talk to GitHub, or null when `INSPA_GITHUB_API` is not a URL a token may be sent to. */
export function githubEndpoints(env: Env = process.env): Endpoints | null {
  const raw = env.INSPA_GITHUB_API;
  if (!raw) {
    return {
      api: "https://api.github.com",
      web: "https://github.com",
      deviceCode: "https://github.com/login/device/code",
      accessToken: "https://github.com/login/oauth/access_token",
      user: "https://api.github.com/user",
    };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) return null;
  const api = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  return { api, web: url.origin, deviceCode: `${api}/login/device/code`, accessToken: `${api}/login/oauth/access_token`, user: `${api}/user` };
}

// ---------------------------------------------------------------- the flow

interface Flow {
  deviceCode: string;
  /** Milliseconds. */
  expiresAt: number;
  nextPollAt: number;
  intervalMs: number;
  /** Why the last check did not finish, while still waiting. */
  notice?: "offline" | "slow-down";
}

const TIMEOUT_MS = 10_000;
const seconds = (v: unknown, fallback: number, max: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(v, max) : fallback);

export function createGithubAuth(deps: GithubAuthDeps = {}): GithubAuth {
  const env = () => deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const built = deps.clientId === undefined ? builtClientId() : deps.clientId;
  const clientId = () => env().INSPA_GITHUB_CLIENT_ID?.trim() || built;
  const file = () => githubAuthPath(env());

  // Kept in this closure, not on the returned object, so printing or serialising the object shows no secret.
  let flow: Flow | undefined;
  /** The token of `flow` once GitHub granted it, until the profile is read and both are stored. */
  let granted: string | undefined;
  let failure: { error: GithubAuthErrorCode; message: string } | undefined;
  let inflight: Promise<void> | undefined;

  /** One request to GitHub. Resolves null when GitHub can't be reached or the answer isn't JSON; never throws. */
  async function ask(url: string, init: { form?: Record<string, string>; bearer?: string }): Promise<{ status: number; body: Record<string, unknown> } | null> {
    const headers: Record<string, string> = { accept: "application/json", "user-agent": "inspa" };
    if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
    try {
      const res = await (deps.fetch ?? fetch)(url, {
        method: init.form ? "POST" : "GET",
        headers,
        body: init.form ? new URLSearchParams(init.form) : undefined,
        redirect: "error", // a redirect must not carry the device code or the token somewhere else
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body: unknown = await res.json().catch(() => null);
      return { status: res.status, body: body && typeof body === "object" ? (body as Record<string, unknown>) : {} };
    } catch {
      return null; // the cause is not passed on: a plain "can't reach GitHub" is all a designer can act on
    }
  }

  function setup(): { id: string; endpoints: Endpoints } {
    const id = clientId();
    const endpoints = githubEndpoints(env());
    if (!id || !endpoints) throw new GithubAuthError(503, "not-configured");
    return { id, endpoints };
  }

  function cancel(): void {
    flow = undefined;
    granted = undefined;
    failure = undefined;
  }

  function fail(error: GithubAuthErrorCode): void {
    flow = undefined;
    granted = undefined;
    failure = { error, message: GITHUB_MESSAGES[error] };
  }

  function status(): GithubStatus {
    const stored = readGithubAuth(file());
    const s: GithubStatus = { signedIn: !!stored, login: stored?.login ?? null, avatarUrl: stored?.avatarUrl ?? null, pending: !!flow };
    const why = flow ? flow.notice : failure?.error;
    if (why) {
      s.error = why;
      s.message = GITHUB_MESSAGES[why];
    }
    return s;
  }

  /** One step of a waiting sign-in. After every await, `flow !== f` means it was cancelled: drop the answer. */
  async function advance(f: Flow): Promise<void> {
    const { id, endpoints } = setup();
    if (!granted) {
      if (now() >= f.expiresAt) return fail("expired");
      if (now() < f.nextPollAt) return;
      const r = await ask(endpoints.accessToken, {
        form: { client_id: id, device_code: f.deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code" },
      });
      if (flow !== f) return;
      f.nextPollAt = now() + f.intervalMs;
      if (!r) return void (f.notice = "offline");
      const { access_token: accessToken, error } = r.body;
      if (typeof accessToken === "string" && accessToken) {
        granted = accessToken;
      } else if (error === "authorization_pending") {
        return void (f.notice = undefined);
      } else if (error === "slow_down") {
        // GitHub adds 5 seconds and says the new interval; keep to it.
        f.intervalMs = seconds(r.body.interval, f.intervalMs / 1000 + 5, 600) * 1000;
        f.nextPollAt = now() + f.intervalMs;
        return void (f.notice = "slow-down");
      } else if (error === "expired_token") {
        return fail("expired");
      } else if (error === "access_denied") {
        return fail("denied");
      } else {
        return fail("failed");
      }
    }
    // The device code is spent now, so the token waits in memory until the profile can be read.
    const token = granted;
    const me = await ask(endpoints.user, { bearer: token });
    if (flow !== f) return;
    if (!me) return void (f.notice = "offline");
    const login = me.body.login;
    if (me.status !== 200 || typeof login !== "string" || !login) return fail("failed");
    const avatar = me.body.avatar_url;
    writeGithubAuth(file(), {
      token,
      login,
      avatarUrl: typeof avatar === "string" && /^https?:\/\//.test(avatar) ? avatar : null,
      scopes: [...GITHUB_SCOPES],
      api: endpoints.api,
      createdAt: new Date(now()).toISOString(),
    });
    cancel();
  }

  return {
    get configured() {
      return !!clientId() && !!githubEndpoints(env());
    },

    async start() {
      const { id, endpoints } = setup();
      cancel();
      const r = await ask(endpoints.deviceCode, { form: { client_id: id, scope: GITHUB_SCOPES.join(" ") } });
      if (!r) throw new GithubAuthError(502, "offline", "Can't reach GitHub. Check your internet connection and try again.");
      const { device_code: deviceCode, user_code: userCode, verification_uri: verificationUri } = r.body;
      let link: URL | undefined;
      try {
        link = new URL(String(verificationUri));
      } catch {
        // not a link: refused below
      }
      // The UI opens this link, so it must be a web page and nothing else.
      if (
        r.status !== 200 ||
        typeof deviceCode !== "string" ||
        !deviceCode ||
        typeof userCode !== "string" ||
        !userCode ||
        !link ||
        !/^https?:$/.test(link.protocol)
      ) {
        throw new GithubAuthError(502, "failed", "GitHub could not start a sign-in. Try again, and if it keeps happening, update Inspa.");
      }
      const expiresIn = seconds(r.body.expires_in, 900, 3600);
      const interval = seconds(r.body.interval, 5, 600);
      flow = { deviceCode, expiresAt: now() + expiresIn * 1000, nextPollAt: now() + interval * 1000, intervalMs: interval * 1000 };
      return { userCode, verificationUri: link.href, expiresIn, interval };
    },

    async poll() {
      const f = flow;
      if (f) {
        // Two polls at once share one request to GitHub.
        inflight ??= advance(f).finally(() => (inflight = undefined));
        await inflight;
      }
      return status();
    },

    cancel,

    logout() {
      cancel();
      deleteGithubAuth(file());
    },

    login: () => readGithubAuth(file())?.login ?? null,

    token: () => readGithubAuth(file())?.token ?? null,
  };
}
