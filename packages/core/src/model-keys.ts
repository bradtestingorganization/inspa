/**
 * The model services a person added to the chat (agents `model-services.ts`), in `<config dir>/model-keys.json`: the API
 * key, the address it works at, the picked model, and the service's model list as last read. The file is the person's
 * alone (0600), beside their other sign-ins and never in a project. The key leaves it only for the Claude Code process of a
 * run on that service. Read on every run, so a change applies to the next one.
 */
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { firstModel, MODEL_SERVICES, type ServiceConnection, type ServiceModel } from "@inspa/agents";
import { isModelService, type ModelServiceId } from "@inspa/protocol";
import { writeFileAtomic } from "./atomic-write.js";
import { userConfigDir, type ReadProviderOptions } from "./user-settings.js";

export const MODEL_KEYS_FILE = "model-keys.json";

export interface SavedService extends ServiceConnection {
  model: string;
  models: readonly ServiceModel[];
  /** When `models` was read, in ms; 0: never. */
  readAt: number;
}

type Place = Omit<ReadProviderOptions, "readFile">;

export function modelKeysPath(o: Place = {}): string {
  const platform = o.platform ?? process.platform;
  return (platform === "win32" ? path.win32 : path.posix).join(userConfigDir(o.env ?? process.env, platform, o.home ?? homedir()), MODEL_KEYS_FILE);
}

function readAll(o: ReadProviderOptions): Record<string, Record<string, unknown>> {
  try {
    const file = modelKeysPath(o);
    const all = JSON.parse(o.readFile ? (o.readFile(file) ?? "") : readFileSync(file, "utf8")) as unknown;
    return all && typeof all === "object" && !Array.isArray(all) ? (all as Record<string, Record<string, unknown>>) : {};
  } catch {
    return {};
  }
}

const isModel = (v: unknown): v is ServiceModel => {
  const x = v as Partial<ServiceModel> | null;
  return typeof x?.id === "string" && typeof x.name === "string" && typeof x.hint === "string";
};

/** What is saved for `id`; undefined when the person hasn't added it. */
export function readModelService(id: ModelServiceId, o: ReadProviderOptions = {}): SavedService | undefined {
  const s = readAll(o)[id];
  if (!s || typeof s.key !== "string" || !s.key) return undefined;
  const saved = Array.isArray(s.models) ? s.models.filter(isModel) : [];
  // A service with no list to read has the ones Inspa knows, also when an older Inspa saved them.
  const models = saved.length && MODEL_SERVICES[id].lists ? saved : MODEL_SERVICES[id].models;
  return {
    id,
    key: s.key,
    ...(typeof s.address === "number" ? { address: s.address } : {}),
    model: typeof s.model === "string" && s.model ? s.model : firstModel(id, models),
    models,
    readAt: typeof s.readAt === "number" ? s.readAt : 0,
  };
}

export const addedModelServices = (o: ReadProviderOptions = {}): ModelServiceId[] =>
  Object.keys(readAll(o)).filter((id): id is ModelServiceId => isModelService(id) && !!readModelService(id, o));

/** One write at a time: two at once would each keep only its own change. */
let writing: Promise<unknown> = Promise.resolve();

/** Merge `patch` into what is saved for `id`; null forgets the service and its key. */
export function writeModelService(id: ModelServiceId, patch: Partial<Omit<SavedService, "id">> | null, o: Place = {}): Promise<void> {
  const next = writing.then(async () => {
    const all = readAll(o);
    if (patch) all[id] = { ...all[id], ...patch };
    else delete all[id];
    const file = modelKeysPath(o);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFileAtomic(file, `${JSON.stringify(all, null, 2)}\n`, "utf8", 0o600);
  });
  writing = next.catch(() => undefined);
  return next;
}
