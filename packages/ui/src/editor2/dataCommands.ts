/**
 * The data commands the frame menu offers (DA-4, DA-7): the designer's agent makes fixtures for the frame's calls as a
 * normal run (the runs tray follows it), a body is written as one fixture by hand, Reset drops the frame's in-memory
 * edits and loads it again, "Save as state" writes the edited collections into a new state folder, and Slow adds
 * 1.5 s to every request the frame makes (`inspa:data-slow`, per frame, for this editor session only).
 */
import {
  agentName,
  sampleActions,
  sampleData,
  setFrameSlow,
  setSampleData,
  type DataResult,
  type FrameCommands,
  type SampleCommands,
  type SampleTable,
  type SampleWriting,
  type StandIn,
} from "@inspa/editor";
import { PROTOCOL_VERSION } from "@inspa/protocol";
import { createHttp } from "../api/http.js";
import { PROMPT_EVENT, type PromptDetail } from "./hostRuns.js";

/** Fired on `window` when a state was saved: the state list (hostStates.ts) reads the daemon's again. */
export const STATES_CHANGED = "inspa:data-states-changed";

const field = (v: unknown, k: string): unknown => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined);

type Post = (path: string, body: unknown) => Promise<{ status: number; ok: boolean; json: unknown }>;

/** One daemon answer as a data command's result. */
function dataResult(r: { status: number; ok: boolean; json: unknown }): DataResult {
  if (r.ok && field(r.json, "error") === undefined) return { ok: true };
  const error = field(r.json, "error");
  if (error === "no-agent") return { ok: false, reason: "no-agent" };
  if (r.status === 404 || r.status === 405) return { ok: false, reason: "unavailable" };
  const message = typeof error === "string" ? error : field(r.json, "message");
  return { ok: false, reason: "error", ...(typeof message === "string" ? { message } : {}) };
}

/** Fired on `window` with a {@link DataRunDetail} each time the generate run moves: the runs tray (hostRuns.ts) shows it as a card. */
export const DATA_RUN_EVENT = "inspa:data-run";

export interface DataRunDetail {
  id: string;
  label: string;
  state: "running" | "landed" | "failed";
  agent?: string;
  /** Dollars, only when the agent reported them. */
  cost?: number;
  /** A failed run's words: "2 fixtures didn't pass: GET /api/x: body[0].due missing". */
  error?: string;
  /** The manifest keys that did not pass: Retry runs only these. */
  failedKeys: string[];
  /** The History step the fixtures landed as. */
  step?: number;
}

const failedLine = (failed: Array<{ key?: string; errors?: string[] }>): string =>
  `${failed.length} ${failed.length === 1 ? "fixture didn't" : "fixtures didn't"} pass: ${failed.map((f) => `${f.key}: ${f.errors?.[0] ?? "wrong shape"}`).join("; ")}`;

/** One `GET /api/data/status` `run`, as the card's detail (null for something that is not a run). */
export function dataRunDetail(run: unknown): DataRunDetail | null {
  const o = (k: string) => field(run, k);
  if (typeof o("runId") !== "string") return null;
  const failed = Array.isArray(o("failed")) ? (o("failed") as Array<{ key?: string; errors?: string[] }>) : [];
  const usage = o("usage") as { costUsd?: unknown } | undefined;
  const raw = o("state");
  const error = typeof o("error") === "string" ? (o("error") as string) : failed.length ? failedLine(failed) : undefined;
  return {
    id: o("runId") as string,
    label: typeof o("label") === "string" ? (o("label") as string) : "Generating sample data",
    state: raw === "running" ? "running" : raw === "failed" || failed.length ? "failed" : "landed",
    ...(typeof o("agent") === "string" ? { agent: o("agent") as string } : {}),
    ...(typeof usage?.costUsd === "number" ? { cost: usage.costUsd } : {}),
    ...(error ? { error } : {}),
    failedKeys: failed.flatMap((f) => (typeof f.key === "string" ? [f.key] : [])),
    ...(typeof o("step") === "number" ? { step: o("step") as number } : {}),
  };
}

type Get = (path: string) => Promise<{ status: number; ok: boolean; json: unknown }>;
const post: Post = async (path, body) => {
  const http = createHttp("", (...a) => fetch(...a));
  return http.postJson(path, body);
};
const get: Get = async (path) => {
  const res = await fetch(path);
  return { status: res.status, ok: res.ok, json: await res.json().catch(() => ({})) };
};
const emitRun = (d: DataRunDetail) => {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(DATA_RUN_EVENT, { detail: d }));
};

/**
 * Generate the fixtures for `keys` as a normal run (DA-4, E11): the daemon starts it, this follows it through
 * `GET /api/data/status` and tells the runs tray (`DATA_RUN_EVENT`) until it ends. Resolves once it has ended (so the
 * frame loads again on the real fixtures); a run that didn't land is an error with its failure line.
 */
export async function generateAsRun(
  keys: string[],
  send: Post = post,
  read: Get = get,
  wait = 800,
  emit: (d: DataRunDetail) => void = emitRun,
): Promise<DataResult> {
  const first = await send("/api/data/generate", { endpoints: keys });
  const result = dataResult(first);
  const runId = field(first.json, "runId");
  if (!result.ok || typeof runId !== "string") return result;
  for (let i = 0; i < 1500; i++) {
    const d = dataRunDetail(field(await read("/api/data/status"), "run"));
    if (d && d.id === runId) {
      emit(d);
      if (d.state !== "running") return d.state === "failed" ? { ok: false, reason: "error", message: d.error ?? "The run didn't land." } : { ok: true };
    }
    await new Promise((r) => setTimeout(r, wait));
  }
  return { ok: false, reason: "error", message: "Generating is taking too long." };
}

export function dataCommands(
  reload: (id: string) => unknown,
  send: Post = post,
  frameWindow: (id: string) => Window | null | undefined = () => null,
): Pick<FrameCommands, "generateData" | "saveFixture" | "resetData" | "saveDataState" | "setDataSlow"> {
  const run = async (path: string, body: unknown, id: string): Promise<DataResult> => {
    let result: DataResult;
    try {
      result = dataResult(await send(path, body));
    } catch {
      return { ok: false, reason: "error", message: "inspa couldn't be reached." };
    }
    if (result.ok) reload(id);
    return result;
  };
  return {
    generateData: async (id, keys) => {
      let result: DataResult;
      try {
        result = await generateAsRun(keys, send);
      } catch {
        return { ok: false, reason: "error", message: "inspa couldn't be reached." };
      }
      // Reload even when some fixtures didn't pass: the ones that landed answer their calls now.
      if (result.ok || result.reason === "error") reload(id);
      return result;
    },
    saveFixture: (id, key, body, status) => run("/api/data/fixture", { key, body, ...(status ? { status } : {}) }, id),
    resetData: (id) => {
      frameWindow(id)?.postMessage({ type: "inspa:data-reset", version: PROTOCOL_VERSION }, "*");
      reload(id);
    },
    // No reload: the frame already shows the edits, and the new state is only a name in the list.
    saveDataState: async (_id, name, files) => {
      try {
        const r = dataResult(await send("/api/data/save-state", { name, files }));
        if (r.ok && typeof window !== "undefined") window.dispatchEvent(new Event(STATES_CHANGED));
        return r;
      } catch {
        return { ok: false, reason: "error", message: "inspa couldn't be reached." };
      }
    },
    setDataSlow: (id, on) => {
      setFrameSlow(id, on);
      frameWindow(id)?.postMessage({ type: "inspa:data-slow", version: PROTOCOL_VERSION, on }, "*");
    },
  };
}

const SAMPLE = "/api/fixtures/sample";
/** What the AI reads when an app asks no backend for anything: its data has to be in its own files. */
const DATA_IN_CODE =
  "This app has no backend and its pages ask for no data, so they look empty or hold a placeholder. Write believable made-up records that fit the app into one data file of its own, typed when the app is, and have the pages that list or show such things read them from there. Keep the records in agreement with each other across pages. Invented people and companies only. Add no dependency and no network request, and leave the look of the pages alone.";
/** Fired on `window` when sample data was switched on or off, or changed. */
export const SAMPLE_CHANGED = "inspa:sample-changed";

/** What the daemon says about sample data (cli sample-data-api.ts), after every read and change. */
export interface SampleStatus {
  on?: boolean;
  onServer?: boolean;
  standIn?: StandIn | null;
  agent?: string | null;
  writtenBy?: { agent: string; about?: string } | null;
  writing?: (SampleWriting & { state: "writing" | "done" | "failed" | "stopped"; error?: string }) | null;
  pages?: Record<string, unknown>;
}
export function takeSampleStatus(b: SampleStatus): void {
  setSampleData({
    on: b.on === true,
    onServer: b.onServer === true,
    standIn: b.standIn ?? null,
    agent: b.agent ?? null,
    writtenBy: b.writtenBy ?? null,
    writing: b.writing?.state === "writing" ? b.writing : null,
  });
}

function pagesAgain(root: ParentNode): void {
  window.dispatchEvent(new Event(STATES_CHANGED));
  window.dispatchEvent(new Event(SAMPLE_CHANGED));
  for (const el of root.querySelectorAll("[data-frame] iframe")) {
    const src = el.getAttribute("src");
    if (src) el.setAttribute("src", src);
  }
}

let following: Promise<boolean> | null = null;
/** Keeps up with the AI that is writing until it ends: true once its data is on the pages, false when it was stopped. */
export function followSampleWriting(root: ParentNode, wait = 900): Promise<boolean> {
  return (following ??= (async () => {
    for (;;) {
      const r = await fetch(SAMPLE).catch(() => null);
      const b = r?.ok ? ((await r.json().catch(() => null)) as SampleStatus | null) : null;
      if (b) {
        takeSampleStatus(b);
        const { writing } = b;
        if (writing?.state !== "writing") {
          if (writing?.state === "failed")
            throw new Error(`${agentName(b.agent)} couldn't write the data, so Inspa's own stays. ${writing.error ?? ""}`.trim());
          if (writing?.state !== "done") return false;
          pagesAgain(root);
          return true;
        }
      }
      await new Promise((done) => setTimeout(done, wait));
    }
  })().finally(() => {
    following = null;
  }));
}

/** Sample data over `/api/fixtures/sample`. Every page loads again after each change: they all show the same records. */
export function sampleCommands(root: ParentNode): SampleCommands {
  return {
    ask: (about) => {
      const detail: PromptDetail = {
        prompt: about ? `Fill the pages with sample data: ${about}` : "Fill the pages with sample data",
        target: { kind: "open" },
        context: DATA_IN_CODE,
      };
      window.dispatchEvent(new CustomEvent(PROMPT_EVENT, { detail }));
    },
    act: async (a) => {
      const r = await fetch(SAMPLE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(a) });
      const body = (await r.json().catch(() => ({}))) as SampleStatus & { error?: string };
      if (!r.ok) throw new Error(body.error ?? "Couldn't change the sample data");
      takeSampleStatus(body);
      if (a.action === "write") return followSampleWriting(root);
      if (a.action === "off") setSampleData({ editing: null });
      if (a.action !== "stop") pagesAgain(root);
      return true;
    },
    tables: async () => {
      const r = await fetch(`${SAMPLE}?rows`);
      return r.ok ? (((await r.json()) as { tables?: SampleTable[] }).tables ?? []) : [];
    },
  };
}

/** The frame menu's "Fill with sample data". Only a page opened through Inspa's own address can be filled. */
export async function fillSampleData(root: ParentNode): Promise<void> {
  if (!Object.keys(sampleData().pages).length) throw new Error("This app is opened at its own address, so Inspa can't fill it with sample data.");
  const sample = sampleCommands(root);
  // Thrown, not toasted: whoever asked says what went wrong in its own place.
  await sample.act({ action: "fill" });
  if (sampleData().agent) sampleActions(sample).write();
}
