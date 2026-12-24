/**
 * Is GitHub connected on this computer, and connecting it, for Settings (launcher/setup.ts) and Create PR
 * (handoff-status.ts). One for the process, so a sign-in started in one place shows in the other.
 *
 * Connecting is Inspa's own sign-in (launcher/github-auth.ts) in a build that has it, else GitHub's `gh auth login`.
 * Both give a code to type on github.com; neither needs a terminal. No answer here ever holds a token.
 */
import { execFile, spawn as nodeSpawn } from "node:child_process";
import { homedir } from "node:os";
import type { HandoffStatus } from "@inspa/protocol";
import { createGithubAuth, GITHUB_MESSAGES, type GithubAuth } from "./launcher/github-auth.js";

/** One run of a login command: its exit code and what it printed. Tests pass a stub. */
export type LoginRunner = (
  cmd: { bin: string; args: string[]; stdin?: string },
  onLine: (line: string) => void,
  /** Aborted when the login took too long: the login is stopped. */
  signal?: AbortSignal,
) => Promise<{ code: number | null }>;

/** Spawn the login with no shell; stdout and stderr line by line; stdin closed after the key (if any). */
export const spawnLogin: LoginRunner = (cmd, onLine, signal) =>
  new Promise((resolve) => {
    let child;
    try {
      child = nodeSpawn(cmd.bin, cmd.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, ...(signal ? { signal } : {}) });
    } catch (e) {
      onLine((e as Error).message);
      resolve({ code: null });
      return;
    }
    let buf = "";
    const feed = (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let at;
      while ((at = buf.indexOf("\n")) >= 0) {
        onLine(buf.slice(0, at));
        buf = buf.slice(at + 1);
      }
    };
    child.stdout.on("data", feed);
    child.stderr.on("data", feed);
    child.on("error", (e) => {
      onLine(e.message);
      resolve({ code: null });
    });
    child.on("close", (code) => {
      if (buf) onLine(buf);
      resolve({ code });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(cmd.stdin ?? "");
  });

export interface GithubAccountState {
  /** `missing`: this build has no sign-in of its own and `gh` isn't here either. */
  state: "connected" | "waiting" | "signed-out" | "missing";
  /** `connected` with Inspa's own sign-in, which can sign out: the account. Without it, `gh` is signed in. */
  login?: string;
  /** `waiting`: the code to type at `url`, once GitHub gave one. */
  code?: string;
  url?: string;
  /** `signed-out`: why the last sign-in didn't work. */
  problem?: string;
}

export interface GithubAccount {
  /** This build can sign in without `gh`. */
  readonly ownSignIn: boolean;
  state(): Promise<GithubAccountState>;
  /** The sign-in started here: waiting, or how it ended. */
  connecting(): HandoffStatus["connect"];
  /** Start signing in; nothing when one is waiting already. */
  connect(): void;
  /** Stop waiting, and forget how the last sign-in ended. */
  cancel(): void;
  signOut(): void;
}

const LOGIN = { bin: "gh", args: ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web"] };
const LOGIN_TIMEOUT_MS = 15 * 60_000;
/** GitHub itself is asked no more often than it allows (github-auth.ts `poll`). */
const POLL_MS = 1000;

/** Does a local `gh` command work? Its output may be a token, so it is dropped. */
const ghSays = (args: string[]): Promise<boolean> =>
  new Promise((done) => execFile("gh", args, { cwd: homedir(), timeout: 5000, windowsHide: true }, (e) => done(!e)));

export function createGithubAccount(
  o: { auth?: GithubAuth; login?: LoginRunner; gh?: (args: string[]) => Promise<boolean>; pollMs?: number } = {},
): GithubAccount {
  const auth = o.auth ?? createGithubAuth();
  const gh = o.gh ?? ghSays;
  let connect: HandoffStatus["connect"] = null;
  /** The sign-in that is waiting; another one, or none, once it was stopped. */
  let waiting: AbortController | undefined;

  function end(mine: AbortController, how: HandoffStatus["connect"]) {
    if (waiting !== mine) return;
    waiting = undefined;
    connect = how;
  }

  async function ownSignIn(mine: AbortController) {
    try {
      const { userCode, verificationUri } = await auth.start();
      if (waiting !== mine) return waiting ? undefined : auth.cancel();
      connect = { state: "waiting", code: userCode, url: verificationUri };
      for (;;) {
        await new Promise<void>((r) => void setTimeout(r, o.pollMs ?? POLL_MS).unref());
        if (waiting !== mine) return;
        const now = await auth.poll();
        if (!now.pending) return end(mine, now.error ? { state: "failed", message: now.message ?? GITHUB_MESSAGES.failed } : { state: "connected" });
      }
    } catch (e) {
      end(mine, { state: "failed", message: (e as Error).message });
    }
  }

  async function ghSignIn(mine: AbortController) {
    const stop = () => mine.abort();
    const timer = setTimeout(stop, LOGIN_TIMEOUT_MS);
    process.once("exit", stop);
    let said = "";
    const { code } = await (o.login ?? spawnLogin)(
      LOGIN,
      (line) => {
        if (waiting !== mine) return;
        if (line.trim()) said = line.trim();
        const code = /\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/.exec(line)?.[0];
        const url = /https:\/\/github\.com\/[^\s"'<>]+/.exec(line)?.[0];
        connect = { ...connect, state: "waiting", ...(code ? { code } : {}), ...(url ? { url } : {}) };
      },
      mine.signal,
    );
    clearTimeout(timer);
    process.off("exit", stop);
    end(mine, code === 0 ? { state: "connected" } : { state: "failed", message: said.slice(0, 300) || "The sign-in didn't finish." });
  }

  function cancel() {
    waiting?.abort();
    waiting = undefined;
    connect = null;
    auth.cancel();
  }

  return {
    get ownSignIn() {
      return auth.configured;
    },
    async state() {
      if (connect?.state === "waiting") return { ...connect, state: "waiting" };
      const login = auth.login();
      if (login) return { state: "connected", login };
      if (await gh(["auth", "token"])) return { state: "connected" };
      if (!auth.configured && !(await gh(["--version"]))) return { state: "missing" };
      return { state: "signed-out", ...(connect?.state === "failed" && connect.message ? { problem: connect.message } : {}) };
    },
    connecting: () => connect,
    connect() {
      if (waiting) return;
      connect = { state: "waiting" };
      waiting = new AbortController();
      void (auth.configured ? ownSignIn(waiting) : ghSignIn(waiting));
    },
    cancel,
    signOut() {
      cancel();
      auth.logout();
    },
  };
}

let shared: GithubAccount | undefined;
/** GitHub on this computer. */
export const githubAccount = (): GithubAccount => (shared ??= createGithubAccount());
