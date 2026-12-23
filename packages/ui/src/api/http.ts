import { withSelection } from "./source-rev.js";

/** Shared fetch/JSON helpers for the UI's API client (`createApi` in ./client.ts). Every feature module builds on these. */

/** The reason of a `409` whose location no longer holds of its file (the server's `stale-source`). */
export const STALE_SOURCE = "stale-source";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** For a failed edit: core's `EditErrorReason` (`cancelled`, `timeout`, …), when streamed. */
    readonly reason?: string,
    /** For a failed edit: files the agent changed before it failed. */
    readonly files?: string[],
    /** For a failed agent run (#1222): a one-line fix to show with the message. */
    readonly hint?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { error: text };
  }
}

export const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((f): f is string => typeof f === "string") : []);

/** What each feature's client factory gets: the server base URL, the fetch to use, and JSON helpers. */
export interface Http {
  base: string;
  fetchImpl: typeof fetch;
  /** Fetch `base + path` and parse JSON; a non-2xx answer rejects with an ApiError carrying the server's `error`. */
  call<T>(path: string, init?: RequestInit): Promise<T>;
  /** `call` with a JSON POST body. */
  postJson<T>(path: string, payload: unknown): Promise<T>;
}

export function createHttp(base: string, rawFetch: typeof fetch): Http {
  // Every edit says what its selection is, for the server to check (#1422, ./source-rev.ts).
  const fetchImpl = withSelection(rawFetch);
  async function call<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetchImpl(base + path, init);
    const body = (await readJson(res)) as Record<string, unknown>;
    if (!res.ok) {
      const msg = typeof body.error === "string" ? body.error : `${res.status} ${res.statusText}`.trim();
      // #1754: a location the server refused as out of date says so, so its pending change is not kept for it.
      // "busy": something is still running there, so the caller can ask before it stops that.
      throw new ApiError(msg, res.status, body.reason === STALE_SOURCE || body.reason === "busy" ? body.reason : undefined);
    }
    return body as T;
  }
  // JSON content type: the local server rejects any other type on POST (#145).
  const postJson = <T>(path: string, payload: unknown) =>
    call<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  return { base, fetchImpl, call, postJson };
}
