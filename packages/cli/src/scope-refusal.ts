/**
 * Designer scope (#737): a deterministic edit that would touch a file outside `designerScope`
 * (inspa.config.json) throws core's `OutOfScopeError`. The edit endpoints answer it with
 * 403 `{ ok: false, reason: "out-of-scope", error, files }` instead of a 500, so the UI shows
 * the message ("… is outside the designer scope …") as a refusal, not a crash.
 */
import { OutOfScopeError } from "@inspa/core";

/** `[status, body]` for a failed edit: 403 out-of-scope for {@link OutOfScopeError}, else 500 with `body`. */
export function failure(e: unknown, body: Record<string, unknown>): [number, Record<string, unknown>] {
  if (e instanceof OutOfScopeError) return [403, { ...body, error: e.message, reason: e.reason, files: e.files }];
  return [500, body];
}
