/**
 * Sample data for an app with no backend: made-up answers with the app's own shapes, kept in `.inspa/sample-data/` (so
 * never in a pull request) and given by the app's proxy (proxy/sample-data.ts) while it is on. It is there at once and
 * needs no agent; with one, `write` has the person's AI replace the made-up words and numbers with ones about this app.
 *
 *   GET  /api/fixtures/sample          -> { on, made, onServer, agent, writtenBy, writing, standIn: what the app runs without, pages: what each page's requests did, by path }; with `?rows` also `tables`: the records, to change them
 *   POST /api/fixtures/sample {}       -> fill: read the app's code (again) and switch it on
 *        { action: "off" }             -> switch it off; what was made and changed is kept
 *        { action: "new" }             -> other made-up records, without the person's changes
 *        { action: "back" }            -> what "new" replaced
 *        { action: "edit", thing, i, values }  -> change one record; a value of null puts the made-up one back
 *        { action: "write", about? }   -> the AI writes it, one thing after another; `writing` says how far it is
 *        { action: "stop" }            -> stop it writing; nothing it wrote is kept
 *        each answers what GET does, with `ok: true`.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { type AgentAdapter, ensureScratchDir } from "@inspa/core";
import {
  createSampleReader,
  learnShapes,
  projectContext,
  readSampleModel,
  refreshSampleModel,
  sampleReadingPrompt,
  type SampleModel,
  sampleDirOf,
  sampleOn,
  sampleWritingPrompt,
  setSampleOn,
  takeRead,
  takeWritten,
  unknownRequests,
  writeSampleModel,
} from "@inspa/data/node";
import { rendersOnServer } from "./data-env.js";
import { emptyDatabase, fillDatabase, learnTables, withPeople } from "./stand-in/fill.js";
import { appRoutes } from "./routes/app-routes.js";
import { findDatabase } from "./stand-in/database.js";
import { appFolders, standInNote } from "./stand-in/index.js";
import { forgetSignIn, SIGN_IN_PAGE, samplePassword, signIn, type SignIn, signUp } from "./stand-in/sign-in.js";
import { sampleReports } from "./proxy/sample-data.js";
import { bodyErrorStatus, readJsonBody, sendJson } from "./http.js";

export const SAMPLE_PATH = "/api/fixtures/sample";

/** How many things the AI writes at once. */
const AT_ONCE = 3;

/** Requests the AI reads the code of, in all and in one go. */
const READ_AT_MOST = 32;
const READ_TOGETHER = 6;
const READ_TURNS = 60;
/** How long pages get to load again with what was written. */
const SETTLE_MS = Number(process.env.INSPA_SAMPLE_SETTLE_MS) || 10_000;

/** The AI at work: which thing it is on, how many are done, and why it gave up. Kept once it has ended, until the next one. */
interface Writing {
  /** `writing` also while it reads the code first, for an app that never says what its data looks like: `total` is 0 then. */
  state: "writing" | "done" | "failed" | "stopped";
  now: string[];
  done: number;
  total: number;
  error?: string;
}

export function createSampleDataApi(opts: {
  root: string;
  agent?: () => AgentAdapter | null;
  /** Where the app's own server answers. */
  appUrl?: () => string;
}) {
  const dir = sampleDirOf(opts.root);
  const read = createSampleReader(dir);
  const status = (rows = false) => ({
    on: sampleOn(dir),
    made: read() !== null,
    onServer: rendersOnServer(opts.root),
    agent: agentOf()?.name ?? null,
    writtenBy: read()?.model.writtenBy ?? null,
    writing,
    pages: sampleReports(opts.root, sampleOn(dir)),
    standIn: standInNote(opts.root),
    ...(rows ? { tables: read()?.sample.tables() ?? [] } : {}),
  });
  /** How the sample person signed up through the app's own form: the same for as long as the rows are kept. */
  let joined: SignIn | null = null;
  /** They came in through its sign-in page: once more after each fill, which empties the sessions too. */
  let entered = false;
  /** Put the sample data where the app's own server finds it, and sign its person in. */
  async function settle(first = false): Promise<void> {
    const own = !!standInNote(opts.root)?.database;
    const pages = async (re: RegExp) => {
      const { routes } = await appRoutes(opts.root).catch(() => ({ routes: [] }));
      return routes.map((r) => r.path).filter((p) => re.test(p) && SIGN_IN_PAGE.test(p) && !/[:*]/.test(p));
    };
    if (entered) joined = null;
    entered = false;
    if (first) {
      joined = null;
      forgetSignIn(opts.root);
      await emptyDatabase(opts.root).catch(() => undefined);
      if (own && opts.appUrl) {
        joined = await signUp(opts.appUrl(), await pages(/sign-?up|register|join/i)).catch(() => null);
      }
    }
    const password = own && !joined ? await samplePassword(opts.root).catch(() => null) : null;
    await fillDatabase(opts.root, joined !== null, password?.hash).catch(() => null);
    // No form to sign up with took them: everyone's password is known, so the first person signs in with it.
    if (password && opts.appUrl) {
      const text = (v: unknown) => (typeof v === "string" ? v : undefined);
      const row = await withPeople(opts.root, async (p) => p?.person()).catch(() => undefined);
      const [email, username] = [text(row?.email), text(row?.username ?? row?.handle)];
      joined = await signUp(opts.appUrl(), await pages(/sign-?in|log-?in/i), {
        password: password.word,
        ...(email ? { email } : {}),
        ...(username ? { username } : {}),
      }).catch(() => null);
      entered = joined !== null;
    }
    // A real database doesn't know the sample person.
    if (!own && !standInNote(opts.root)?.noDatabase && findDatabase(appFolders(opts.root))) return;
    await withPeople(opts.root, (people) => signIn(opts.root, people, joined && { ...joined })).catch(() => null);
  }
  let before: SampleModel | null = null;
  let writing: Writing | null = null;
  let stop: AbortController | null = null;
  /** The person's AI, when it can answer without changing files. */
  const agentOf = (): AgentAdapter | null => {
    try {
      const a = opts.agent?.() ?? null;
      return a?.planOpen ? a : null;
    } catch {
      return null;
    }
  };

  /** Has the AI write every thing's records, a few at a time, and keeps them together at the end: the pages change once. */
  async function write(agent: AgentAdapter, about: string | undefined): Promise<void> {
    const run: Writing = { state: "writing", now: [], done: 0, total: 0 };
    const mine = new AbortController();
    writing = run;
    stop = mine;
    const ask = (prompt: string) =>
      agent.planOpen!({ prompt, context: { target: { file: "package.json", line: 1 } } }, prompt, { cwd: opts.root, signal: mine.signal, turns: READ_TURNS });
    let wrong: string | undefined;
    /** Read what the pages asked for and the code says too little of; false when there is nothing left to read. */
    const learn = async (): Promise<boolean> => {
      const pages = [true, false].flatMap((on) => Object.values(sampleReports(opts.root, on)) as Array<{ used?: string[]; failed?: string[] }>);
      const asked = pages.flatMap((p) => [...(p.used ?? []), ...(p.failed ?? [])]);
      const model = readSampleModel(dir);
      const keys = model
        ? unknownRequests(model, [...new Set(asked)])
            .filter((k) => !tried.has(k))
            .slice(0, READ_AT_MOST)
        : [];
      for (const k of keys) tried.add(k);
      const groups = Array.from({ length: Math.ceil(keys.length / READ_TOGETHER) }, (_, i) => keys.slice(i * READ_TOGETHER, (i + 1) * READ_TOGETHER));
      let found = 0;
      const one = async (): Promise<void> => {
        for (let group = groups.shift(); group && !mine.signal.aborted; group = groups.shift())
          try {
            const read = takeRead(group, await ask(sampleReadingPrompt(group)));
            // Kept at once: the pages it is about need not wait for the others.
            if (!mine.signal.aborted) learnShapes(dir, read);
            found += Object.keys(read).length;
          } catch (e) {
            wrong ??= e instanceof Error ? e.message : String(e);
          }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, one));
      return !mine.signal.aborted && found > 0;
    };
    const tried = new Set<string>();
    const app = projectContext(opts.root);
    const had = new Set<string>();
    /** Write the records of what isn't written yet, and put them on the pages; false when there was nothing. */
    const fill = async (): Promise<boolean> => {
      const tables = read()?.sample.tables() ?? [];
      const left = tables.filter((t) => !had.has(t.id));
      for (const t of left) had.add(t.id);
      run.total += left.length;
      const written: NonNullable<SampleModel["written"]> = {};
      const next = async (): Promise<void> => {
        for (let t = left.shift(); t && !mine.signal.aborted; t = left.shift()) {
          const { id } = t;
          run.now.push(id);
          try {
            const prompt = sampleWritingPrompt(t, {
              app,
              about,
              others: tables.filter((x) => x.id !== id).map((x) => x.id),
              today: new Date().toISOString().slice(0, 10),
            });
            const got = takeWritten(t, await ask(prompt));
            if (got) Object.assign(written, got);
            else wrong ??= "Its answer wasn't a list of records.";
          } catch (e) {
            wrong ??= e instanceof Error ? e.message : String(e);
          }
          run.now = run.now.filter((x) => x !== id);
          run.done++;
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, next));
      const model = readSampleModel(dir);
      if (mine.signal.aborted || !model || !Object.keys(written).length) return false;
      const more = run.state === "done";
      if (!more) before = model;
      writeSampleModel(dir, {
        ...model,
        ...(more ? {} : { edits: {} }),
        written: { ...(more ? model.written : {}), ...written },
        writtenBy: { agent: agent.name, ...(about ? { about } : {}) },
      });
      await settle();
      return true;
    };
    const learned = await learn();
    if (mine.signal.aborted) return;
    const wrote = await fill();
    if (mine.signal.aborted) return;
    if (!wrote && !learned) {
      run.state = "failed";
      run.error = wrong ?? "This app's code doesn't say what its data looks like.";
      return;
    }
    run.state = "done";
    // A page that broke on its first answer asks for the rest now.
    for (let round = 0; round < 2; round++) {
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      if (mine.signal.aborted || writing !== run || !(await learn())) return;
      await fill();
    }
  }
  const halt = () => {
    stop?.abort();
    if (writing?.state === "writing") writing.state = "stopped";
  };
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
    let body: { action?: unknown; thing?: unknown; i?: unknown; values?: unknown; about?: unknown };
    try {
      body = ((await readJsonBody(req, { maxBytes: 1_000_000 })) ?? {}) as typeof body;
    } catch (e) {
      sendJson(res, bodyErrorStatus(e), { ok: false, error: "The request body is not valid JSON" });
      return true;
    }
    const refuse = (code: number, error: string): true => (sendJson(res, code, { ok: false, error }), true);
    const model = readSampleModel(dir);
    if (body.action === "off") {
      halt();
      setSampleOn(dir, false);
      forgetSignIn(opts.root);
      await emptyDatabase(opts.root).catch(() => undefined);
    } else if (body.action === "stop") halt();
    else if (body.action === undefined || body.action === "fill") {
      try {
        // Its own ignore file, so what is made here is in no pull request.
        await ensureScratchDir(path.dirname(path.dirname(dir)));
        await (filling ??= learnTables(opts.root)
          .catch(() => null)
          .then(() => refreshSampleModel(dir, opts.root))
          .then(() => settle(!sampleOn(dir)))
          .finally(() => {
            filling = null;
          }));
      } catch {
        if (!model) return refuse(500, "Inspa couldn't read this app's code, so it can't make data for it.");
      }
      setSampleOn(dir, true);
    } else if (!model) return refuse(409, "There is no sample data yet.");
    else if (body.action === "write") {
      const agent = agentOf();
      if (!agent) return refuse(409, "Connect an AI in Settings first.");
      if (writing?.state !== "writing") void write(agent, typeof body.about === "string" ? body.about.trim().slice(0, 500) || undefined : undefined);
    } else if (body.action === "new") {
      halt();
      before = model;
      const { written: _, writtenBy: __, ...rest } = model;
      writeSampleModel(dir, { ...rest, seed: model.seed + 1, edits: {} });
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
    if (body.action === "new" || body.action === "back" || body.action === "edit") await settle();
    sendJson(res, 200, { ok: true, ...status() });
    return true;
  };
}
