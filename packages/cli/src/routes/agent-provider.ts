import type { IncomingMessage } from "node:http";
import { ProviderConfigError, providerLabel, readAgentProvider, writeAgentProvider } from "@inspa/core";
import { BodyTooLargeError, bodyErrorStatus, readJsonBody } from "../http.js";
import { isRead, reply, type RouteFactory } from "./types.js";

/**
 * The agent provider (#241): the cloud the agents run through (Amazon Bedrock, Google Vertex AI, Azure OpenAI,
 * or the agent's own login), saved per user in the inspa config folder, never in the project. Read on every run.
 */
function providerBody() {
  const s = readAgentProvider();
  return s.ok
    ? { provider: s.provider, label: providerLabel(s.provider), problem: null, file: s.file }
    : { provider: null, label: null, problem: { message: s.error.message, fix: s.error.fix }, file: s.file };
}

/** `PUT /api/agent-provider <provider>`: check and save the provider; 400 with a plain message on a bad one. */
async function putProvider(req: IncomingMessage): Promise<[number, unknown]> {
  let body: unknown;
  try {
    body = await readJsonBody(req, { maxBytes: 20_000 });
  } catch (e) {
    return [bodyErrorStatus(e), { error: e instanceof BodyTooLargeError ? "Request body too large" : "Body must be a JSON object" }];
  }
  try {
    await writeAgentProvider(body);
    return [200, providerBody()];
  } catch (e) {
    // The message names the field, never its value (#1572: a reply never echoes the request body).
    if (e instanceof ProviderConfigError) return [400, { error: e.message }];
    return [500, { error: "Could not save the agent provider" }];
  }
}

/** `GET`/`PUT /api/agent-provider` (#241). Needs no project: the provider belongs to the person. */
export const createAgentProviderRoutes: RouteFactory = () => (req, res, path) => {
  if (path !== "/api/agent-provider") return false;
  if (isRead(req)) {
    try {
      return reply(res, providerBody());
    } catch (e) {
      return reply(res, { error: (e as Error).message }, 500);
    }
  }
  if (req.method === "PUT") {
    void putProvider(req).then(([status, body]) => reply(res, body, status));
    return true;
  }
  return reply(res, { error: "method not allowed" }, 405);
};
