/**
 * The Pages tab (#264): the app's routes (from its router config, file routes or nav
 * links, `GET /api/routes`) plus the routes visited this session. Clicking one opens it
 * on the canvas; a route with `:params` fills the "Go to" field so the designer can put
 * in a value first.
 */
import { type FormEvent, useEffect, useState } from "react";
import type { RouteList } from "./api.js";
import { isCurrent, pageItems } from "./pages.js";

export interface PagesPanelProps {
  /** Discovered routes, null while loading (or with no server). */
  routes: RouteList | null;
  /** Routes the canvas showed this session, oldest first. */
  visited: string[];
  /** The canvas's route, or null before the app said where it is. */
  current: string | null;
  /** False while there is no app on the canvas. */
  enabled: boolean;
  onOpen: (route: string) => void;
}

const HOW: Record<RouteList["router"], string> = {
  "react-router": "From your react-router config",
  "file-routes": "From your pages folder",
  links: "From the links in your app",
  none: "",
};

export function PagesPanel({ routes, visited, current, enabled, onOpen }: PagesPanelProps) {
  const items = pageItems(routes?.routes ?? [], visited);
  const app = items.filter((i) => i.origin === "app");
  const seen = items.filter((i) => i.origin === "visited");
  const [goTo, setGoTo] = useState("");
  const [goError, setGoError] = useState<string | null>(null);
  useEffect(() => setGoError(null), [goTo]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = goTo.trim();
    if (!/^\/(?![/\\])/.test(v)) return setGoError("Start with / (a path in your app), e.g. /invoices/42");
    if (/(^|\/)(:|\*)/.test(v)) return setGoError("Fill in the :params first");
    onOpen(v);
  };

  const row = (i: (typeof items)[number]) => {
    const on = isCurrent(i, current);
    return (
      <li key={`${i.origin}:${i.route}`}>
        <button
          type="button"
          className="ip-page"
          aria-current={on ? "page" : undefined}
          disabled={!enabled}
          title={i.dynamic ? `${i.route}: needs a value; fills the Go to field` : `Open ${i.route}${i.where ? ` (${i.where})` : ""}`}
          data-testid={`page-${i.route}`}
          onClick={() => (i.dynamic ? setGoTo(i.route) : onOpen(i.route))}
        >
          <span className="ip-page-label">{i.label}</span>
          {i.label !== i.route && <code className="ip-page-path">{i.route}</code>}
        </button>
      </li>
    );
  };

  return (
    <section className="ip-pages" aria-label="Pages" data-testid="pages-panel">
      {current && (
        <p className="ip-tokens-note">
          On <code data-testid="pages-current">{current}</code>
        </p>
      )}
      {routes === null ? (
        <p className="ip-tokens-note">Looking for your app's pages…</p>
      ) : app.length ? (
        <>
          <h3 className="ip-pages-head">{HOW[routes.router] || "Pages"}</h3>
          <ul className="ip-pages-list" aria-label="App pages">
            {app.map(row)}
          </ul>
        </>
      ) : (
        <p className="ip-tokens-note" data-testid="pages-none">
          No routes found in your source (react-router config, a pages folder, or links like <code>href="/…"</code>). Pages you
          visit on the canvas are listed below.
        </p>
      )}
      {seen.length > 0 && (
        <>
          <h3 className="ip-pages-head">Visited this session</h3>
          <ul className="ip-pages-list" aria-label="Visited pages">
            {seen.map(row)}
          </ul>
        </>
      )}
      <form className="ip-pages-go" onSubmit={submit}>
        <label htmlFor="ip-pages-go">Go to</label>
        <input
          id="ip-pages-go"
          value={goTo}
          placeholder="/invoices/42"
          spellCheck={false}
          onChange={(e) => setGoTo(e.target.value)}
          disabled={!enabled}
        />
        <button type="submit" className="ip-toggle" disabled={!enabled || !goTo.trim()}>
          Go
        </button>
      </form>
      {goError && (
        <p className="ip-tokens-note" role="alert">
          {goError}
        </p>
      )}
    </section>
  );
}
