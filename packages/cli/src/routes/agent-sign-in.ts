import { AgentSignInRequestSchema } from "@inspa/protocol";
import { BodyTooLargeError, readJsonBody } from "../http.js";
import { SignInRefused } from "../agent-sign-in.js";
import { reply, type RouteFactory } from "./types.js";

/** Every route under it is `/api/agents/:agent/sign-in` (protocol `setup.agentSignIn`, `.status`, `.cancel`). */
const PREFIX = "/api/agents/";
const PATH = /^\/api\/agents\/([a-z0-9_-]{1,40})\/sign-in(\/cancel)?$/;

/**
 * `POST /api/agents/:agent/sign-in` (#1442, protocol `setup.agentSignIn`): run the agent's own login, or hand it the
 * user's API key to store (../agent-sign-in.ts), and reply with the sign-in status afterwards. The key is read from
 * the body and goes nowhere but the agent's stdin: a malformed body is refused without quoting it.
 */
export const createAgentSignInRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (!path.startsWith(PREFIX)) return false;
  const m = PATH.exec(path);
  if (!m || !ctx.signIn) return false;
  const agent = m[1]!;
  const signIn = ctx.signIn;
  // #1806: where the login is (`GET`), and Cancel (`POST …/cancel`) while it runs.
  if (m[2]) {
    if (req.method !== "POST") return reply(res, { error: "Use POST" }, 405);
    return reply(res, { cancelled: signIn.cancel(agent) });
  }
  if (req.method === "GET") return reply(res, signIn.status(agent));
  if (req.method !== "POST") return false;
  void (async () => {
    let body: unknown;
    try {
      body = await readJsonBody(req, { maxBytes: 16 * 1024, empty: {} });
    } catch (e) {
      return reply(
        res,
        { error: e instanceof BodyTooLargeError ? "Request body too large" : "Body must be a JSON object" },
        e instanceof BodyTooLargeError ? 413 : 400,
      );
    }
    const parsed = AgentSignInRequestSchema.safeParse(body);
    if (!parsed.success) return reply(res, { error: "Body must be {} or { apiKey }." }, 400);
    try {
      return reply(res, await signIn.signIn(agent, parsed.data.apiKey !== undefined ? { apiKey: parsed.data.apiKey } : {}));
    } catch (e) {
      if (e instanceof SignInRefused) return reply(res, { error: e.message }, e.status);
      return reply(res, { error: "The sign-in could not start." }, 500);
    }
  })();
  return true;
};
