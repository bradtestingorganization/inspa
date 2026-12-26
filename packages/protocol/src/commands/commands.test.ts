import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import * as protocol from "../index.js";
import { COMMANDS, findCommand, matchCommandPath, type Command, type HttpMethod } from "../index.js";
import { NOT_YET_DESCRIBED } from "./not-yet-described.js";

/**
 * The CLI's route table, read from its source (read-only). The project server has no declarative table: each
 * route group matches `path` against string literals (`path === "/api/tokens"`, `path.startsWith("/api/icons/")`),
 * so every `/api/` string in the CLI's served code is a route or a prefix of routes. The launcher declares
 * `{ method, path }` objects, so its routes are checked per method. The commands the router serves itself (cli
 * command-routes.ts, #12) name their command: `commandRoute(putRulesCommand, …)`, `commandRead(getRulesCommand, …)`,
 * so a call to one of those with a command of this package as its first argument serves that command's path.
 */
const SERVES_COMMAND = new Set(["commandRoute", "commandRead", "commandReadReply", "designRoute", "otherMethods"]);
const commandNamed = (name: string): Command | undefined => {
  const c = (protocol as Record<string, unknown>)[name];
  return COMMANDS.includes(c as Command) ? (c as Command) : undefined;
};
const CLI_SRC = fileURLToPath(new URL("../../../cli/src/", import.meta.url));

/** Code that calls an API rather than serving one: the MCP tools call the local API, cloud-auth and share call Inspa Cloud. */
const CLIENT_CODE = [/^mcp\//, /^(cloud-auth|share)\.ts$/];

interface CliRoutes {
  /** `/api/x` (exact) or `/api/x/*` (everything under a prefix), each with the files it was found in. */
  paths: Map<string, Set<string>>;
  /** Launcher routes, `METHOD /api/x`. */
  methods: Set<string>;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith(".d.ts") ? [p] : [];
  });
}

function readCliRoutes(): CliRoutes {
  const paths = new Map<string, Set<string>>();
  const methods = new Set<string>();
  const add = (route: string, file: string) => {
    if (!paths.has(route)) paths.set(route, new Set());
    paths.get(route)!.add(file);
  };
  for (const abs of sourceFiles(CLI_SRC)) {
    const file = relative(CLI_SRC, abs).split("\\").join("/");
    if (CLIENT_CODE.some((re) => re.test(file))) continue;
    const sf = ts.createSourceFile(abs, readFileSync(abs, "utf8"), ts.ScriptTarget.Latest, true);
    // String constants of the file (`const BASE = "/api/launcher/devserver"`), for templates like `${BASE}/start`.
    const consts = new Map<string, string>();
    const collect = (n: ts.Node): void => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isStringLiteralLike(n.initializer)) {
        consts.set(n.name.text, n.initializer.text);
      }
      ts.forEachChild(n, collect);
    };
    collect(sf);
    /** The string a literal or template spells, `*` standing for any part that can't be resolved. */
    const spell = (n: ts.Node): string | undefined => {
      if (ts.isStringLiteralLike(n)) return n.text;
      if (ts.isTemplateExpression(n)) {
        let s = n.head.text;
        for (const span of n.templateSpans) {
          const known = ts.isIdentifier(span.expression) ? consts.get(span.expression.text) : undefined;
          if (known === undefined) return `${s}*`;
          s += known + span.literal.text;
        }
        return s;
      }
      if (ts.isIdentifier(n)) return consts.get(n.text);
      return undefined;
    };
    const visit = (n: ts.Node): void => {
      const s = spell(n);
      if (s !== undefined && s.startsWith("/api/") && s !== "/api/" && !ts.isIdentifier(n)) {
        const bare = s.split("?")[0]!;
        add(bare.endsWith("/") ? `${bare}*` : bare.replace(/\/[^/]*\*$/, "/*"), file);
      }
      if (ts.isObjectLiteralExpression(n)) {
        const prop = (key: string) => {
          const p = n.properties.find((q) => ts.isPropertyAssignment(q) && ts.isIdentifier(q.name) && q.name.text === key);
          return p && ts.isPropertyAssignment(p) ? spell(p.initializer) : undefined;
        };
        const method = prop("method");
        const path = prop("path");
        if (method && path?.startsWith("/api/")) {
          methods.add(`${method} ${path}`);
          add(path, file);
        }
      }
      // A command the router serves itself: `commandRoute(putRulesCommand, …)` (cli command-routes.ts, #12).
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && SERVES_COMMAND.has(n.expression.text)) {
        const first = n.arguments[0];
        const command = first && ts.isIdentifier(first) ? commandNamed(first.text) : undefined;
        if (command) add(command.path, file);
      }
      // The session actions: `POST /api/session/<action>` for each of `SESSION_ACTIONS` (session-state.ts).
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === "SESSION_ACTIONS" && n.initializer) {
        const list = ts.isAsExpression(n.initializer) ? n.initializer.expression : n.initializer;
        if (ts.isArrayLiteralExpression(list)) {
          for (const el of list.elements) if (ts.isStringLiteral(el)) add(`/api/session/${el.text}`, file);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return { paths, methods };
}

const cli = readCliRoutes();

/** A route is described when a command's path covers it (`/api/x/*`: some command under `/api/x/`). */
function described(route: string): boolean {
  if (route.endsWith("/*")) {
    const prefix = route.slice(0, -1);
    return COMMANDS.some((c) => c.path.startsWith(prefix) && c.path.length > prefix.length);
  }
  return COMMANDS.some((c) => matchCommandPath(c.path, route));
}

describe("the CLI's route table", () => {
  it("is found (the walk reads the routes, not nothing)", () => {
    expect(cli.paths.size).toBeGreaterThan(100);
    for (const route of ["/api/health", "/api/tokens/rename", "/api/session/undo", "/api/launcher/devserver/start", "/api/components/*"]) {
      expect(cli.paths.has(route), route).toBe(true);
    }
  });

  it("has a command schema for every route, or the route is on the not-yet-described list", () => {
    const missing = [...cli.paths.keys()].filter((r) => !described(r) && !NOT_YET_DESCRIBED.includes(r)).sort();
    expect(missing, "add a command in packages/protocol/src/commands for these routes").toEqual([]);
  });

  it("has a command for every launcher route's method", () => {
    const missing = [...cli.methods]
      .filter((mp) => {
        const [method, path] = mp.split(" ") as [HttpMethod, string];
        const [route, under] = [path.replace(/\*$/, ""), path.endsWith("/*")];
        const known = under ? COMMANDS.some((c) => c.method === method && c.path.startsWith(route)) : findCommand(method, path);
        return !NOT_YET_DESCRIBED.includes(path) && !known;
      })
      .sort();
    expect(missing).toEqual([]);
  });

  it("keeps the not-yet-described list honest: each entry is a route, and none has a command yet", () => {
    expect(
      NOT_YET_DESCRIBED.filter((r) => !cli.paths.has(r)),
      "no longer a route: remove from the list",
    ).toEqual([]);
    expect(
      NOT_YET_DESCRIBED.filter((r) => described(r)),
      "described now: remove from the list",
    ).toEqual([]);
    expect(new Set(NOT_YET_DESCRIBED).size).toBe(NOT_YET_DESCRIBED.length);
  });

  it("describes only routes the CLI serves", () => {
    const routes = [...cli.paths.keys()];
    const stray = COMMANDS.filter((c) => !routes.some((r) => (r.endsWith("/*") ? c.path.startsWith(r.slice(0, -1)) : matchCommandPath(c.path, r)))).map(
      (c) => `${c.method} ${c.path}`,
    );
    expect(stray).toEqual([]);
    const launcher = COMMANDS.filter((c) => c.group === "launcher").map((c) => `${c.method} ${c.path}`);
    const served = [...cli.methods];
    expect(launcher.filter((mp) => !served.some((r) => (r.endsWith("/*") ? mp.startsWith(r.slice(0, -1)) : r === mp)))).toEqual([]);
  });
});

describe("COMMANDS", () => {
  it("has unique names and one command per method and path", () => {
    expect(new Set(COMMANDS.map((c) => c.name)).size).toBe(COMMANDS.length);
    expect(new Set(COMMANDS.map((c) => `${c.method} ${c.path}`)).size).toBe(COMMANDS.length);
    for (const c of COMMANDS) expect(c.name.startsWith(`${c.group}.`), c.name).toBe(true);
  });

  it("finds the command for a request, HEAD as GET", () => {
    expect(findCommand("GET", "/api/tokens/rename")?.name).toBe("tokens.previewRename");
    expect(findCommand("POST", "/api/tokens/rename")?.name).toBe("tokens.rename");
    expect(findCommand("HEAD", "/api/health")?.name).toBe("setup.health");
    expect(findCommand("DELETE", "/api/health")).toBeUndefined();
  });

  it("checks requests and answers as the routes send them", () => {
    const open = findCommand("POST", "/api/launcher/open")!;
    expect(open.request.safeParse({ path: "/Users/me/ledgerly", url: "http://localhost:5173" }).success).toBe(true);
    expect(open.request.safeParse({ path: "/Users/me/ledgerly", url: "ftp://x" }).success).toBe(false);
    expect(open.request.safeParse({ path: "" }).success).toBe(false);
    expect(open.response.safeParse({ editorUrl: "http://127.0.0.1:4000/" }).success).toBe(true);

    const setup = findCommand("GET", "/api/setup")!;
    expect(setup.response.safeParse({ agent: "fake", signIn: null, browser: { state: "ready", browser: "chromium" } }).success).toBe(true);
    expect(setup.response.safeParse({ agent: "fake", signIn: null, browser: { state: "ready" } }).success).toBe(false);

    const modes = findCommand("GET", "/api/tokens/modes")!;
    expect(modes.request.safeParse({ name: "--color-primary" }).success).toBe(true);
    expect(modes.request.safeParse({ name: "color-primary" }).success).toBe(false);

    const rename = findCommand("POST", "/api/tokens/rename")!;
    const answer = {
      ok: true,
      from: "--a",
      to: "--b",
      changes: [{ file: "a.css", line: 1, before: "--a: 1", after: "--b: 1" }],
      files: ["a.css"],
      count: 1,
      message: "Renamed",
    };
    expect(rename.response.safeParse(answer).success).toBe(true);
    expect(rename.response.safeParse({ ...answer, count: "1" }).success).toBe(false);
  });
});

describe("matchCommandPath", () => {
  it("matches exact paths, :params and a trailing *", () => {
    expect(matchCommandPath("/api/tokens", "/api/tokens")).toBe(true);
    expect(matchCommandPath("/api/tokens", "/api/tokens/usage")).toBe(false);
    expect(matchCommandPath("/api/components/:name", "/api/components/Button")).toBe(true);
    expect(matchCommandPath("/api/components/:name", "/api/components/")).toBe(false);
    expect(matchCommandPath("/api/components/:name", "/api/components/a/b")).toBe(false);
    expect(matchCommandPath("/api/session/shots/*", "/api/session/shots/3/after.png")).toBe(true);
    expect(matchCommandPath("/api/session/shots/*", "/api/session/shots/")).toBe(false);
  });
});
