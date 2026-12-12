import {
  detectTailwind,
  discoverBreakpoints,
  discoverTokens,
  findElementRule,
  findTokenRefs,
  loadConfig,
  readTokenModel,
  resolveSource,
  StaleSourceError,
  tailwindTokens,
  tokenModeSources,
  tokenUsage,
  tokenUsageCounts,
  type CssElementRule,
  type ResolvedSource,
} from "@inspa/core";
import { guardEditRoutes } from "../source-rev.js";
import { isRead, query, reply, replyWith, type Route, type RouteFactory } from "./types.js";

/**
 * `GET /api/tokens`: the project's design tokens, found by the same discovery the
 * agent's context uses (`discoverTokens` + `inspa.config.json`), so the designer
 * sees exactly what the agent sees. `{ files, tokens: [{ name, value, file, themes? }] }`;
 * `themes` (#747) is the token's value per theme id (`dark`, …) when any theme overrides it.
 */
export function readTokens(projectRoot: string): {
  files: string[];
  tokens: Array<{ name: string; value: string; file: string; themes?: Record<string, string> }>;
} {
  const set = discoverTokens(projectRoot, loadConfig(projectRoot));
  const tokens: Array<{ name: string; value: string; file: string; themes?: Record<string, string> }> = set.tokens.map(({ name, value, file, themes }) =>
    themes ? { name, value, file, themes } : { name, value, file },
  );
  // Tailwind (#732): the theme scale, so pickers, steppers and nudge offer Tailwind's steps.
  // `file: "tailwind"` marks them. The project's own tokens (including the v4 `@theme` ones
  // discoverTokens already found, #855) win on a name clash, so nothing is listed twice.
  const tw = detectTailwind(projectRoot);
  if (tw) {
    const seen = new Set(tokens.map((t) => t.name));
    for (const t of tailwindTokens(tw.theme)) {
      if (seen.has(t.name)) continue;
      seen.add(t.name);
      tokens.push({ ...t, file: TAILWIND_TOKEN_FILE });
    }
  }
  return { files: set.files, tokens };
}

/** The `file` of the Tailwind theme tokens in `GET /api/tokens` (#732). */
export const TAILWIND_TOKEN_FILE = "tailwind";

/**
 * `GET /api/tokens`, `GET /api/tokens/usage?name=` (Tokens "Where used", #356), `GET /api/tokens/usage?token=` and
 * `GET /api/tokens/usage` (where each token is used, with components and routes, and counts per token: TK-3, #1608) and
 * `GET /api/tokens/modes?name=`: where each mode (`base`, `dark`, …) of a token is declared,
 * `{ name, modes: [{ mode, value, file, line }] }` (what `POST /api/tokens/value { mode }` changes).
 * `GET /api/tokens/model[?usages=1]` (#1505): one entry per token, wherever it lives (Tailwind v4
 * `@theme`, CSS variables, token JSON): `{ tokens: [{ name, format, file, values, aliases,
 * resolved, definitions, usages? }] }` (core `readTokenModel`).
 */
export const createTokensRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if ((path !== "/api/tokens" && path !== "/api/tokens/usage" && path !== "/api/tokens/modes" && path !== "/api/tokens/model") || !isRead(req)) return false;
  const root = ctx.projectRoot;
  if (!root) return reply(res, { error: "no project root" }, 404);
  if (path === "/api/tokens") return replyWith(res, () => readTokens(root));
  if (path === "/api/tokens/model") return replyWith(res, () => ({ tokens: readTokenModel(root, { usages: query(req).get("usages") === "1" }) }));
  if (path === "/api/tokens/modes") {
    const name = query(req).get("name") ?? "";
    if (!/^--[A-Za-z0-9_-]{1,64}$/.test(name)) return reply(res, { error: `"name" is a custom property (--name)` }, 400);
    tokenModeSources(root, name).then(
      (modes) => reply(res, { name, modes }),
      (e: unknown) => reply(res, { error: (e as Error).message }, 500),
    );
    return true;
  }
  // TK-3 (#1608): `?token=` → every use with its component and routes; no parameter → counts per token.
  const q = query(req);
  const token = q.get("token");
  if (token !== null) {
    if (!/^--[A-Za-z0-9_-]{1,128}$/.test(token)) return reply(res, { error: `"token" is a custom property (--name)` }, 400);
    return replyWith(res, () => tokenUsage(root, token));
  }
  if (!q.has("name")) return replyWith(res, () => tokenUsageCounts(root));
  // Where used (#356): the source lines that reference one token.
  const name = q.get("name") ?? "";
  if (!name) return reply(res, { error: `"name" is required` }, 400);
  return replyWith(res, () => ({ name, ...findTokenRefs(root, name) }));
};

/**
 * `GET /api/breakpoints[?src=]` (breakpoint-scoped edits, #395): the widths the project's CSS
 * declares and, with `src`, the stylesheet rule that styles that element.
 *
 * `src` is a client's location like any other (#1593): it is resolved by `resolveSource`, inside an
 * edit-request context (`guardEditRoutes`), so it may come with its selection token
 * (`file:line:col#<rev>.<mark>`), a plugin-free session refuses it without one, and a token from
 * another text of the file is refused: `409 { reason: "stale-source" }`, as `GET /api/text` and
 * `GET /api/props` answer. The rule is never looked up for whatever the line holds now.
 */
export const createBreakpointsRoutes: RouteFactory = (ctx) => {
  const answer = guardEditRoutes([
    (req, res) => {
      const root = ctx.projectRoot;
      if (!root) return reply(res, { error: "no project root" }, 404);
      const src = query(req).get("src") ?? "";
      // A refusal throws out of `elementRule`; the guard answers it 409 (whatever replyWith says).
      return replyWith(res, () => ({ breakpoints: discoverBreakpoints(root), rule: src ? elementRule(root, src) : null }));
    },
  ]);
  const route: Route = (req, res, path) => path === "/api/breakpoints" && isRead(req) && answer(req, res, path);
  return route;
};

/** The rule of the element at `src`, resolved by the one resolver. Null when it is not a location of a project file. */
function elementRule(root: string, src: string): CssElementRule | null {
  let at: ResolvedSource;
  try {
    at = resolveSource(root, src);
  } catch (error) {
    if (error instanceof StaleSourceError) throw error;
    return null;
  }
  return findElementRule(root, at);
}
