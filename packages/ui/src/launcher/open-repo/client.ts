/**
 * The open-repo screen's own client for the GitHub and clone routes (#1472; routes: packages/cli/src/launcher/routes/
 * github.ts and repos.ts).
 *
 * Those routes refuse with `{ error: <code>, message: <plain words> }`, cancel with DELETE, and stream a clone as one
 * JSON object per line. The shared client (../../api.ts) reads `error` as the sentence and has neither DELETE nor a
 * stream, so this screen talks to its routes here. Every failure becomes a {@link RepoRequestError} whose `message` is
 * the sentence the route sent, ready to show; `code` is the route's code, for the two cases the screen treats
 * differently (`not-configured`, `signed-out`). Nothing here stores anything, and no reply carries the token.
 */
import { NO_ANSWER } from "../api.js";

export class RepoRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = "RepoRequestError";
  }
}

/** What `GET /api/launcher/github/login` answers. */
export interface GithubStatus {
  signedIn: boolean;
  login: string | null;
  pending: boolean;
  error?: string;
  message?: string;
}

/** What `POST /api/launcher/github/login` answers. */
export interface DeviceCode {
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export interface Repo {
  fullName: string;
  owner: string;
  name: string;
  description: string | null;
  pushedAt: string | null;
  cloned: boolean;
  path: string;
}

export interface RepoPage {
  repos: Repo[];
  page: number;
  hasMore: boolean;
}

/** One line of the clone stream. */
export interface CloneStep {
  phase: string;
  text: string;
  percent?: number;
  path?: string;
  existing?: boolean;
  error?: string;
  message?: string;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

/** The refusal as the sentence it carries: `message`, else an `error` that is itself a sentence, never a code alone. */
function refusal(status: number, body: unknown): RepoRequestError {
  const b = (body && typeof body === "object" ? body : {}) as { error?: unknown; message?: unknown };
  const code = text(b.error);
  const sentence = text(b.message) ?? (code && /\s/.test(code) ? code : null) ?? `Something went wrong (${status}). Try again.`;
  return new RepoRequestError(status, code && !/\s/.test(code) ? code : null, sentence);
}

async function send(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(
      path,
      body === undefined ? { method, signal } : { method, signal, headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
  } catch {
    throw new RepoRequestError(0, null, NO_ANSWER);
  }
  if (!res.ok) throw refusal(res.status, await res.json().catch(() => null));
  return res;
}

/** One JSON request to a launcher route. A mutating request always has a JSON body: the launcher's guard asks for one. */
export async function request<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
  const res = await send(method, path, method === "GET" ? undefined : (body ?? {}));
  return (await res.json().catch(() => null)) as T;
}

/**
 * `POST /api/launcher/clone`: calls `onStep` for every line as it arrives and resolves with the last one
 * (`done` or `failed`), or null when the stream ended without either (the launcher went away).
 */
export async function cloneStream(fullName: string, onStep: (step: CloneStep) => void, signal?: AbortSignal): Promise<CloneStep | null> {
  const res = await send("POST", "/api/launcher/clone", { fullName }, signal);
  const seen: { last: CloneStep | null } = { last: null };
  let rest = "";
  const take = (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const step = JSON.parse(line) as CloneStep;
        if (step && typeof step.phase === "string") onStep((seen.last = step));
      } catch {
        /* a line that is not JSON is not a step */
      }
    }
  };
  try {
    const reader = res.body?.getReader();
    if (!reader) take(`${await res.text()}\n`);
    else {
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        take(decoder.decode(value, { stream: true }));
      }
      take("\n");
    }
  } catch {
    return null;
  }
  const last = seen.last;
  return last && (last.phase === "done" || last.phase === "failed") ? last : null;
}
