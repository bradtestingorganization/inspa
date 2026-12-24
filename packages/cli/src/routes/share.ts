/**
 * Share (protocol `commands/share.ts`): signing in to Inspa Cloud, putting the app at a link, and the comments people
 * leave there. The token stays in this process; the editor only hears who is signed in.
 */
import type { IncomingMessage } from "node:http";
import { snapshotKindOf } from "@inspa/core";
import { answerCommentCommand, changeLinkCommand, createLinkCommand, resolveCommentCommand, shareSignInCommand, type ShareState } from "@inspa/protocol";
import { CloudError, credentialsPath, defaultCloud, pollLogin, readCredentials, signOut, startLogin, type CloudDeps, type LoginStart } from "../cloud-auth.js";
import { BadJsonError, BodyTooLargeError, bodyErrorStatus, readJsonBody, sendJson } from "../http.js";
import { createLink, NOT_ANSWERING, onLink, projectName, readLinks, ShareError } from "../share.js";
import { reply, type RouteFactory } from "./types.js";

/** A sign-in belongs to the computer, and every design of a project has routes of its own in this process. */
let waiting: LoginStart | null = null;
let asked = 0;
let ended: string | null = null;

async function checkSignIn(deps: CloudDeps): Promise<void> {
  const start = waiting;
  if (!start || Date.now() - asked < start.intervalMs) return;
  asked = Date.now();
  // Not reached: the next look asks again.
  const r = await pollLogin(deps, start).catch(() => null);
  if (!r || r.status === "pending" || waiting !== start) return;
  waiting = null;
  if (r.status === "cancelled") ended = "You said no in the browser, so nothing was connected.";
  if (r.status === "expired") ended = "The sign-in page ran out of time. Start again.";
  if (r.status === "failed") ended = "Inspa Cloud didn't accept the sign-in. Start again.";
}

async function stateOf(deps: CloudDeps, root: string): Promise<ShareState> {
  await checkSignIn(deps);
  const who = readCredentials(credentialsPath(deps.env));
  const state: ShareState = {
    project: projectName(root),
    buildsWithData: ["next", "react-router", "tanstack-start"].includes(snapshotKindOf(root)),
    account: who ? { name: who.user?.name ?? null, email: who.user?.email ?? null } : null,
    waiting: waiting ? { url: waiting.url } : null,
    problem: ended,
    links: [],
  };
  if (!who) return state;
  try {
    return { ...state, links: await readLinks(deps, root) };
  } catch (e) {
    if (!(e instanceof ShareError)) throw e;
    return { ...state, problem: e.message, ...(e.status === 401 ? { account: null } : {}) };
  }
}

async function signIn(deps: CloudDeps, action: "start" | "cancel" | "sign-out"): Promise<void> {
  ended = null;
  waiting = null;
  if (action === "sign-out") await signOut(deps);
  if (action !== "start") return;
  try {
    waiting = await startLogin(deps, defaultCloud(deps.env));
    asked = Date.now();
  } catch (e) {
    if (e instanceof CloudError) throw new ShareError(NOT_ANSWERING, 502);
    throw e;
  }
}

export const createShareRoutes = shareRoutes();

export function shareRoutes(deps: CloudDeps = {}): RouteFactory {
  return ({ projectRoot: root }) => {
    const answer = async (req: IncomingMessage, path: string): Promise<unknown> => {
      const read = () => readJsonBody(req, { maxBytes: 200_000, empty: {} });
      if (path === "/api/share" && req.method === "GET") return stateOf(deps, root!);
      if (path === "/api/share/sign-in" && req.method === "POST") {
        await signIn(deps, shareSignInCommand.request.parse(await read()).action);
        return stateOf(deps, root!);
      }
      if (path === "/api/share/links" && req.method === "POST") return createLink(deps, root!, createLinkCommand.request.parse(await read()));
      if (!path.startsWith("/api/share/links/")) return undefined;
      const m = /^([a-z2-7]{8,40})(\/comments(?:\/(\w{1,40}))?)?$/.exec(path.slice("/api/share/links/".length));
      if (!m) return undefined;
      const [, id, comments, comment] = m;
      const on = (body?: unknown) => onLink(deps, req.method!, `${id}${comments ?? ""}`, body);
      if (comment) return req.method === "PATCH" ? on(resolveCommentCommand.request.parse(await read())) : undefined;
      if (comments) return req.method === "POST" ? on(answerCommentCommand.request.parse(await read())) : undefined;
      if (req.method === "GET") return on();
      if (req.method === "PATCH") return on(changeLinkCommand.request.parse(await read()));
      if (req.method === "DELETE") {
        await on();
        return { ok: true };
      }
      return undefined;
    };
    return (req, res, path) => {
      if (path !== "/api/share" && !path.startsWith("/api/share/")) return false;
      if (!root) return reply(res, { error: "no project root" }, 404);
      answer(req, path).then(
        (body) => (body === undefined ? sendJson(res, 404, { error: "not found" }) : sendJson(res, 200, body)),
        (e: unknown) => {
          if (e instanceof ShareError) return sendJson(res, e.status, { error: e.message });
          if (e instanceof BodyTooLargeError || e instanceof BadJsonError || (e as Error).name === "ZodError")
            return sendJson(res, bodyErrorStatus(e), { error: "Inspa couldn't read that request." });
          console.error("Share failed:", (e as Error).message);
          sendJson(res, 500, { error: "Sharing didn't work. Try again." });
        },
      );
      return true;
    };
  };
}
