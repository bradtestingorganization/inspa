import { AgentSignInRequestSchema } from "@inspa/protocol";
import { BodyTooLargeError, readJsonBody } from "../http.js";
import { accountOf, SignInRefused } from "../agent-sign-in.js";
import { reply, type RouteFactory } from "./types.js";

/** Every route under it is `POST /api/agents/:agent/sign-in` (protocol `setup.agentSignIn`). */
const PREFIX = "/api/agents/";
const PATH = /^\/api\/agents\/([a-z0-9_-]{1,40})\/sign-in$/;

/**
 * `POST /api/agents/:agent/sign-in` (#1442, protocol `setup.agentSignIn`): run the login of the agent in use, or hand it
 * an API key to store, and reply when it has ended. The editor's own buttons use `/api/launcher/setup/accounts/`, which
 * answers at once. The key goes from the body to the agent's stdin and nowhere else.
 */
export const createAgentSignInRoutes: RouteFactory = (ctx) => (req, res, path) => {
  if (!path.startsWith(PREFIX)) return false;
  const m = PATH.exec(path);
  if (!m || req.method !== "POST" || !ctx.accounts) return false;
  const agent = m[1]!;
  const accounts = ctx.accounts;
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
      const id = accountOf(agent);
      const used = await accounts.current();
      if (!id || used.agent !== agent) throw new SignInRefused(409, `The agent in use is ${used.agent}, not ${agent}.`);
      const { apiKey } = parsed.data;
      await accounts.signIn(id, {
        ...(apiKey?.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(ctx.events ? { publish: (e) => void ctx.events!.publish(e) } : {}),
      }).done;
      const now = (await accounts.current()).signIn;
      return reply(res, now ?? { signedIn: true, message: "Signed in." });
    } catch (e) {
      if (e instanceof SignInRefused) return reply(res, { error: e.message }, e.status);
      return reply(res, { error: "The sign-in could not start." }, 500);
    }
  })();
  return true;
};
