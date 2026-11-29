/**
 * Client workspaces (#278, master doc › PANEL-Actions P2-4), the editor's side: which client this project runs under.
 * The Settings sheet picks it (`ClientSection` in Settings.tsx) and both top bars put the client's name in front of the
 * project crumb. They read one store per api client, so a pick shows in the crumb at once, and the list is fetched once
 * however many readers mount (the sheet asks again each time it opens).
 *
 * `info` is `undefined` until the first answer, `null` when the server has no workspaces (404, an older engine, an
 * error): then nothing about clients is drawn anywhere.
 */
import { useEffect, useSyncExternalStore } from "react";
import type { InspaApi, WorkspacesInfo } from "./api.js";

export type WorkspacesClient = Pick<InspaApi, "getWorkspaces" | "setCurrentWorkspace">;

export interface ClientWorkspacesState {
  info: WorkspacesInfo | null | undefined;
  /** A pick is on its way to the server. */
  picking: boolean;
  /** The last pick failed: the server's words. */
  error: string | null;
}

export interface ClientWorkspacesStore {
  get(): ClientWorkspacesState;
  subscribe(listener: () => void): () => void;
  /** Fetch the list (once; `force` asks again). */
  load(force?: boolean): Promise<void>;
  /** Put the project under a client (or none): resolves true when the server took it. */
  pick(id: string | null): Promise<boolean>;
}

export function createClientWorkspacesStore(api: WorkspacesClient): ClientWorkspacesStore {
  let state: ClientWorkspacesState = { info: api.getWorkspaces ? undefined : null, picking: false, error: null };
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const set = (next: Partial<ClientWorkspacesState>) => {
    state = { ...state, ...next };
    for (const l of listeners) l();
  };
  return {
    get: () => state,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    load(force = false) {
      if (!api.getWorkspaces) return Promise.resolve();
      if (loading && !force) return loading;
      loading = api.getWorkspaces().then(
        (info) => set({ info }),
        // Not a 404 but no list either: say nothing about clients rather than show a section that can't work.
        () => set({ info: state.info ?? null }),
      );
      return loading;
    },
    async pick(id) {
      if (!api.setCurrentWorkspace) return false;
      set({ picking: true, error: null });
      try {
        const info = await api.setCurrentWorkspace(id);
        set({ info, picking: false });
        return info !== null;
      } catch (e) {
        set({ picking: false, error: (e as Error).message });
        return false;
      }
    },
  };
}

const stores = new WeakMap<object, ClientWorkspacesStore>();

/** The store for `api` (one per api client, made on first use). */
export function clientWorkspacesStore(api: WorkspacesClient): ClientWorkspacesStore {
  let s = stores.get(api);
  if (!s) stores.set(api, (s = createClientWorkspacesStore(api)));
  return s;
}

/** The workspaces state for `api`, loaded on mount (`refresh`: asked again on this mount even if loaded). */
export function useClientWorkspaces(api: WorkspacesClient, refresh = false): ClientWorkspacesState & { pick: (id: string | null) => Promise<boolean> } {
  const store = clientWorkspacesStore(api);
  const state = useSyncExternalStore(store.subscribe, store.get, store.get);
  useEffect(() => {
    void store.load(refresh);
  }, [store, refresh]);
  return { ...state, pick: store.pick };
}

/** The client this project runs under, by name; undefined when there is none (or no workspaces at all). */
export function currentClient(info: WorkspacesInfo | null | undefined) {
  return info?.current ? info.workspaces.find((w) => w.id === info.current) : undefined;
}

/** The current client's name, for the crumb. */
export function useClientName(api: WorkspacesClient): string | undefined {
  return currentClient(useClientWorkspaces(api).info)?.name;
}
