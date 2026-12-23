/**
 * Env values for the desktop launcher's set-up step (#1478); the reading and writing is ../env.ts (#1477).
 *
 * - `POST /api/launcher/env/status {path}`: which keys the project's example file names and which no env
 *   file sets: `{ status, file, exampleFiles, keys: [{ key, comment, hasDefault, set }], missing }`.
 *   Values the example file gives itself (not placeholders such as `your-api-key`) are written first, where git ignores the file.
 * - `POST /api/launcher/env/save {path, values: {KEY: "value"}, defaults?}`: write pasted values to
 *   `.env.local`: `{ ok: true, file, written, skipped, rejected, missing }`. `defaults: true` also writes
 *   the example file's own value for every key that is still unset.
 * - `POST /api/launcher/env/open {path}`: open the project's own env file (`openable` above, and no other file) in the
 *   computer's text editor: `{ ok }`.
 * - `POST /api/launcher/env/import {path, text, include?}`: take the text of an env file an engineer sent:
 *   `{ ok: true, file, set, skipped, unknown, empty, rejected, missing }`. Keys the example does not name
 *   are only listed in `unknown`; a second call that names them in `include` writes them.
 *
 * A write that ../env.ts refuses (git tracks the file, or does not ignore it) answers 200 with
 * `{ ok: false, reason, message, ignoreLine?, missing }`: the page shows the sentence and the line to add
 * to `.gitignore`. Nothing here edits `.gitignore`. A malformed request is a 400 whose words are fixed:
 * a body that is not JSON is answered here, not with the JSON parser's message, which quotes the start of
 * what it could not read (that could be the start of a pasted key).
 *
 * Secrets: a value arrives in a request body and goes to the file, nowhere else. No reply carries a
 * value (only key names and booleans), no error message quotes one, nothing is logged, and nothing is
 * read from the URL. An existing value is never replaced: these routes do not pass `overwrite`.
 */
import path from "node:path";
import { openText } from "../../export-save.js";
import { ENV_TARGET, envStatus, importEnv, writeEnv, type EnvRefusal } from "../env.js";
import type { LauncherRoute } from "../server.js";

/** A pasted value is a line or a key file; an imported env file is at most 1 MB of text (../env.ts), more once JSON-escaped. */
const SAVE_MAX_BYTES = 512 * 1024;
const IMPORT_MAX_BYTES = 3 * 1024 * 1024;
const MAX_KEYS = 500;

class EnvRequestError extends Error {
  readonly status = 400;
}

/** The parsed body. A body that is not JSON gets a sentence that quotes none of it. */
async function bodyOf(json: (maxBytes?: number) => Promise<unknown>, maxBytes?: number): Promise<unknown> {
  try {
    return await json(maxBytes);
  } catch (e) {
    if ((e as { status?: unknown } | null)?.status === 413) throw e; // "Request body is too large": fixed words
    throw new EnvRequestError("The request was not valid JSON.");
  }
}

function folderOf(body: unknown): string {
  const folder = (body as { path?: unknown } | null)?.path;
  if (typeof folder !== "string" || !folder.trim()) throw new EnvRequestError('Send the project folder as {"path": "/full/path"}.');
  if (!path.isAbsolute(folder)) throw new EnvRequestError('"path" must be a full path starting from the root of the disk.');
  return folder;
}

/** The keys still missing after a write, so the page does not ask again. */
const missingIn = (folder: string): string[] => envStatus(folder).missing;

function refused(folder: string, refusal: EnvRefusal) {
  return { body: { ...refusal, missing: missingIn(folder) } };
}

export const routes: LauncherRoute[] = [
  {
    method: "POST",
    path: "/api/launcher/env/status",
    async handle({ json }) {
      const folder = folderOf(await bodyOf(json));
      // What the example already answers is not asked: the person sees only what has to come from somebody.
      if (envStatus(folder).keys.some((k) => k.hasDefault && !k.set)) writeEnv(folder, {}, { defaults: true });
      const { status, exampleFiles, keys, missing, envFiles } = envStatus(folder);
      return {
        body: {
          status,
          file: ENV_TARGET,
          exampleFiles,
          keys: keys.map(({ key, comment, hasDefault, set }) => ({ key, comment, hasDefault, set })),
          missing,
          openable: envFiles[0] ?? null,
        },
      };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/env/open",
    async handle({ json }) {
      const folder = folderOf(await bodyOf(json));
      const file = envStatus(folder).envFiles[0];
      return { body: { ok: !!file && (await openText(path.join(folder, file))) } };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/env/save",
    async handle({ json }) {
      const body = await bodyOf(json, SAVE_MAX_BYTES);
      const folder = folderOf(body);
      const { values, defaults } = body as { values?: unknown; defaults?: unknown };
      // Never quote what was sent: a malformed request may still hold a secret.
      if (!values || typeof values !== "object" || Array.isArray(values)) throw new EnvRequestError('Send the values as {"values": {"KEY": "value"}}.');
      const entries = Object.entries(values as Record<string, unknown>);
      if (entries.length > MAX_KEYS || entries.some(([, v]) => typeof v !== "string")) throw new EnvRequestError('Every value in "values" must be text.');
      const result = writeEnv(folder, Object.fromEntries(entries) as Record<string, string>, { defaults: defaults === true });
      if (!result.ok) return refused(folder, result);
      return { body: { ...result, missing: missingIn(folder) } };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/env/import",
    async handle({ json }) {
      const body = await bodyOf(json, IMPORT_MAX_BYTES);
      const folder = folderOf(body);
      const { text, include } = body as { text?: unknown; include?: unknown };
      if (typeof text !== "string") throw new EnvRequestError('Send the file\'s text as {"text": "KEY=value"}.');
      if (include !== undefined && (!Array.isArray(include) || include.length > MAX_KEYS || include.some((k) => typeof k !== "string"))) {
        throw new EnvRequestError('"include" must be a list of key names.');
      }
      const result = importEnv(folder, text, { include: include as string[] | undefined });
      if (!result.ok) return refused(folder, result);
      return { body: { ...result, missing: missingIn(folder) } };
    },
  },
];
