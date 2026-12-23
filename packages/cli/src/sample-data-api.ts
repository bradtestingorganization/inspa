/**
 * Sample data for an app with no backend: made-up answers with the app's own shapes, kept in `.inspa/sample-data/` (so
 * never in a pull request) and given by the app's proxy (proxy/sample-data.ts) while it is on. No agent is needed.
 *
 *   GET  /api/fixtures/sample          -> { on, made, onServer, pages: what each page's requests did, by path }; with `?rows` also `tables`: the records, to change them
 *   POST /api/fixtures/sample {}       -> fill: read the app's code (again) and switch it on
 *        { action: "off" }             -> switch it off; what was made and changed is kept
 *        { action: "new" }             -> other made-up records, without the person's changes
 *        { action: "back" }            -> what "new" replaced
 *        { action: "edit", thing, i, values }  -> change one record; a value of null puts the made-up one back
 *        each answers what GET does, with `ok: true`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { ensureScratchDir } from "@inspa/core";
import {
  createSampleReader,
  readAppForSample,
  readSampleModel,
  type SampleModel,
  sampleDirOf,
  sampleOn,
  setSampleOn,
  writeSampleModel,
} from "@inspa/data/node";
import { rendersOnServer } from "./data-env.js";
import { sampleReports } from "./proxy/sample-data.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

export const SAMPLE_PATH = "/api/fixtures/sample";

export function createSampleDataApi(opts: { root: string }) {
  const dir = sampleDirOf(opts.root);
  const read = createSampleReader(dir);
  const status = (rows = false) => ({
    on: sampleOn(dir),
    made: read() !== null,
    onServer: rendersOnServer(opts.root),
    pages: sampleReports(opts.root),
    ...(rows ? { tables: read()?.sample.tables() ?? [] } : {}),
  });
  let before: SampleModel | null = null;
  /** One reading of the app at a time: two presses are one fill. */
  let filling: Promise<void> | null = null;

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname !== SAMPLE_PATH) return false;
    if (req.method === "GET") {
      sendJson(res, 200, status(url.searchParams.has("rows")));
      return true;
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { ok: false, error: "Sample data is a GET or a POST" });
      return true;
    }
    let body: { action?: unknown; thing?: unknown; i?: unknown; values?: unknown };
    try {
      body = ((await readJsonBody(req, { maxBytes: 1_000_000 })) ?? {}) as typeof body;
    } catch (e) {
      sendJson(res, bodyErrorStatus(e), { ok: false, error: "The request body is not valid JSON" });
      return true;
    }
    const refuse = (code: number, error: string): true => (sendJson(res, code, { ok: false, error }), true);
    const model = readSampleModel(dir);
    if (body.action === "off") setSampleOn(dir, false);
    else if (body.action === undefined || body.action === "fill") {
      try {
        // Its own ignore file, so what is made here is in no pull request.
        await ensureScratchDir(path.dirname(path.dirname(dir)));
        await (filling ??= readAppForSample(opts.root, model)
          .then((m) => writeSampleModel(dir, m))
          .finally(() => {
            filling = null;
          }));
      } catch {
        if (!model) return refuse(500, "Inspa couldn't read this app's code, so it can't make data for it.");
      }
      setSampleOn(dir, true);
    } else if (!model) return refuse(409, "There is no sample data yet.");
    else if (body.action === "new") {
      before = model;
      writeSampleModel(dir, { ...model, seed: model.seed + 1, edits: {} });
    } else if (body.action === "back") writeSampleModel(dir, before ?? model);
    else if (body.action === "edit") {
      const { thing, i, values } = body;
      const table = read()
        ?.sample.tables()
        .find((t) => t.id === thing);
      if (!table || !table.rows.some((r) => r.i === i) || !values || typeof values !== "object") return refuse(400, "That record isn't there any more.");
      const known = Object.entries(values).filter(([k]) => table.fields.some((f) => f.name === k));
      const key = `${table.id}/${i as number}`;
      const next = Object.fromEntries(Object.entries({ ...model.edits[key], ...Object.fromEntries(known) }).filter(([, v]) => v !== null));
      const { [key]: _, ...others } = model.edits;
      writeSampleModel(dir, { ...model, edits: Object.keys(next).length ? { ...others, [key]: next } : others });
    } else return refuse(400, "Unknown action");
    sendJson(res, 200, { ok: true, ...status() });
    return true;
  };
}
