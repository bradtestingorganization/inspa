/**
 * Sign in to inspa Cloud from the editor (#1789; master doc › E15 Trust FR-17, PF-Features "A link for everything"):
 * the daemon runs the same device flow as `inspa login` (`cloud-auth.ts` `startLogin` / `pollLogin`) and writes the
 * same credentials file, so a designer never needs a terminal.
 *
 * `start()` asks Cloud for a code and returns the link for the editor to open (the daemon opens nothing itself), then
 * polls Cloud in the background until the person clicks Allow, cancels, or the code runs out. `status()` is what the
 * editor polls. The token never leaves this process.
 */
import type { CloudSignInStarted, CloudSignInState, CloudSignInStatus } from "@inspa/protocol";
import {
  cloudStatus,
  CloudError,
  defaultCloud,
  pollLogin,
  readCredentials,
  credentialsPath,
  SIGN_IN_ENDED,
  signOut,
  startLogin,
  type CloudDeps,
  type LoginStart,
} from "./cloud-auth.js";

export interface CloudSignIn {
  start(): Promise<CloudSignInStarted>;
  status(): Promise<CloudSignInStatus>;
  signOut(): Promise<{ ok: true; message?: string }>;
  /** Stop polling (server shutdown). */
  close(): void;
}

export const SIGN_IN_EXPIRED = "The sign-in link expired before Allow was clicked. Sign in again.";
export const SIGN_IN_CANCELLED = "Sign-in was cancelled in the browser. Nothing was saved.";

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createCloudSignIn(deps: CloudDeps = {}): CloudSignIn {
  /** Bumped by every start, sign-out and close: a poll loop from an older generation stops. */
  let generation = 0;
  let session: { start: LoginStart; state: CloudSignInState; message?: string } | null = null;
  const sleep = deps.sleep ?? sleepMs;

  async function poll(gen: number, start: LoginStart) {
    for (;;) {
      await sleep(start.intervalMs);
      if (gen !== generation || !session) return;
      let r;
      try {
        r = await pollLogin(deps, start);
      } catch (e) {
        if (!(e instanceof CloudError)) throw e;
        // Cloud unreachable for a moment: keep trying until the code runs out.
        if (Date.now() > start.deadline + 30_000) r = { status: "expired" as const };
        else continue;
      }
      if (gen !== generation) return;
      switch (r.status) {
        case "pending":
          continue;
        case "approved":
          session = { start, state: "signed-in" };
          return;
        case "expired":
          session = { start, state: "expired", message: SIGN_IN_EXPIRED };
          return;
        case "cancelled":
          session = { start, state: "error", message: SIGN_IN_CANCELLED };
          return;
        case "failed":
          session = { start, state: "error", message: `Sign-in failed: ${r.message}` };
          return;
      }
    }
  }

  return {
    async start() {
      const gen = ++generation;
      session = null;
      const start = await startLogin(deps, defaultCloud(deps.env ?? process.env));
      if (gen !== generation) throw new CloudError("Another sign-in started.");
      session = { start, state: "pending" };
      void poll(gen, start).catch((e: unknown) => {
        if (gen === generation) session = { start, state: "error", message: e instanceof Error ? e.message : String(e) };
      });
      return { url: start.url, code: start.code, expiresAt: start.expiresAt };
    },

    async status() {
      // A sign-in under way, or one that ended without saving anything, is the answer; a saved sign-in (this one, or
      // `inspa login` in a terminal meanwhile) wins over an older expired or cancelled attempt.
      if (session?.state === "pending") return { state: "pending" };
      const creds = readCredentials(credentialsPath(deps.env ?? process.env));
      if (!creds) {
        if (session && session.state !== "signed-in") return { state: session.state, ...(session.message ? { message: session.message } : {}) };
        return { state: "signed-out" };
      }
      const s = await cloudStatus(deps);
      if (s.signIn) return { state: "signed-out", message: SIGN_IN_ENDED };
      const account = { cloud: creds.cloud, name: s.user?.name ?? null, email: s.user?.email ?? null };
      return { state: "signed-in", account, ...(s.error ? { message: s.error } : {}) };
    },

    async signOut() {
      generation++;
      session = null;
      const r = await signOut(deps);
      if (r.status === "not-revoked") {
        return {
          ok: true,
          message: `Signed out on this computer, but inspa Cloud couldn't be told (${r.why}). The old sign-in may keep working there until it expires.`,
        };
      }
      return { ok: true };
    },

    close() {
      generation++;
    },
  };
}
