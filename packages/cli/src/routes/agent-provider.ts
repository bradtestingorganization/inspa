import { providerBody } from "../command-routes.js";
import { isRead, reply, type RouteFactory } from "./types.js";

/**
 * `GET /api/agent-provider` (#241): the cloud the agents run through (Amazon Bedrock, Google Vertex AI, Azure OpenAI,
 * or the agent's own login), saved per user in the inspa config folder, never in the project. Read on every run.
 * Needs no project: the provider belongs to the person. The write, `PUT /api/agent-provider`, is a command the router
 * serves itself (command-routes.ts, #12).
 */
export const createAgentProviderRoutes: RouteFactory = () => (req, res, path) => {
  if (path !== "/api/agent-provider") return false;
  if (isRead(req)) {
    try {
      return reply(res, providerBody());
    } catch (e) {
      return reply(res, { error: (e as Error).message }, 500);
    }
  }
  return reply(res, { error: "method not allowed" }, 405);
};
