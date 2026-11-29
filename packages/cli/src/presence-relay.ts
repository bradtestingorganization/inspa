/**
 * Who else is in the editor (Ink v8, ui-revamp §12.14): the inspa server's relay to Inspa Cloud's editor-presence
 * room (`/api/w/:slug/editor-presence`, cloud). The browser never sees the computer's access token: it opens
 * `GET /api/presence` here (Server-Sent Events) and posts `POST /api/presence {relay, cursor?, view?, focus?}`, and
 * this server talks to Cloud with the token from `inspa login`.
 *
 * The room is the workspace (`INSPA_CLOUD_WORKSPACE`, else the account's first) and the project: the `owner/repo` of
 * the checkout's `origin` remote, else the folder's name. Events the client sees:
 *   `hello` {relay, you, members, heartbeatMs, idleMs, workspace, project}  (Cloud's hello, its token kept here)
 *   `join` / `update` {member}, `leave` {id, reason}
 *   `off`   {reason: "signed-out" | "no-workspace" | "error", message}  then the stream ends; the UI retries later.
 *
 * With an event bus (`events`), the room is also on the event socket as `presence.join` / `presence.update` /
 * `presence.leave` (#12), once per change however many tabs relay it (presence-events.ts).
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename } from "node:path";
import { credentialsPath, readCredentials, type CloudDeps } from "./cloud-auth.js";
import type { EventBus } from "./event-bus.js";
import { createPresenceMirror } from "./presence-events.js";

/** `git@github.com:Acme/Shop.git`, `https://github.com/acme/shop` → `acme/shop`; anything else → null. */
export function repoKeyOf(remote: string): string | null {
  const m = /(?:[:/])([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim());
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

/** The room's project key for a checkout: its origin's `owner/repo`, else the folder's name (letters, digits, `.-_`). */
export function projectKeyOf(root: string, readRemote: (dir: string) => string | null = originOf): string {
  const remote = readRemote(root);
  const key = remote ? repoKeyOf(remote) : null;
  return (
    key ??
    (basename(root)
      .replace(/[^\w.-]+/g, "-")
      .replace(/^[.-]+/, "") ||
      "project")
  );
}

function originOf(dir: string): string | null {
  try {
    return (
      execFileSync("git", ["config", "--get", "remote.origin.url"], { cwd: dir, stdio: ["ignore", "pipe", "ignore"], timeout: 5000 })
        .toString()
        .trim() || null
    );
  } catch {
    return null;
  }
}

interface Upstream {
  cloud: string;
  token: string;
  slug: string;
  project: string;
}

interface Relay {
  upstream: Upstream;
  id: string;
  token: string;
}

export interface PresenceRelayDeps extends CloudDeps {
  projectRoot?: string;
  /** Overrides the project key (tests). */
  projectKey?: string;
  /** The daemon's event bus (#12): the room's members are published on it as `presence.*`. */
  events?: EventBus;
  /** A `presence.*` event the bus refused (a daemon bug; the relay goes on). */
  onEventError?: (e: unknown) => void;
}

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

/** Split an SSE byte stream into `{event, data}` records. */
export function sseParser(onEvent: (event: string, data: string) => void): (chunk: string) => void {
  let buf = "";
  return (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (event && data !== undefined) onEvent(event, data);
    }
  };
}

/** The `GET`/`POST /api/presence` handler. */
export function createPresenceRelay(deps: PresenceRelayDeps = {}) {
  const relays = new Map<string, Relay>();
  const doFetch = deps.fetch ?? fetch;
  let slugCache: { cloud: string; slug: string | null } | null = null;
  const mirror = deps.events ? createPresenceMirror({ events: deps.events, ...(deps.onEventError ? { onError: deps.onEventError } : {}) }) : undefined;

  async function upstream(): Promise<Upstream | { off: "signed-out" | "no-workspace" | "error"; message: string }> {
    const env = deps.env ?? process.env;
    const creds = readCredentials(credentialsPath(env));
    if (!creds) return { off: "signed-out", message: "Sign in to Inspa Cloud (`inspa login`) to see who else is here." };
    let slug = env.INSPA_CLOUD_WORKSPACE || (slugCache?.cloud === creds.cloud ? slugCache.slug : undefined);
    if (slug === undefined) {
      const r = await doFetch(`${creds.cloud}/api/me`, {
        headers: { authorization: `Bearer ${creds.token}`, accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (r.status === 401) return { off: "signed-out", message: "Your Inspa Cloud sign-in expired. Run `inspa login` again." };
      if (!r.ok) return { off: "error", message: `Inspa Cloud answered ${r.status}` };
      const body = (await r.json()) as { workspaces?: Array<{ slug?: string }> };
      slug = body.workspaces?.find((w) => typeof w.slug === "string")?.slug ?? null;
      slugCache = { cloud: creds.cloud, slug };
    }
    if (!slug) return { off: "no-workspace", message: "Your Inspa Cloud account has no workspace yet." };
    const project = deps.projectKey ?? (deps.projectRoot ? projectKeyOf(deps.projectRoot) : "project");
    return { cloud: creds.cloud, token: creds.token, slug, project };
  }

  const roomUrl = (u: Upstream) => `${u.cloud}/api/w/${encodeURIComponent(u.slug)}/editor-presence?project=${encodeURIComponent(u.project)}`;

  async function stream(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive" });
    res.flushHeaders?.();
    const send = (event: string, data: unknown) =>
      !res.writableEnded && res.write(`event: ${event}\ndata: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
    const off = (reason: string, message: string) => {
      send("off", { reason, message });
      res.end();
    };
    let up: Awaited<ReturnType<typeof upstream>>;
    try {
      up = await upstream();
    } catch (e) {
      return off("error", `Can't reach Inspa Cloud (${e instanceof Error ? e.message : String(e)}).`);
    }
    if ("off" in up) return off(up.off, up.message);
    const ctl = new AbortController();
    let relayId: string | null = null;
    const close = () => {
      ctl.abort();
      if (relayId) {
        relays.delete(relayId);
        mirror?.close(relayId);
      }
      if (!res.writableEnded) res.end();
    };
    req.on("close", close);
    let r: Response;
    try {
      r = await doFetch(roomUrl(up), { headers: { authorization: `Bearer ${up.token}`, accept: "text/event-stream" }, signal: ctl.signal });
    } catch (e) {
      if (ctl.signal.aborted) return;
      return off("error", `Can't reach Inspa Cloud (${e instanceof Error ? e.message : String(e)}).`);
    }
    if (r.status === 401) return off("signed-out", "Your Inspa Cloud sign-in expired. Run `inspa login` again.");
    if (!r.ok || !r.body) return off("error", `Inspa Cloud answered ${r.status}`);
    const u = up;
    const parse = sseParser((event, data) => {
      if (event !== "hello") {
        if (mirror && relayId) mirror.event(relayId, event, parseJson(data));
        return send(event, data);
      }
      const hello = JSON.parse(data) as { you: { id: string }; token: string; members?: unknown; [k: string]: unknown };
      relayId = randomBytes(12).toString("hex");
      relays.set(relayId, { upstream: u, id: hello.you.id, token: hello.token });
      mirror?.hello(relayId, hello.you, hello.members);
      const { token: _secret, ...rest } = hello;
      send("hello", { ...rest, relay: relayId, workspace: u.slug, project: u.project });
    });
    const decoder = new TextDecoder();
    try {
      for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) parse(decoder.decode(chunk, { stream: true }));
      off("error", "Inspa Cloud closed the room.");
    } catch {
      if (!ctl.signal.aborted) off("error", "Lost the connection to Inspa Cloud.");
    } finally {
      if (relayId) {
        relays.delete(relayId);
        mirror?.close(relayId);
      }
    }
  }

  async function post(body: unknown): Promise<{ status: number; body: unknown }> {
    const b = body as { relay?: unknown; cursor?: unknown; view?: unknown; focus?: unknown } | null;
    const relay = typeof b?.relay === "string" ? relays.get(b.relay) : undefined;
    if (!relay) return { status: 410, body: { error: "Not in the room any more; reconnect." } };
    const out: Record<string, unknown> = { id: relay.id, token: relay.token };
    for (const k of ["cursor", "view", "focus"] as const) if (b && k in b) out[k] = b[k];
    const r = await doFetch(roomUrl(relay.upstream), {
      method: "POST",
      headers: { authorization: `Bearer ${relay.upstream.token}`, "content-type": "application/json" },
      body: JSON.stringify(out),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (!r) return { status: 502, body: { error: "Can't reach Inspa Cloud." } };
    if (r.status === 410) relays.delete((b as { relay: string }).relay);
    return { status: r.status, body: r.ok ? { ok: true } : { error: `Inspa Cloud answered ${r.status}` } };
  }

  return { stream, post };
}
