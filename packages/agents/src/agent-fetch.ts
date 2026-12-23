/**
 * "Get Claude Code" (#1390, ON-3): download the vendor's own Claude Code build into the app's data folder, with
 * progress and cancel, and check it against the vendor's published checksum before it is used. find-agent.ts then
 * finds it (after any copy the designer installed themselves).
 *
 * The layout is the one Anthropic's native installer reads (claude.ai/install.sh, checked 11 Dec 2026):
 *   <base>/stable                         -> the current version, as text
 *   <base>/<version>/manifest.json        -> { platforms: { "<os>-<arch>": { checksum: "<sha256 hex>" } } }
 *   <base>/<version>/<os>-<arch>/claude   -> the executable (`claude.exe` on Windows)
 * `INSPA_CLAUDE_DIST_URL` replaces the base (tests point it at a local server; no test reaches the network).
 *
 * The download lands in `<dataDir>/claude/<version>/claude.partial` and is renamed only after its checksum matched,
 * so a cancelled, cut or tampered download never leaves a file find-agent.ts would pick.
 * Auth rule (research §5): this fetches the program only; signing in stays Claude Code's own `/login`.
 */
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The vendor's release bucket, as Anthropic's install script names it. */
export const CLAUDE_DIST_URL = "https://downloads.claude.ai/claude-code-releases";

export interface AgentDownloadProgress {
  version?: string;
  received: number;
  /** Undefined when the server sent no length. */
  total?: number;
}

export interface FetchClaudeOptions {
  /** inspa's agents folder (find-agent `agentDataDir`). */
  dataDir: string;
  /** Default: `INSPA_CLAUDE_DIST_URL`, else {@link CLAUDE_DIST_URL}. */
  baseUrl?: string;
  /** Default: this machine's (`claudePlatform()`). */
  platform?: string;
  signal?: AbortSignal;
  onProgress?: (p: AgentDownloadProgress) => void;
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
}

/** The vendor's name for a platform: `darwin-arm64`, `linux-x64`, `linux-x64-musl`, `win32-x64`. Undefined when it has no build. */
export function claudePlatform(platform: string = process.platform, arch: string = process.arch, musl = isMusl()): string | undefined {
  if (!["darwin", "linux", "win32"].includes(platform) || !["x64", "arm64"].includes(arch)) return undefined;
  return `${platform}-${arch}${platform === "linux" && musl ? "-musl" : ""}`;
}

function isMusl(): boolean {
  if (process.platform !== "linux") return false;
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
  return !report?.header?.glibcVersionRuntime;
}

/** A download that failed; `message` is one plain sentence for the designer. */
export class AgentDownloadError extends Error {
  override readonly name = "AgentDownloadError";
}

async function getOk(f: typeof fetch, url: string, signal?: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await f(url, { signal, redirect: "follow" });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new AgentDownloadError(`Couldn't reach the Claude Code download (${(err as Error).message}). Check the connection, then try again.`, { cause: err });
  }
  if (!res.ok) throw new AgentDownloadError(`The Claude Code download answered ${res.status} for ${url}. Try again later.`);
  return res;
}

/** Download, verify and install Claude Code; resolves to the executable's path. Rejects with an `AbortError` when cancelled. */
export async function fetchClaudeCode(opts: FetchClaudeOptions): Promise<{ path: string; version: string }> {
  const env = opts.env ?? process.env;
  const f = opts.fetch ?? fetch;
  const base = (opts.baseUrl ?? (env.INSPA_CLAUDE_DIST_URL?.trim() || CLAUDE_DIST_URL)).replace(/\/+$/, "");
  const platform = opts.platform ?? claudePlatform();
  if (!platform) throw new AgentDownloadError(`Claude Code has no build for this computer (${process.platform} ${process.arch}).`);
  const signal = opts.signal;

  const version = (await (await getOk(f, `${base}/stable`, signal)).text()).trim();
  if (!/^\d+(\.\d+)*$/.test(version))
    throw new AgentDownloadError(`The Claude Code download named an unexpected version (${JSON.stringify(version.slice(0, 40))}).`);
  opts.onProgress?.({ version, received: 0 });

  const manifest = (await (await getOk(f, `${base}/${version}/manifest.json`, signal)).json().catch(() => ({}))) as {
    platforms?: Record<string, { checksum?: string }>;
  };
  const checksum = manifest.platforms?.[platform]?.checksum?.toLowerCase();
  if (!checksum || !/^[0-9a-f]{64}$/.test(checksum))
    throw new AgentDownloadError(`The Claude Code download has no checksum for ${platform}, so it wasn't installed.`);

  const exe = platform.startsWith("win32") ? "claude.exe" : "claude";
  const dir = join(opts.dataDir, "claude", version);
  const final = join(dir, exe);
  const partial = `${final}.partial`;
  mkdirSync(dir, { recursive: true });
  const res = await getOk(f, `${base}/${version}/${platform}/${exe}`, signal);
  const total = Number(res.headers.get("content-length")) || undefined;
  const hash = createHash("sha256");
  const out = await open(partial, "w");
  let received = 0;
  try {
    if (!res.body) throw new AgentDownloadError("The Claude Code download sent nothing.");
    const reader = res.body.getReader();
    for (;;) {
      if (signal?.aborted) throw abortError();
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      received += value.byteLength;
      await out.write(value);
      opts.onProgress?.({ version, received, ...(total ? { total } : {}) });
    }
    await out.close();
    const got = hash.digest("hex");
    if (got !== checksum) throw new AgentDownloadError("The downloaded Claude Code didn't match the vendor's checksum, so it wasn't installed. Try again.");
    if (!exe.endsWith(".exe")) chmodSync(partial, 0o755);
    renameSync(partial, final);
    return { path: final, version };
  } catch (err) {
    await out.close().catch(() => undefined);
    rmSync(partial, { force: true });
    void res.body?.cancel().catch(() => undefined);
    if ((err as Error).name === "AbortError" || err instanceof AgentDownloadError) throw err;
    throw new AgentDownloadError(`The Claude Code download stopped (${(err as Error).message}). Try again.`, { cause: err });
  }
}

function abortError(): Error {
  const e = new Error("The download was cancelled.");
  e.name = "AbortError";
  return e;
}

/** OpenAI's own installer for macOS and Linux (learn.chatgpt.com/docs/codex/cli, checked 23 Dec 2026). */
export const CODEX_INSTALL_URL = "https://chatgpt.com/codex/install.sh";

/** Download OpenAI's Codex installer to a file of its own, to be run without prompts. `INSPA_CODEX_INSTALL_URL` replaces it (tests). */
export async function fetchCodexInstaller(opts: { env?: Record<string, string | undefined>; fetch?: typeof fetch; signal?: AbortSignal } = {}): Promise<{
  file: string;
  remove: () => void;
}> {
  const url = (opts.env ?? process.env).INSPA_CODEX_INSTALL_URL?.trim() || CODEX_INSTALL_URL;
  let script: string;
  try {
    const res = await (opts.fetch ?? fetch)(url, { redirect: "follow", ...(opts.signal ? { signal: opts.signal } : {}) });
    script = res.ok ? await res.text() : "";
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    script = "";
  }
  if (!script.startsWith("#!")) throw new AgentDownloadError("Couldn't get Codex from OpenAI. Check your connection, then try again.");
  const dir = mkdtempSync(join(tmpdir(), "inspa-codex-"));
  const file = join(dir, "install.sh");
  writeFileSync(file, script, { mode: 0o600 });
  return { file, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
