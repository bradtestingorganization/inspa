/**
 * Signing in to Inspa Cloud from the app: it starts here, the person allows it on Cloud's own page, and whoever asks how
 * it stands next hears that it worked. The token stays in this process.
 */
import type { ShareState } from "@inspa/protocol";
import { CloudError, credentialsPath, defaultCloud, pollLogin, readCredentials, signOut, startLogin, type CloudDeps, type LoginStart } from "./cloud-auth.js";
import { NOT_ANSWERING, ShareError } from "./share.js";

/** A sign-in belongs to the computer, and every design of a project has routes of its own in this process. */
let waiting: LoginStart | null = null;
let asked = 0;
let ended: string | null = null;

async function check(deps: CloudDeps): Promise<void> {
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

/** Who is signed in on this computer, the sign-in that waits, or why the last one ended. */
export async function signInState(deps: CloudDeps): Promise<Pick<ShareState, "account" | "waiting" | "problem">> {
  await check(deps);
  const who = readCredentials(credentialsPath(deps.env));
  return {
    account: who ? { name: who.user?.name ?? null, email: who.user?.email ?? null } : null,
    waiting: waiting ? { url: waiting.url } : null,
    problem: ended,
  };
}

export async function changeSignIn(deps: CloudDeps, action: "start" | "cancel" | "sign-out"): Promise<void> {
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
