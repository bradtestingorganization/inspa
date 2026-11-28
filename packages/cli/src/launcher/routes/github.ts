/**
 * GitHub sign-in routes for the desktop launcher (#1470); the flow itself is ../github-auth.ts.
 *
 * - `POST /api/launcher/github/login` starts a sign-in: `{ userCode, verificationUri, expiresIn, interval }`.
 *   The UI shows the code and opens the link.
 * - `GET /api/launcher/github/login` checks on it: `{ signedIn, login, avatarUrl, pending, error?, message? }`.
 *   The UI calls it every few seconds; GitHub is asked no more often than it allows.
 * - `DELETE /api/launcher/github/login` cancels a sign-in that is still waiting (a stored token stays).
 * - `POST /api/launcher/github/logout` cancels and deletes the stored token.
 *
 * With no client id configured (`INSPA_GITHUB_CLIENT_ID`), both `login` routes answer
 * `503 { error: "not-configured", message }` and the UI hides the GitHub option. Every refusal is
 * `{ error: <code>, message: <plain words> }`. No reply ever carries the token.
 *
 * The launcher server (#1464) finds this file by itself (it reads `routes/`). The types below are the
 * part of its `LauncherRoute` this file uses, declared here so this file does not depend on it.
 */
import { createGithubAuth, GithubAuthError, GITHUB_MESSAGES, type GithubAuth } from "../github-auth.js";

interface Launcher {
  state: Map<string, unknown>;
  onClose(fn: () => void | Promise<void>): void;
}
interface Call {
  launcher: Launcher;
}
interface Reply {
  status?: number;
  body: unknown;
}
interface Route {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  handle(call: Call): Promise<Reply> | Reply;
}

const STATE_KEY = "github";

/** One sign-in per launcher, cancelled when the launcher closes. */
export function githubAuthOf(launcher: Launcher): GithubAuth {
  let auth = launcher.state.get(STATE_KEY) as GithubAuth | undefined;
  if (!auth) {
    auth = createGithubAuth();
    launcher.state.set(STATE_KEY, auth);
    const made = auth;
    launcher.onClose(() => made.cancel());
  }
  return auth;
}

const refusal = (e: GithubAuthError): Reply => ({ status: e.status, body: { error: e.code, message: e.message } });
const notConfigured: Reply = { status: 503, body: { error: "not-configured", message: GITHUB_MESSAGES["not-configured"] } };

async function answer(work: () => Promise<unknown> | unknown): Promise<Reply> {
  try {
    return { body: await work() };
  } catch (e) {
    if (e instanceof GithubAuthError) return refusal(e);
    throw e;
  }
}

export const routes: Route[] = [
  {
    method: "POST",
    path: "/api/launcher/github/login",
    handle: ({ launcher }) => answer(() => githubAuthOf(launcher).start()),
  },
  {
    method: "GET",
    path: "/api/launcher/github/login",
    handle: ({ launcher }) => {
      const auth = githubAuthOf(launcher);
      return auth.configured ? answer(() => auth.poll()) : notConfigured;
    },
  },
  {
    method: "DELETE",
    path: "/api/launcher/github/login",
    handle: ({ launcher }) =>
      answer(() => {
        const auth = githubAuthOf(launcher);
        auth.cancel();
        return auth.configured ? auth.poll() : { signedIn: false, login: null, avatarUrl: null, pending: false };
      }),
  },
  {
    method: "POST",
    path: "/api/launcher/github/logout",
    handle: ({ launcher }) =>
      answer(() => {
        githubAuthOf(launcher).logout();
        return { signedIn: false, login: null, avatarUrl: null, pending: false };
      }),
  },
];
