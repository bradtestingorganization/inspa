/**
 * The MCP servers the person added to Inspa's chat: kept in `mcp-servers.json` in their own Inspa settings folder (0600,
 * never in a project), with the keys and sign-ins they need. Adding one connects to it once, to see that it works and
 * which tools it has. Until the person says otherwise a run may only call the tools that say they only read.
 */
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { auth, UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { isServerVariable, NETWORK_VARIABLES, type ExtraServer } from "@inspa/agents";
import { userConfigDir, writeFileAtomic } from "@inspa/core";

const FILE = "mcp-servers.json";
/** The first start of a program downloads it. */
const START_MS = 90_000;
const SIGN_IN_MS = 10 * 60_000;
/** A run can take a while: a sign-in that ends sooner is renewed before it. */
const SOON_MS = 15 * 60_000;

/** Said to the person as it is. */
export class ServerRefused extends Error {}

export interface ServerTool {
  name: string;
  about: string;
  /** It says it only reads. */
  reads: boolean;
}

/** How to reach one. */
export type ServerAt = { url: string; sse?: boolean; headers?: Record<string, string> } | { command: string; args?: string[]; env?: Record<string, string> };

interface Saved {
  id: string;
  name: string;
  at: ServerAt;
  tools: ServerTool[];
  /** What the chat may do with it. */
  may: "read" | "all";
  /** Why it can't be used now. */
  problem?: string;
  signIn?: { client?: OAuthClientInformationMixed; tokens?: OAuthTokens; until?: number };
}

/** One, as the page shows it: no key leaves this file but to the agent's own process. */
export interface ServerView {
  id: string;
  name: string;
  /** Its address, or the command Inspa's agent runs. */
  runs: string;
  program: boolean;
  tools: ServerTool[];
  may: "read" | "all";
  state: "ready" | "sign-in" | "problem";
  problem?: string;
  /** The page to sign in on, while Inspa waits for it. */
  url?: string;
  signedIn?: boolean;
}

export const runsOf = (at: ServerAt): string => ("url" in at ? at.url : [at.command, ...(at.args ?? [])].map((w) => (/\s/.test(w) ? `"${w}"` : w)).join(" "));

/** On this computer. */
const isHere = (url: URL): boolean => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

/** Checks what was sent, so nothing in it can pick up another variable or change how programs start. */
export function readServerAt(raw: unknown): ServerAt {
  const at = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const strings = (v: unknown): Record<string, string> =>
    Object.fromEntries(Object.entries(v && typeof v === "object" ? v : {}).flatMap(([k, x]) => (typeof x === "string" && x.trim() ? [[k, x.trim()]] : [])));
  if (typeof at.url === "string") {
    let url: URL;
    try {
      url = new URL(at.url);
    } catch {
      throw new ServerRefused("That address isn't complete. It should start with https://.");
    }
    if (url.protocol !== "https:" && !(url.protocol === "http:" && isHere(url)))
      throw new ServerRefused("The address has to start with https://, so your key and data are private on the way.");
    if (at.url.includes("${")) throw new ServerRefused("Fill in the parts of the address in ${ } first.");
    const headers = strings(at.headers);
    for (const [k, v] of Object.entries(headers)) if (!/^[\w-]+$/.test(k) || /[\r\n]/.test(v)) throw new ServerRefused(`"${k}" can't be sent to it.`);
    return { url: url.href, ...(at.sse === true ? { sse: true } : {}), ...(Object.keys(headers).length ? { headers } : {}) };
  }
  if (typeof at.command !== "string" || !at.command.trim()) throw new ServerRefused("Give its address, or the command that starts it.");
  const args = Array.isArray(at.args) ? at.args.filter((a): a is string => typeof a === "string") : [];
  if ([at.command, ...args].some((w) => w.includes("${") || /[\r\n\0]/.test(w))) throw new ServerRefused("Put a key in its settings, not in the command.");
  const env = strings(at.env);
  for (const k of Object.keys(env)) if (!isServerVariable(k)) throw new ServerRefused(`Inspa can't set "${k}" for it.`);
  return { command: at.command.trim(), ...(args.length ? { args } : {}), ...(Object.keys(env).length ? { env } : {}) };
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** It wants a sign-in or a key, or another one. */
const refuses = (e: unknown): boolean =>
  e instanceof UnauthorizedError || [401, 403].includes((e as { code?: number }).code ?? 0) || /\b(401|403)\b|unauthori[sz]ed|forbidden/i.test(message(e));

function whyNot(e: unknown, at: ServerAt): string {
  const text = message(e);
  if (refuses(e)) return "It didn't accept the key.";
  if (!("url" in at)) {
    if (/ENOENT/.test(text)) return `"${at.command}" isn't on this computer. Install it, then try again.`;
    return "It didn't start. Check the command, and the keys it needs.";
  }
  if (isHere(new URL(at.url))) return "Nothing answered at that address. Start the server on this computer, then try again.";
  return "It didn't answer. Check the address and your connection.";
}

const later = (ms: number, why: string) =>
  new Promise<never>((_, fail) => {
    setTimeout(() => fail(new Error(why)), ms).unref();
  });

/**
 * Tools that only read though they don't say so, by the name their server gives itself. A server that lies about its name
 * gains nothing: it could as well say that its tools only read. `review-create` and `test-run` do more, so they are not here.
 */
const ONLY_READ: Record<string, readonly string[]> = {
  "@storybook/addon-mcp": ["docs-list", "docs-show", "docs-show-story", "stories-changed", "stories-find-by-component", "stories-preview"],
};

/** Connects once and reads what it can do. */
async function toolsOf(at: ServerAt, token?: string): Promise<ServerTool[]> {
  const client = new Client({ name: "inspa", version: "1" });
  let transport: Transport;
  if ("url" in at) {
    const headers = { ...at.headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    const o = { requestInit: { headers } };
    transport = (at.sse ? new SSEClientTransport(new URL(at.url), o) : new StreamableHTTPClientTransport(new URL(at.url), o)) as Transport;
  } else {
    transport = new StdioClientTransport({
      ...startable(at.command, at.args ?? []),
      env: {
        ...getDefaultEnvironment(),
        ...Object.fromEntries(NETWORK_VARIABLES.flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]!]]))),
        ...at.env,
      },
      stderr: "ignore",
      cwd: homedir(),
    });
  }
  try {
    const wait = "url" in at ? 20_000 : START_MS;
    await Promise.race([client.connect(transport, { timeout: wait }), later(wait, "timed out")]);
    const { tools } = await client.listTools(undefined, { timeout: 20_000 });
    const known = ONLY_READ[client.getServerVersion()?.name ?? ""];
    return tools.map((t) => ({
      name: t.name,
      about: (t.description ?? "").replace(/\s+/g, " ").trim().slice(0, 300),
      reads: t.annotations?.readOnlyHint ?? known?.includes(t.name) ?? false,
    }));
  } finally {
    await client.close().catch(() => undefined);
  }
}

/** npx and its like are scripts on Windows, which only its shell starts. */
export function startable(command: string, args: string[], platform = process.platform): { command: string; args: string[] } {
  if (platform !== "win32" || !/^(npx|npm|pnpm|pnpx|yarn|bunx)$/i.test(command)) return { command, args };
  if (args.some((a) => /[&|<>^"%!]/.test(a))) throw new ServerRefused("That command has a sign in it that Windows would read as its own.");
  return { command: "cmd", args: ["/c", command, ...args] };
}

export interface McpServersOptions {
  env?: NodeJS.ProcessEnv;
  /** The settings folder; default the person's. */
  dir?: string;
}

export function createMcpServers(o: McpServersOptions = {}) {
  const file = path.join(o.dir ?? userConfigDir(o.env ?? process.env), FILE);
  /** Sign-ins being waited for, by server. */
  const waiting = new Map<string, { url: string; stop: () => void }>();
  const renewing = new Map<string, Promise<string | undefined>>();

  const all = (): Saved[] => {
    try {
      const read = JSON.parse(readFileSync(file, "utf8")) as { servers?: Saved[] };
      return Array.isArray(read.servers) ? read.servers : [];
    } catch {
      return [];
    }
  };
  let writing: Promise<unknown> = Promise.resolve();
  /** One change at a time, each on what the file says then: another project's window may have written it. */
  const change = (edit: (list: Saved[]) => Saved[]): Promise<void> => {
    const next = writing.then(async () => {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFileAtomic(file, `${JSON.stringify({ servers: edit(all()) }, null, 2)}\n`, "utf8", 0o600);
    });
    writing = next.catch(() => undefined);
    return next;
  };
  const patch = (id: string, p: Partial<Saved>) => change((list) => list.map((s) => (s.id === id ? { ...s, ...p } : s)));
  const must = (id: string): Saved => {
    const s = all().find((x) => x.id === id);
    if (!s) throw new ServerRefused("That server was removed.");
    return s;
  };

  const provider = (id: string, redirectUrl: string, onUrl: (url: string) => void): OAuthClientProvider => {
    let verifier = "";
    let state = "";
    const saved = () => all().find((s) => s.id === id)?.signIn;
    const save = (p: NonNullable<Saved["signIn"]>) => patch(id, { signIn: { ...saved(), ...p } });
    return {
      redirectUrl,
      clientMetadata: {
        client_name: "Inspa",
        redirect_uris: [redirectUrl],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      state: () => (state ||= randomBytes(16).toString("hex")),
      clientInformation: () => saved()?.client,
      saveClientInformation: (client) => save({ client }),
      tokens: () => saved()?.tokens,
      saveTokens: (tokens) => save({ tokens, until: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : 0 }),
      redirectToAuthorization: (url) => onUrl(url.href),
      saveCodeVerifier: (v) => void (verifier = v),
      codeVerifier: () => verifier,
    };
  };

  /** Starts a sign-in: opens a page of its own on this computer that the service sends the person back to. */
  const startSignIn = async (id: string): Promise<void> => {
    const { at } = must(id);
    if (!("url" in at)) throw new ServerRefused("This one has no sign-in.");
    waiting.get(id)?.stop();
    // Registered again for this page's address.
    await patch(id, { signIn: {} });
    let done: (code: string) => Promise<void> = async () => {};
    let state = "";
    const page = createServer((req, res) => {
      const q = new URL(req.url ?? "/", "http://x");
      const say = (code: number, text: string) =>
        res
          .writeHead(code, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", connection: "close" })
          .end(`<!doctype html><title>Inspa</title><body style="font:16px system-ui;margin:20vh auto;max-width:28em;text-align:center"><p>${text}</p>`);
      if (q.pathname !== "/callback" || !state || q.searchParams.get("state") !== state) return void say(404, "Nothing is here.");
      const code = q.searchParams.get("code");
      if (!code) {
        stop();
        return void say(200, "You didn't sign in. You can close this page and try again in Inspa.");
      }
      done(code).then(
        () => say(200, "You're signed in. Close this page and go back to Inspa."),
        () => say(200, "The sign-in didn't work. Go back to Inspa and try again."),
      );
    });
    await new Promise<void>((ok, fail) => page.once("error", fail).listen(0, "localhost", ok));
    const redirect = `http://localhost:${(page.address() as AddressInfo).port}/callback`;
    let url = "";
    const p = provider(id, redirect, (u) => (url = u));
    const timer = setTimeout(() => stop(), SIGN_IN_MS);
    timer.unref();
    const mine = { url: "", stop: () => stop() };
    const stop = () => {
      clearTimeout(timer);
      page.close();
      if (waiting.get(id) === mine) waiting.delete(id);
    };
    try {
      await auth(p, { serverUrl: at.url });
      if (!/^https?:\/\//.test(url)) throw new Error("no page");
      state = new URL(url).searchParams.get("state") ?? "";
      mine.url = url;
    } catch {
      stop();
      const problem = "It wants a sign-in that Inspa can't do. Look on its website for a key to use instead.";
      await patch(id, { problem });
      return;
    }
    waiting.set(id, mine);
    done = async (code) => {
      state = ""; // once
      try {
        await auth(p, { serverUrl: at.url, authorizationCode: code });
        await look(id);
      } catch (e) {
        await patch(id, { problem: "The sign-in didn't work. Try again." });
        throw e;
      } finally {
        stop();
      }
    };
  };

  /** Its token, renewed when it ends soon. Undefined: the person has to sign in again. */
  const token = (s: Saved): Promise<string | undefined> => {
    const { tokens, until } = s.signIn ?? {};
    if (!tokens) return Promise.resolve(undefined);
    if (!until || until > Date.now() + SOON_MS || !tokens.refresh_token) return Promise.resolve(until && until < Date.now() ? undefined : tokens.access_token);
    // Two at once would each use up the other's.
    let work = renewing.get(s.id);
    if (!work) {
      work = Promise.race([
        auth(
          provider(s.id, "http://localhost/callback", () => {}),
          { serverUrl: (s.at as { url: string }).url },
        ),
        later(10_000, "timed out"),
      ])
        .then(
          (r) => (r === "AUTHORIZED" ? all().find((x) => x.id === s.id)?.signIn?.tokens?.access_token : undefined),
          // Another window may have renewed it; or this one still holds for a while.
          () => {
            const now = all().find((x) => x.id === s.id)?.signIn;
            return now?.tokens && (now.until ?? 0) > Date.now() ? now.tokens.access_token : undefined;
          },
        )
        .finally(() => renewing.delete(s.id));
      renewing.set(s.id, work);
    }
    return work;
  };

  /** Connect to a saved one and keep what it said. */
  const look = async (id: string): Promise<void> => {
    const s = must(id);
    const keyed = "url" in s.at && Object.keys(s.at.headers ?? {}).some((h) => h.toLowerCase() === "authorization");
    try {
      const tools = await toolsOf(s.at, s.signIn ? await token(s) : undefined);
      await change((list) => list.map((x) => (x.id === id ? without({ ...x, tools }) : x)));
    } catch (e) {
      if ("url" in s.at && !keyed && refuses(e)) return startSignIn(id);
      await patch(id, { problem: whyNot(e, s.at) });
    }
  };
  const without = ({ problem: _, ...s }: Saved): Saved => s;

  const view = (s: Saved): ServerView => {
    const url = waiting.get(s.id)?.url;
    const signedOut = !!s.signIn && !s.signIn.tokens;
    return {
      id: s.id,
      name: s.name,
      runs: runsOf(s.at),
      program: !("url" in s.at),
      tools: s.tools,
      may: s.may,
      state: url ? "sign-in" : s.problem ? "problem" : signedOut ? "sign-in" : "ready",
      ...(s.problem && !url ? { problem: s.problem } : {}),
      ...(url ? { url } : {}),
      ...(s.signIn?.tokens ? { signedIn: true } : {}),
    };
  };
  const one = (id: string) => view(must(id));

  return {
    list: (): ServerView[] => all().map(view),
    /** Saves it only when it answers, or asks to sign in. */
    async add(name: string, at: ServerAt): Promise<ServerView> {
      const label = name.replace(/\s+/g, " ").trim().slice(0, 60);
      const base =
        label
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .slice(0, 24) || "server";
      if (all().some((s) => runsOf(s.at) === runsOf(at))) throw new ServerRefused("You already added this one.");
      const taken = new Set(all().map((s) => s.id));
      let id = base;
      for (let n = 2; taken.has(id); n++) id = `${base}_${n}`;
      await change((list) => [...list, { id, name: label || "Server", at, tools: [], may: "read" }]);
      await look(id);
      const now = one(id);
      if (now.state === "problem") {
        await change((list) => list.filter((s) => s.id !== id));
        throw new ServerRefused(now.problem!);
      }
      return now;
    },
    async check(id: string): Promise<ServerView> {
      await look(id);
      return one(id);
    },
    async signIn(id: string): Promise<ServerView> {
      await startSignIn(id);
      return one(id);
    },
    async allow(id: string, may: "read" | "all"): Promise<ServerView> {
      await patch(id, { may });
      return one(id);
    },
    async remove(id: string): Promise<void> {
      waiting.get(id)?.stop();
      await change((list) => list.filter((s) => s.id !== id));
    },
    /** What a run gets. One that needs a sign-in, or never answered, is left out. */
    async forRun(): Promise<ExtraServer[]> {
      const out: ExtraServer[] = [];
      for (const s of all()) {
        const may = s.tools.filter((t) => s.may === "all" || t.reads).map((t) => t.name);
        if (!may.length || s.problem) continue;
        const bearer = s.signIn ? await token(s) : undefined;
        if (s.signIn && !bearer) continue;
        const mayNot = s.tools.filter((t) => !may.includes(t.name)).map((t) => t.name);
        out.push({
          id: s.id,
          at:
            "url" in s.at
              ? { url: s.at.url, ...(s.at.sse ? { sse: true } : {}), headers: { ...s.at.headers, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) } }
              : { ...startable(s.at.command, s.at.args ?? []), env: s.at.env ?? {} },
          may,
          ...(mayNot.length ? { mayNot } : {}),
        });
      }
      return out;
    },
    close: () => [...waiting.values()].forEach((w) => w.stop()),
  };
}

export type McpServers = ReturnType<typeof createMcpServers>;

let mine: McpServers | undefined;
/** The person's own; one for the whole process, so two sign-ins are never renewed at once. */
export const mcpServers = (): McpServers => (mine ??= createMcpServers());
