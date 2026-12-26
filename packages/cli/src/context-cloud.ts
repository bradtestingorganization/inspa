/**
 * The context a person keeps in Inspa Cloud too (its repo: inspa-cloud, `server/src/context.ts`): copies of pieces of the
 * whole project's, made and taken out by hand, one at a time. Calls can be private, so nothing goes there by itself.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { STILLS } from "@inspa/core";
import type { ContextCloud } from "@inspa/protocol";
import { credentialsPath, readCredentials, type CloudDeps } from "./cloud-auth.js";
import { changeSignIn, signInState } from "./cloud-sign-in.js";
import type { createContextStore } from "./context-store.js";
import { asPerson, NOT_ANSWERING, projectName, sendFile, ShareError, SIGNED_OUT } from "./share.js";

type Store = ReturnType<typeof createContextStore>;
interface Kept {
  name: string;
  title: string;
  kind: ContextCloud["items"][number]["kind"];
  size: number;
  sha: string;
  at: number;
}
interface Answer {
  items: Kept[];
  used: number;
  limits: NonNullable<ContextCloud["limits"]>;
}

const TOO_OLD = "This Inspa Cloud can't keep context yet. It needs an update first.";
const shaOf = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

/** The files here that were read already, so a look at the list doesn't read every video again. */
const shas = new Map<string, { at: number; size: number; sha: string }>();
function shaAt(file: string): string {
  const { mtimeMs, size } = statSync(file);
  const known = shas.get(file);
  if (known?.at === mtimeMs && known.size === size) return known.sha;
  const sha = shaOf(readFileSync(file));
  shas.set(file, { at: mtimeMs, size, sha });
  return sha;
}

export function createContextCloud(root: string, store: Store, deps: CloudDeps = {}) {
  const project = projectName(root);
  const at = (part: string, query: Record<string, string>) => `/api/context${part}?${new URLSearchParams({ project, ...query })}`;

  const read = () =>
    asPerson<Answer>(deps, "GET", at("", {})).catch((e: unknown) => {
      throw e instanceof ShareError && e.status === 404 ? new ShareError(TOO_OLD) : e;
    });

  async function download(name: string): Promise<Buffer> {
    const who = readCredentials(credentialsPath(deps.env));
    if (!who) throw new ShareError(SIGNED_OUT, 401);
    const res = await (deps.fetch ?? fetch)(who.cloud + at("/file", { name }), {
      headers: { authorization: `Bearer ${who.token}` },
      signal: AbortSignal.timeout(120_000),
    }).catch(() => undefined);
    const bytes = res?.ok ? await res.arrayBuffer().catch(() => undefined) : undefined;
    if (bytes) return Buffer.from(bytes);
    throw new ShareError(res?.status === 404 ? "That isn't in Inspa Cloud any more." : NOT_ANSWERING, res?.status === 404 ? 404 : 502);
  }

  async function send(name: string, title: string, kind: string, data: Buffer): Promise<void> {
    const sha = shaOf(data);
    const { missing } = await asPerson<{ missing: boolean }>(deps, "POST", "/api/context", { project, name, title, kind, sha, size: data.length });
    if (missing) await sendFile(deps, sha, data);
  }

  return {
    async state(): Promise<ContextCloud> {
      const state: ContextCloud = { ...(await signInState(deps)), items: [], used: 0, limits: null };
      if (!state.account) return state;
      try {
        const { items, used, limits } = await read();
        const names = new Set(items.map((i) => i.name));
        const own = items.filter((i) => !i.name.endsWith(STILLS) || !names.has(i.name.slice(0, -STILLS.length)));
        const shown = own.map(async ({ name, title, kind, size, sha, at }) => {
          const file = await store.fileOf("project", name).catch(() => undefined);
          const here = !file ? "missing" : statSync(file).size === size && shaAt(file) === sha ? "same" : statSync(file).mtimeMs > at ? "newer" : "older";
          return { name, title, kind, size, here } as const;
        });
        return { ...state, items: await Promise.all(shown), used, limits };
      } catch (e) {
        if (!(e instanceof ShareError)) throw e;
        // One that can't keep context yet says so when something is to be kept, not at every look.
        return { ...state, ...(e.message === TOO_OLD ? {} : { problem: e.message }), ...(e.status === 401 ? { account: null } : {}) };
      }
    },

    signIn: (action: "start" | "cancel" | "sign-out") => changeSignIn(deps, action),

    async keep(name: string): Promise<void> {
      const file = await store.fileOf("project", name);
      const { limits } = await read();
      const { size } = statSync(file);
      const mb = (n: number) => Math.ceil(n / 1024 / 1024);
      // Before it is read: a video here can be much bigger.
      if (size > limits.file)
        throw new ShareError(`This is ${mb(size)} MB. Inspa Cloud takes files of up to ${mb(limits.file)} MB, so it stays only on your computer.`, 413);
      const { title, kind } = (await store.list()).entries.find((e) => e.in === "project" && e.name === name)!;
      if (existsSync(file + STILLS)) await send(name + STILLS, title, "picture", readFileSync(file + STILLS));
      await send(name, title, kind, readFileSync(file));
    },

    /** The copy there, to this computer: one that isn't here, or is older here. */
    async bring(name: string): Promise<void> {
      const { items } = await read();
      const kept = items.find((i) => i.name === name);
      if (!kept) throw new ShareError("That isn't in Inspa Cloud any more.", 404);
      const stills = items.some((i) => i.name === name + STILLS) ? await download(name + STILLS) : undefined;
      const bytes = await download(name);
      const here = await store.fileOf("project", name).catch(() => undefined);
      await store.bring(name, bytes, { at: kept.at, over: !!here && statSync(here).mtimeMs < kept.at, ...(stills ? { stills } : {}) });
    },

    takeOut: (name: string) => asPerson<unknown>(deps, "DELETE", at("", { name })),
  };
}
