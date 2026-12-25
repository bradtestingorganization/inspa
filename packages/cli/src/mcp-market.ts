/**
 * MCP servers that can be added: a few the person is likely to want, a search of the official registry, and what they
 * paste themselves (an address, a command, or the settings from a server's own page).
 */
import { runsOf, type ServerAt } from "./mcp-servers.js";

const REGISTRY = "https://registry.modelcontextprotocol.io/v0.1/servers";

/** Something to fill in before it is added: a key, most often. */
export interface ServerField {
  /** The header or the variable it becomes. */
  key: string;
  label: string;
  hint?: string;
  needed: boolean;
  secret: boolean;
  /** What is sent, with `{}` where the person's words go. */
  as?: string;
  value?: string;
}

export interface FoundServer {
  name: string;
  about: string;
  at: ServerAt;
  /** `at` in one line. */
  runs: string;
  fields: ServerField[];
  /** Where it is from: its name in the registry. */
  from?: string;
  /** Who put it in the registry, as the registry checked it: the web address they own, or their GitHub name. */
  by?: string;
  /** Run by the company it is named after; Inspa checked. */
  official?: true;
  /** What it takes to use it. */
  needs?: string;
  link?: string;
  /** Named by Inspa from what was pasted, so the person may want another name. */
  pasted?: true;
}

/** Makes a FoundServer whole. */
const found = (s: Omit<FoundServer, "runs">): FoundServer => ({ ...s, runs: runsOf(s.at) });

const web = (name: string, url: string, about: string, link: string, needs?: string): FoundServer =>
  found({ name, about, at: { url }, fields: [], official: true, ...(needs ? { needs } : {}), link });

/** Shown before anything is searched: what helps with designing. All of these are run by the company itself (checked December 2026). */
const FIRST: readonly FoundServer[] = [
  web("Mobbin", "https://api.mobbin.com/mcp", "Screens and flows from real apps", "https://mobbin.com/mcp", "You need a paid Mobbin plan."),
  web(
    "Storybook",
    "http://localhost:6006/mcp",
    "Your team's own components",
    "https://storybook.js.org/docs/ai/mcp/overview",
    "Your project's Storybook has to be running, with its add-on @storybook/addon-mcp. If it isn't at port 6006, paste its address in the search instead.",
  ),
  web(
    "Refero",
    "https://api.refero.design/mcp",
    "Real websites, app screens and their styles",
    "https://doc.refero.design/mcp/getting-started",
    "You need a paid Refero plan.",
  ),
  web("PostHog", "https://mcp.posthog.com/mcp", "How people use your pages", "https://posthog.com/docs/model-context-protocol"),
  web("Notion", "https://mcp.notion.com/mcp", "Read and write your pages and databases", "https://developers.notion.com/docs/mcp"),
  web("Linear", "https://mcp.linear.app/mcp", "Your issues, projects and comments", "https://linear.app/docs/mcp"),
  web("Sentry", "https://mcp.sentry.dev/mcp", "The errors people run into in your app", "https://docs.sentry.io/product/sentry-mcp"),
  web("Sanity", "https://mcp.sanity.io", "The content of your Sanity projects", "https://www.sanity.io/docs"),
  web("zeroheight", "https://mcp.zeroheight.com/mcp", "Your design system's written rules", "https://zeroheight.com"),
  web("Supernova", "https://mcp.supernova.io/mcp", "Your design system's rules", "https://www.supernova.io"),
  web("Context7", "https://mcp.context7.com/mcp", "Up-to-date help pages for the packages you use", "https://context7.com"),
];

/** Also run by the company itself, but found only by searching. */
const KNOWN: readonly FoundServer[] = [
  ...FIRST,
  web(
    "Figma",
    "https://mcp.figma.com/mcp",
    "Your Figma designs",
    "https://www.figma.com/mcp-catalog/",
    "Figma lets in only the apps on its own list, and Inspa isn't on it yet. To use a design, paste its link in the chat.",
  ),
  web("Contentful", "https://mcp.contentful.com/mcp", "The content of your Contentful spaces", "https://www.contentful.com/developers"),
  web("Webflow", "https://mcp.webflow.com/mcp", "Your Webflow sites and their content", "https://developers.webflow.com"),
  web("Canva", "https://mcp.canva.com/mcp", "Your designs and brand templates", "https://www.canva.dev"),
  web("Supabase", "https://mcp.supabase.com/mcp", "Your database and its tables", "https://supabase.com/docs/guides/getting-started/mcp"),
  web("Atlassian", "https://mcp.atlassian.com/v1/mcp", "Jira issues and Confluence pages", "https://www.atlassian.com/platform/remote-mcp-server"),
];

const text = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
const label = (key: string): string => {
  const words = key.replace(/[_-]+/g, " ").toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
/** The address for people, when it is one a browser opens. */
const linkOf = (...urls: unknown[]) => {
  const link = urls.map(text).find((u) => /^https?:\/\//.test(u));
  return link ? { link } : {};
};

/**
 * Who a registry name belongs to. The registry gives `com.acme/…` only to whoever owns acme.com, and `io.github.acme/…`
 * only to that GitHub account, so unlike the title it can't be made up.
 */
export function makerOf(from: string): string {
  const space = from.split("/")[0]!.split(".");
  return space[0] === "io" && space[1] === "github" ? `${space.slice(2).join(".")} on GitHub` : space.reverse().join(".");
}

/** Whether it is run on the web address of the company whose name was searched: notion.com for "notion". */
function isTheirOwn(s: FoundServer, query: string): boolean {
  const name = query.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!name || !s.by || !("url" in s.at) || s.by.endsWith(" on GitHub")) return false;
  const own = s.by.split(".").slice(-2).join(".");
  const host = new URL(s.at.url).hostname;
  return own.split(".")[0] === name && (host === own || host.endsWith(`.${own}`));
}

/** One entry of the registry, when Inspa can use it: on the web, or a program from npm or PyPI. */
export function fromRegistry(s: Record<string, unknown>): FoundServer | undefined {
  const from = text(s.name);
  const base = {
    name: text(s.title) || label(from.split("/").pop() ?? from),
    about: text(s.description),
    from,
    by: makerOf(from),
    ...linkOf(s.websiteUrl, (s.repository as { url?: unknown } | undefined)?.url),
  };
  const field = (f: Record<string, unknown>): ServerField | undefined => {
    const key = text(f.name);
    if (!key) return undefined;
    const as = text(f.value).replace(/\{[^{}]+\}/, "{}");
    // A value of its own that nobody fills in.
    const fixed = !!as && !as.includes("{}");
    return {
      key,
      label: label(key.toLowerCase() === "authorization" ? "key" : key),
      ...(text(f.description) ? { hint: text(f.description) } : {}),
      needed: f.isRequired === true && !fixed && !text(f.default),
      secret: f.isSecret === true,
      ...(as.includes("{}") ? { as } : {}),
      ...(fixed || text(f.default) ? { value: fixed ? as : text(f.default) } : {}),
    };
  };
  const fieldsOf = (v: unknown) => list(v).flatMap((f) => field(f) ?? []);
  const remotes = list(s.remotes).filter((r) => /^https:\/\/[^{}$]+$/.test(text(r.url)));
  const remote = remotes.find((r) => r.type === "streamable-http") ?? remotes.find((r) => r.type === "sse");
  if (remote) return found({ ...base, at: { url: text(remote.url), ...(remote.type === "sse" ? { sse: true } : {}) }, fields: fieldsOf(remote.headers) });
  for (const p of list(s.packages)) {
    const id = text(p.identifier);
    if ((p.transport as { type?: unknown } | undefined)?.type !== "stdio" || !/^(@[\w.-]+\/)?[\w.-]+$/.test(id) || list(p.runtimeArguments).length) continue;
    const version = /^\d[\w.+-]*$/.test(text(p.version)) ? text(p.version) : "";
    const own: string[] = [];
    let whole = true;
    for (const a of list(p.packageArguments)) {
      const value = text(a.value) || text(a.default);
      const named = a.type === "named" ? text(a.name) : "";
      if (/[{}$]/.test(value) || (!value && !named)) whole &&= a.isRequired !== true;
      else if (!value && a.isRequired === true && a.format !== "boolean") whole = false;
      else if (value || a.isRequired === true) own.push(...(named ? [named] : []), ...(value ? [value] : []));
    }
    if (!whole) continue;
    const at =
      p.registryType === "npm"
        ? { command: "npx", args: ["-y", `${id}${version ? `@${version}` : ""}`, ...own] }
        : p.registryType === "pypi"
          ? { command: "uvx", args: [`${id}${version ? `==${version}` : ""}`, ...own] }
          : undefined;
    if (at) return found({ ...base, at, fields: fieldsOf(p.environmentVariables) });
  }
  return undefined;
}

/** Words of a command, with quotes kept together. */
const words = (line: string): string[] => [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);

/** Set by hand, so shown as something to fill in. */
const placeholder = (v: string): boolean => !v || /^[<{[$]|your|xxx|\.\.\.|\bhere\b/i.test(v);

const nameOfUrl = (url: string): string => {
  try {
    const host = new URL(url).hostname;
    if (host === "localhost" || !/[a-z]/i.test(host)) return "My server";
    const parts = host.replace(/^(www|mcp|api)\./, "").split(".");
    return label(parts.length > 1 ? parts.at(-2)! : parts[0]!);
  } catch {
    return "Server";
  }
};
const KEY: ServerField = {
  key: "Authorization",
  label: "Key",
  hint: "Only if it gave you one. Leave it empty to sign in.",
  needed: false,
  secret: true,
  as: "Bearer {}",
};

/** What was pasted; undefined for words to search. */
export function pastedServer(raw: string): FoundServer[] | undefined {
  return readPasted(raw)?.map((s) => ({ ...s, pasted: true }));
}

function readPasted(raw: string): FoundServer[] | undefined {
  const t = raw.trim();
  if (/^https?:\/\/\S+$/.test(t)) return [found({ name: nameOfUrl(t), about: "", at: { url: t }, fields: [KEY] })];
  if (/^["{]/.test(t)) {
    let all: Record<string, unknown>;
    try {
      const j = JSON.parse(t.startsWith("{") ? t : `{${t}}`) as Record<string, Record<string, unknown>>;
      const inner = j.mcpServers ?? j.servers ?? j;
      all = "command" in inner || "url" in inner ? { "": inner } : inner;
    } catch {
      return undefined;
    }
    const out = Object.entries(all).flatMap(([key, v]): FoundServer[] => {
      const s = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
      const fields = (o: unknown): ServerField[] =>
        Object.entries(o && typeof o === "object" ? o : {}).map(([k, x]) => ({
          key: k,
          label: label(k),
          needed: false,
          secret: /key|token|secret|password|auth/i.test(k),
          ...(placeholder(text(x)) ? {} : { value: text(x) }),
        }));
      const url = text(s.url) || text(s.serverUrl);
      if (url)
        return [
          found({
            name: key ? label(key) : nameOfUrl(url),
            about: "",
            at: { url, ...(s.type === "sse" ? { sse: true } : {}) },
            fields: s.headers ? fields(s.headers) : [KEY],
          }),
        ];
      if (!text(s.command)) return [];
      const args = Array.isArray(s.args) ? s.args.map(String) : [];
      return [found({ name: label(key || nameOfCommand(args, text(s.command))), about: "", at: { command: text(s.command), args }, fields: fields(s.env) })];
    });
    return out.length ? out : undefined;
  }
  // `NAME=value` in front of a command are its settings.
  const line = words(t.replace(/^(claude|codex) mcp add\s+(--?\S+\s+)*\S+\s+--\s+/, ""));
  const env: ServerField[] = [];
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(line[0] ?? "")) {
    const [key = "", ...rest] = line.shift()!.split("=");
    env.push({ key, label: label(key), needed: false, secret: true, value: rest.join("=") });
  }
  const [command = "", ...args] = line;
  if (!args.length || !/^(npx|uvx|node|python3?|docker|bunx|deno|pnpx|\.{0,2}[\\/].*|[A-Za-z]:\\.*)$/.test(command)) return undefined;
  return [found({ name: label(nameOfCommand(args, command)), about: "", at: { command, args }, fields: env })];
}

/** The package a command starts, without its version. */
function nameOfCommand(args: string[], command: string): string {
  const pkg = args.find((a) => !a.startsWith("-") && !/^(run|mcp)$/.test(a)) ?? command;
  return (
    pkg
      .replace(/(?!^)@[^/]*$/, "")
      .split(/[\\/]/)
      .pop()!
      .replace(/(^(mcp|server)[-_])|([-_](mcp|server))+$|\.\w+$/g, "") || command
  );
}

/** Thrown with words for the person. */
export class RegistryError extends Error {}

export async function findServers(query: string, get: typeof fetch = fetch): Promise<FoundServer[]> {
  const q = query.trim();
  if (!q) return [...FIRST];
  const pasted = pastedServer(q);
  if (pasted) return pasted;
  const first = KNOWN.filter((s) => `${s.name} ${s.about}`.toLowerCase().includes(q.toLowerCase()));
  try {
    const res = await get(`${REGISTRY}?limit=50&version=latest&search=${encodeURIComponent(q.slice(0, 100))}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(String(res.status));
    const body = (await res.json()) as { servers?: Array<{ server?: Record<string, unknown> }> };
    const seen = new Set(first.map((s) => s.runs));
    const rest = (body.servers ?? []).flatMap(({ server }) => {
      const s = server && fromRegistry(server);
      if (!s || seen.has(s.runs)) return [];
      seen.add(s.runs);
      return [s];
    });
    // Many copy a well-known one: the company's own goes before them.
    return [...first, ...rest.filter((s) => isTheirOwn(s, q)), ...rest.filter((s) => !isTheirOwn(s, q))];
  } catch {
    if (first.length) return first;
    throw new RegistryError("Can't reach the list of MCP servers right now. Try again, or paste a server's address.");
  }
}
