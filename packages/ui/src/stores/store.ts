import { useCallback, useSyncExternalStore } from "react";

/**
 * A small store with Zustand's vanilla API (`createStore` from `zustand/vanilla`, `useStore` from `zustand`), so the
 * editor's stores read the way `docs/architecture.md` describes them. Kept here until the `zustand` dependency lands
 * in `packages/ui` (#15); swapping is an import change, since the names and semantics are the same:
 *
 * - `setState(partial | fn)` merges the result into the state; a result that is the state itself (`Object.is`)
 *   changes nothing and tells no one.
 * - `useStore(api, selector)` re-renders a component only when its selected slice changes (`Object.is`), so a
 *   selector must return a value from the state or a primitive, never a new object per call.
 */
export interface StoreApi<T> {
  getState: () => T;
  getInitialState: () => T;
  setState: (partial: T | Partial<T> | ((state: T) => T | Partial<T>)) => void;
  subscribe: (listener: (state: T, prev: T) => void) => () => void;
}

export type StateCreator<T> = (set: StoreApi<T>["setState"], get: StoreApi<T>["getState"], api: StoreApi<T>) => T;

export function createStore<T extends object>(init: StateCreator<T>): StoreApi<T> {
  let state: T;
  const listeners = new Set<(state: T, prev: T) => void>();
  const setState: StoreApi<T>["setState"] = (partial) => {
    const next = typeof partial === "function" ? (partial as (s: T) => T | Partial<T>)(state) : partial;
    if (Object.is(next, state)) return;
    const prev = state;
    state = Object.assign({}, state, next);
    for (const l of listeners) l(state, prev);
  };
  const getState = () => state;
  const api: StoreApi<T> = {
    getState,
    getInitialState: () => initial,
    setState,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  state = init(setState, getState, api);
  const initial = state;
  return api;
}

/** The slice of `api`'s state that `selector` picks, kept current: the component renders again only when it changes. */
export function useStore<T, U>(api: StoreApi<T>, selector: (state: T) => U): U {
  const subscribe = useCallback((onChange: () => void) => api.subscribe(onChange), [api]);
  return useSyncExternalStore(
    subscribe,
    () => selector(api.getState()),
    () => selector(api.getInitialState()),
  );
}
