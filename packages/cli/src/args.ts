import { AGENTS, isAgentName, type AgentName } from "./init-agent.js";

export interface CliOptions {
  /** Subcommand, if any. Undefined opens Home, with the project in this folder first; `canvas` serves that project's canvas alone. */
  command?: "init" | "doctor" | "mcp" | "canvas";
  /** Project root for `inspa mcp` (default: the current folder). */
  root?: string;
  /** `inspa mcp --tools <a,b>`: offer only these tools (the chat's own agent gets the ones that look). */
  tools?: string[];
  help: boolean;
  version: boolean;
  /** Attach to this already-running dev server instead of spawning `npm run dev`. */
  url?: string;
  /** `--app <name|path>`: in a monorepo, the app to open, by package name or folder (#1440, ./workspace/pick.ts). */
  app?: string;
  /** Preferred port for the Inspa server (next free port is used if busy). */
  port: number;
  open: boolean;
  /**
   * `--proxy` (true) / `--no-proxy` (false): open the app through the local proxy, or directly.
   * Undefined picks by the project: direct when its config has the Inspa plugin, else the proxy (./app-proxy.ts).
   */
  proxy?: boolean;
  /** `--keep-headers` (#1448): the proxy passes the app's X-Frame-Options and Content-Security-Policy through unchanged. */
  keepHeaders?: boolean;
  /** `--fixtures <off|record|replay|fallback>` (#242): how the app's proxy uses `inspa/fixtures/`. Default off. */
  fixtures?: "off" | "record" | "replay" | "fallback";
  /** `--fixtures-name <name>` (#242): the fixtures file, `inspa/fixtures/<name>.json`. Default `default`. */
  fixturesName?: string;
  /**
   * `--ca <file>` (#851): a PEM file of the certificate authority a staging or preview server's certificate is signed
   * by (a company CA). The proxy trusts it, besides the system's own CAs, for the `https:` `--url` it fronts.
   */
  ca?: string;
  /**
   * `inspa init --agent <name>`: wire the Inspa MCP server, hooks and skills into this coding
   * agent (#594, #1380). `"detect"` when `--agent` is given without a name: every agent found.
   */
  agent?: AgentName | "detect";
  /** `inspa init --agent --remove`: take out what `init --agent` wrote (#1380). */
  remove?: boolean;
  /** `inspa init --yes`: write (or, with `--agent --remove`, remove) without asking; the diff is still shown (#1380, #1442). */
  yes?: boolean;
  /** `inspa init --dry-run`: print the config diff and write nothing; exit 1 when there is a change to make (#1442). */
  dryRun?: boolean;
  /** `inspa init --agent codex --write-agents-md`: also write AGENTS.md guidance. */
  writeAgentsMd?: boolean;
  /** `inspa doctor --timings`: print the last edits' timings instead of the checklist (#1372). */
  timings?: boolean;
  /** `inspa doctor --json`: print the checks as JSON (#1444). */
  json?: boolean;
  /** `inspa doctor --deep`: also start the dev server and the screenshot browser (#1444). */
  deep?: boolean;
  /** `inspa doctor --fail-on error|warn|never`: what makes the exit code 1 (#1444; as `inspa check`). */
  failOn?: "error" | "warn" | "never";
}

export const DEFAULT_PORT = 4400;

export class UsageError extends Error {}

/** Parse CLI arguments. Throws UsageError on bad input. */
export function parseArgs(argv: readonly string[]): CliOptions {
  const opts: CliOptions = { help: false, version: false, port: DEFAULT_PORT, open: true };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    const eq = raw.indexOf("=");
    const name = raw.startsWith("--") && eq > 0 ? raw.slice(0, eq) : raw;
    const inline = raw.startsWith("--") && eq > 0 ? raw.slice(eq + 1) : undefined;
    const value = (): string => {
      if (inline !== undefined) return inline;
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) throw new UsageError(`Option ${name} needs a value`);
      i++;
      return next;
    };
    switch (name) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "-v":
      case "--version":
        opts.version = true;
        break;
      case "--no-open":
        opts.open = false;
        break;
      case "--proxy":
        opts.proxy = true;
        break;
      case "--no-proxy":
        opts.proxy = false;
        break;
      case "--keep-headers":
        opts.keepHeaders = true;
        break;
      case "--fixtures": {
        const mode = value();
        if (mode !== "off" && mode !== "record" && mode !== "replay" && mode !== "fallback") {
          throw new UsageError(`--fixtures must be off, record, replay or fallback (got "${mode}")`);
        }
        opts.fixtures = mode;
        break;
      }
      case "--fixtures-name": {
        const name = value();
        if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)) {
          throw new UsageError(`--fixtures-name must be lower case letters, digits, "-" and "_" (got "${name}")`);
        }
        opts.fixturesName = name;
        break;
      }
      case "--ca":
        opts.ca = value();
        break;
      case "--url": {
        const url = value();
        try {
          new URL(url);
        } catch {
          throw new UsageError(`--url must be a full URL like http://localhost:5173 (got "${url}")`);
        }
        opts.url = url;
        break;
      }
      case "--tools":
        opts.tools = value()
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
        break;
      case "--root":
        opts.root = value();
        break;
      case "--app":
        opts.app = value();
        break;
      case "-p":
      case "--port": {
        const v = value();
        const port = Number(v);
        if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError(`--port must be 0-65535 (got "${v}")`);
        opts.port = port;
        break;
      }
      case "--agent": {
        // The name is optional (#1380): `--agent` alone sets up every agent detected in the folder.
        const next = argv[i + 1];
        if (inline === undefined && (next === undefined || next.startsWith("-"))) {
          opts.agent = "detect";
          break;
        }
        const agent = value();
        if (!isAgentName(agent)) throw new UsageError(`--agent must be one of ${AGENTS.join(", ")} (got "${agent}")`);
        opts.agent = agent;
        break;
      }
      case "--remove":
        opts.remove = true;
        break;
      case "-y":
      case "--yes":
        opts.yes = true;
        break;
      case "--dry-run":
        opts.dryRun = true;
        break;
      case "--write-agents-md":
        opts.writeAgentsMd = true;
        break;
      case "--timings":
        opts.timings = true;
        break;
      case "--json":
        opts.json = true;
        break;
      case "--deep":
        opts.deep = true;
        break;
      case "--fail-on": {
        const v = value();
        if (v !== "error" && v !== "warn" && v !== "never") throw new UsageError(`--fail-on must be error, warn or never (got "${v}")`);
        opts.failOn = v;
        break;
      }
      default:
        if (name.startsWith("-")) throw new UsageError(`Unknown option: ${name}`);
        if ((name === "init" || name === "doctor" || name === "mcp" || name === "canvas") && i === 0) {
          opts.command = name;
          break;
        }
        throw new UsageError(`Unexpected argument: ${name}`);
    }
  }
  /** A command that opens no project, so what says how to open one does not apply. */
  const other = opts.command === "canvas" ? undefined : opts.command;
  if (opts.tools && opts.command !== "mcp") throw new UsageError("--tools only applies to `inspa mcp`");
  if (opts.root !== undefined && opts.command !== "mcp") throw new UsageError("--root only applies to `inspa mcp`");
  if ((opts.agent || opts.writeAgentsMd) && opts.command !== "init") {
    throw new UsageError(`${opts.agent ? "--agent" : "--write-agents-md"} only works with \`inspa init\``);
  }
  if (opts.writeAgentsMd && opts.agent !== "codex") throw new UsageError("--write-agents-md only works with --agent codex");
  if (opts.remove && !opts.agent) throw new UsageError("--remove only works with `inspa init --agent`");
  for (const [on, flag] of [
    [opts.yes, "--yes"],
    [opts.dryRun, "--dry-run"],
  ] as const) {
    if (on && opts.command !== "init") throw new UsageError(`${flag} only works with \`inspa init\``);
  }
  if (opts.dryRun && opts.agent) throw new UsageError("--dry-run doesn't apply to `inspa init --agent` (it shows its diff and asks before writing anyway)");
  if (opts.dryRun && opts.yes) throw new UsageError("--dry-run writes nothing and --yes writes without asking: pass one or the other");
  if (opts.remove && opts.writeAgentsMd) throw new UsageError("--remove already takes the AGENTS.md guidance out; drop --write-agents-md");
  if (opts.proxy !== undefined && other) throw new UsageError(`${opts.proxy ? "--proxy" : "--no-proxy"} doesn't apply to \`inspa ${other}\``);
  if (opts.keepHeaders && other) throw new UsageError(`--keep-headers doesn't apply to \`inspa ${other}\``);
  if (opts.keepHeaders && opts.proxy === false) throw new UsageError("--keep-headers only applies to the proxy; drop it or --no-proxy");
  for (const [on, flag] of [
    [opts.fixtures, "--fixtures"],
    [opts.fixturesName, "--fixtures-name"],
  ] as const) {
    if (on !== undefined && other) throw new UsageError(`${flag} doesn't apply to \`inspa ${other}\``);
    if (on !== undefined && opts.proxy === false) throw new UsageError(`${flag} only applies to the proxy; drop it or --no-proxy`);
  }
  if (opts.ca !== undefined) {
    if (other) throw new UsageError(`--ca doesn't apply to \`inspa ${other}\``);
    if (opts.proxy === false) throw new UsageError("--ca only applies to the proxy; drop it or --no-proxy");
    if (!opts.url || !/^https:/i.test(opts.url))
      throw new UsageError("--ca only applies to an https: --url, like --url https://staging.example.com --ca company-ca.pem");
  }
  if (opts.app !== undefined && other && other !== "doctor") throw new UsageError(`--app doesn't apply to \`inspa ${other}\``);
  if (opts.timings && opts.command !== "doctor") throw new UsageError("--timings only works with `inspa doctor`");
  for (const [on, flag] of [
    [opts.json, "--json"],
    [opts.deep, "--deep"],
    [opts.failOn, "--fail-on"],
  ] as const) {
    if (on && opts.command !== "doctor") throw new UsageError(`${flag} only works with \`inspa doctor\``);
    if (on && opts.timings) throw new UsageError(`${flag} doesn't apply to \`inspa doctor --timings\``);
  }
  return opts;
}
