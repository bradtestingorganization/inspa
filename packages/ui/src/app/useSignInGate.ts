/**
 * Agent sign-in, asked at the first prompt (#1453). Nothing about sign-in shows when Inspa opens:
 * selecting, the Inspector and direct edits need no agent. The first edit that needs the agent asks
 * the server (`GET /api/setup`, read fresh on every request); when it says the agent is not signed
 * in, that edit is not sent, and the agent-failure banner (#1509, ../AgentFailure.tsx) says so with
 * the exact fix (core's `signInHint`, the same words a failed run gets) and a "Check again" that runs
 * the same edit again.
 *
 * "Check again" acts on the status it reads (#1633):
 * - signed in now: the prompt is sent;
 * - still signed out: the banner says so ("Still not signed in."), and a second "Check again" sends
 *   the prompt anyway. The check reads files and env only, so it can miss a sign-in the agent itself
 *   sees (an API-key helper, say); the agent's own answer is final, and if it says not signed in its
 *   classified failure shows the same banner. So the designer is never trapped.
 */
import { useCallback, useRef } from "react";
import type { AgentFailure } from "../AgentFailure.js";
import type { SetupInfo } from "../api.js";

/** The banner's title for a signed-out agent: the same words as the #1509 failure of kind `auth`. */
export const SIGNED_OUT_TITLE = "The agent is not signed in.";
/** The title after "Check again" found the agent still signed out. */
export const STILL_SIGNED_OUT_TITLE = "Still not signed in. Check again sends your prompt anyway.";

/** The failure the banner shows when the status says the agent is not signed in, else null. Pure. */
export function signedOutFailure(info: SetupInfo | null, again = false): AgentFailure | null {
  if (!info?.signIn || info.signIn.signedIn) return null;
  return {
    kind: "auth",
    title: again ? STILL_SIGNED_OUT_TITLE : SIGNED_OUT_TITLE,
    ...(info.signIn.fix ? { fix: info.signIn.fix } : {}),
    detail: again
      ? "Your prompt was not sent. If you signed in another way (an API-key helper, say), Check again sends it and the agent decides."
      : "Your prompt was not sent. Selecting, the Inspector and direct edits work without signing in.",
    blocking: true,
  };
}

export interface SignInGate {
  /** Whether `check` has anything to ask the server; false once settled (or with no `getSetup`), so an edit starts at once. */
  pending(): boolean;
  /** Before an edit that needs the agent: the failure to show instead of sending it, or null to send. */
  check(): Promise<AgentFailure | null>;
}

/** See the module comment. `getSetup` is the API's `GET /api/setup` (absent: never blocks). */
export function useSignInGate(getSetup: (() => Promise<SetupInfo>) | undefined): SignInGate {
  /** Known signed in, or the designer chose to send anyway: later edits go straight to the agent. */
  const settled = useRef(false);
  /** How many times this prompt was held: 0 (not yet), 1 (asked), 2 (still signed out after Check again). */
  const held = useRef(0);
  const check = useCallback(async (): Promise<AgentFailure | null> => {
    if (!getSetup || settled.current) return null;
    if (held.current >= 2) {
      settled.current = true;
      return null;
    }
    const info = await getSetup().catch(() => null);
    const failure = signedOutFailure(info, held.current === 1);
    if (failure) held.current++;
    else settled.current = true;
    return failure;
  }, [getSetup]);
  const pending = useCallback(() => !!getSetup && !settled.current, [getSetup]);
  return { pending, check };
}
