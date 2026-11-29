import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { useStore } from "zustand";
import { createSessionCommands, type SessionCommands, type SessionCommandsApi } from "./sessionCommands.js";
import { createSessionStore, type SessionData, type SessionScopeHandle, type SessionStore } from "./sessionStore.js";

/**
 * React bindings for the session store (`sessionStore.ts`). Each editor opens its own scope, as it opens its view
 * scope: the mirror lives exactly as long as the editor, as the `useState` it replaces did.
 */
const SessionContext = createContext<SessionScopeHandle | null>(null);

/** Opens a session scope for `children`: a new store per mount, or `scope` when given (tests, a caller that keeps one). */
export function SessionScope({ scope, children }: { scope?: SessionScopeHandle; children: ReactNode }) {
  const [own] = useState(() => scope ?? createSessionStore());
  return <SessionContext.Provider value={scope ?? own}>{children}</SessionContext.Provider>;
}

function useScope(): SessionScopeHandle {
  const scope = useContext(SessionContext);
  if (!scope) throw new Error("useSession: no <SessionScope> above this component");
  return scope;
}

/** The nearest scope's store, read-only, to read outside render (handlers, effects) without subscribing. */
export function useSessionApi(): SessionStore {
  return useScope().store;
}

/** A slice of the nearest scope's session state; the component renders again only when that slice changes. */
export function useSession<U>(selector: (s: SessionData) => U): U {
  return useStore(useSessionApi(), selector);
}

/**
 * The commands for the nearest scope, calling `api`: the one way to change what the store mirrors. The same object
 * while `api` and the scope stay the same, so callbacks built on it keep their identity.
 */
export function useSessionCommands(api: SessionCommandsApi): SessionCommands {
  const { write } = useScope();
  return useMemo(() => createSessionCommands(api, write), [api, write]);
}
