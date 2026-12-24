/**
 * Figma: connecting it with the person's own token, in Agents and over the message box, where a design is brought in by
 * its link. Inspa only reads from Figma.
 */
import "@inspa/kit/sheets.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckIcon, CloseIcon } from "./Dialog.js";
import type { SetupApi } from "./setupApi.js";

type Api = Pick<SetupApi, "figma" | "onFigma">;
const words = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Paste a token. It goes to Inspa on this computer, which asks Figma whether it works. */
function TokenForm({ api, onConnected }: { api: Api; onConnected: () => void }) {
  const [refused, setRefused] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  return (
    <form
      className="st-step"
      data-testid="figma-token"
      onSubmit={(e) => {
        e.preventDefault();
        const token = String(new FormData(e.currentTarget).get("token")).trim();
        if (!token || checking) return;
        setRefused(null);
        setChecking(true);
        void api
          .onFigma("connect", token)
          .then(onConnected, (why: unknown) => setRefused(words(why)))
          .finally(() => setChecking(false));
      }}
    >
      <p>
        In{" "}
        <a href="https://www.figma.com/settings" target="_blank" rel="noreferrer">
          Figma's settings
        </a>
        , open Security and generate a personal access token. Turn on only <span className="st-mono">file_content:read</span>, then paste the token here.
      </p>
      <div className="st-line">
        <input
          className="st-in grow"
          type="password"
          name="token"
          aria-label="Figma token"
          placeholder="Token"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          disabled={checking}
        />
        <button type="submit" className="st-btn st-btn--primary" disabled={checking}>
          {checking ? "Checking…" : "Connect"}
        </button>
      </div>
      {refused ? (
        <p className="st-bad" role="alert">
          {refused}
        </p>
      ) : (
        <p className="st-muted">The token stays on this computer, outside your project. Inspa never changes anything in Figma.</p>
      )}
    </form>
  );
}

/** Figma's row in Agents. */
export function FigmaRow({ api }: { api: Api }) {
  const [connected, setConnected] = useState<boolean | null>(null);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const take = useCallback((work: Promise<{ connected: boolean }>) => {
    let live = true;
    work.then(
      (r) => {
        if (!live) return;
        setConnected(r.connected);
        setFailed(null);
      },
      (e: unknown) => live && setFailed(words(e)),
    );
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => take(api.figma()), [api, take]);
  return (
    <div data-testid="figma" data-state={connected === null ? undefined : connected ? "connected" : "off"}>
      <div className="st-agent">
        <div>
          <b>Figma</b>
          <br />
          <span className="st-muted">Paste a link to a frame in the chat to build it in your app</span>
          {failed ? (
            <p className="st-bad st-why" role="alert">
              {failed}
            </p>
          ) : null}
        </div>
        {connected ? (
          <>
            <button type="button" className="st-btn st-btn--ghost" aria-label="Disconnect Figma" onClick={() => take(api.onFigma("disconnect"))}>
              Disconnect
            </button>
            <span className="st-ok">
              <CheckIcon />
              Connected
            </span>
          </>
        ) : connected === false ? (
          <button type="button" className="st-btn" aria-label={open ? "Close: Figma" : "Connect Figma"} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Close" : "Connect"}
          </button>
        ) : null}
      </div>
      {open && !connected ? (
        <TokenForm
          api={api}
          onConnected={() => {
            setOpen(false);
            setConnected(true);
          }}
        />
      ) : null}
    </div>
  );
}

/** Bringing in a design, over the message box: connect first when it takes that, then its link. */
export function BringFigma({
  api,
  link,
  problem,
  connect: first,
  onLink,
  onClose,
}: {
  api: Api;
  /** The link that was pasted and couldn't be read yet. */
  link?: string;
  /** Why it couldn't. */
  problem?: string;
  /** A token is what it takes. Undefined: find out. */
  connect?: boolean;
  onLink: (link: string) => void;
  onClose: () => void;
}) {
  const [connect, setConnect] = useState(first);
  useEffect(() => {
    if (first !== undefined) return;
    let live = true;
    api.figma().then(
      (r) => live && setConnect(!r.connected),
      () => live && setConnect(false),
    );
    return () => {
      live = false;
    };
  }, [api, first]);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!box.current?.contains(document.activeElement)) box.current?.focus();
  }, []);
  return (
    <section
      ref={box}
      tabIndex={-1}
      className="st-signin"
      aria-label="Bring in a Figma design"
      data-testid="bring-figma"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
        e.stopPropagation();
      }}
    >
      <div className="st-line">
        <h2 className="st-h3 grow">{connect ? "Connect Figma" : "Bring in a Figma design"}</h2>
        <button type="button" className="st-ib" aria-label="Close" title="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      {problem ? (
        <p className={connect ? undefined : "st-bad"} role="alert">
          {problem}
        </p>
      ) : null}
      {connect ? (
        <TokenForm api={api} onConnected={() => (link ? onLink(link) : setConnect(false))} />
      ) : connect === false ? (
        <form
          className="st-step"
          onSubmit={(e) => {
            e.preventDefault();
            const next = String(new FormData(e.currentTarget).get("link")).trim();
            if (next) onLink(next);
          }}
        >
          {problem ? null : <p className="st-muted">In Figma, right-click a frame and choose Copy link to selection.</p>}
          <div className="st-line">
            <input
              className="st-in grow"
              name="link"
              aria-label="Link to a Figma frame"
              placeholder="Paste the link"
              defaultValue={link}
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
            <button type="submit" className="st-btn st-btn--primary">
              {problem ? "Try again" : "Bring it in"}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
