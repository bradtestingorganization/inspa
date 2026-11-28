/**
 * Share and "you" (Ink v8, ui-revamp §12.12): the top bar's avatar and Share menu. Reviewers comment in Inspa Cloud
 * for free; this says whether this computer is signed in (`GET /api/cloud`, from `inspa login`), as whom, and opens
 * or copies the workspace. Signed out, it says how to sign in.
 *
 * The pull request (https://inspa.app/docs/no-project-hosting.html): Inspa no longer hosts whole apps, so the running change is shared as
 * its handoff's pull request. When the menu opens it reads the current session's pull request
 * (`GET /api/session/overview`) and offers to copy its link, open it on GitHub, or copy `npx inspa open <url>`, which
 * opens that branch in Inspa on the reviewer's own computer.
 */
import { useEffect, useState } from "react";
import type { CloudInfo, InspaApi } from "../api.js";
import { Icon } from "../Icon.js";
import { Menu } from "./Menu.js";

/** Two letters for an avatar: "Sam Lee" → "SL", "sam@x.com" → "SA", nothing → "" (a person icon instead). */
export function initials(name: string | null | undefined, email?: string | null): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0]![0]! + words[words.length - 1]![0]!).toUpperCase();
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  if (email) return email.slice(0, 2).toUpperCase();
  return "";
}

/** The command a reviewer runs to open a pull request in Inspa on their computer. */
export const openCommand = (url: string) => `npx inspa open ${url}`;

/** Only a GitHub pull request address is offered for opening and copying (what `inspa open` accepts). */
export function isPullUrl(url: string | undefined): url is string {
  return !!url && /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+\/?$/.test(url);
}

export function ShareMenu({ api }: { api: InspaApi }) {
  const [info, setInfo] = useState<CloudInfo | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [pr, setPr] = useState<{ url: string; number: number } | null>(null);
  const loadPr = () => {
    api.sessionCards?.().then(
      (cards) => {
        const card = cards.find((c) => c.current);
        const url = card?.pr?.url;
        setPr(card?.pr && isPullUrl(url) ? { url, number: card.pr.number } : null);
      },
      () => setPr(null),
    );
  };
  useEffect(() => {
    let live = true;
    api.getCloud?.().then(
      (i) => live && setInfo(i),
      () => live && setInfo({ signedIn: false }),
    );
    return () => {
      live = false;
    };
  }, [api]);
  if (!api.getCloud && !api.sessionCards) return null;
  const copy = (text: string, what: string) => {
    void navigator.clipboard?.writeText(text);
    setCopied(what);
  };
  const who = info?.user?.name || info?.user?.email || null;
  return (
    <>
      <span className="ip-avatar" title={who ? `You: ${who}` : "You"} data-testid="you-avatar" aria-hidden="true">
        {initials(info?.user?.name, info?.user?.email) || <Icon name="people" />}
      </span>
      <Menu
        label="Share"
        testId="share-menu"
        align="end"
        triggerClass="ip-share-btn"
        plain
        onOpenChange={(open) => open && loadPr()}
        value={
          <>
            <Icon name="share" />
            Share
          </>
        }
      >
        <div className="ip-share-pop" data-testid="share-pop">
          <p>Anyone you invite can open the live screens and comment, for free. Only editors change code.</p>
          {!info ? (
            <p className="ip-share-dim">Checking Inspa Cloud…</p>
          ) : !info.signedIn ? (
            <>
              <p className="ip-share-dim">Sign in to Inspa Cloud once on this computer, then share your handoffs for review from here.</p>
              <button type="button" className="ip-live-pop-item" onClick={() => copy("npx inspa login", "login")}>
                <Icon name="command" />
                <span>{copied === "login" ? "Copied: npx inspa login" : "Copy the sign-in command"}</span>
              </button>
            </>
          ) : (
            <>
              <p className="ip-share-dim">
                Signed in to <code>{info.cloud}</code>
                {who ? ` as ${who}` : ""}.
              </p>
              {info.error && <p className="ip-share-error">{info.error}</p>}
              {(info.workspaces ?? []).map((w) => (
                <div key={w.slug} className="ip-share-ws">
                  <a className="ip-live-pop-item" href={`${info.cloud}/w/${encodeURIComponent(w.slug)}`} target="_blank" rel="noreferrer">
                    <Icon name="people" />
                    <span>{w.name}</span>
                    <span className="ip-kbd">{w.role}</span>
                  </a>
                  <button type="button" className="ip-live-pop-item" onClick={() => copy(`${info.cloud}/w/${encodeURIComponent(w.slug)}`, w.slug)}>
                    <Icon name="share" />
                    <span>{copied === w.slug ? "Link copied" : "Copy the review link"}</span>
                  </button>
                </div>
              ))}
              {!(info.workspaces ?? []).length && !info.error && <p className="ip-share-dim">No workspaces yet: create one in Inspa Cloud and invite your team.</p>}
            </>
          )}
          {pr && (
            <div className="ip-share-ws" data-testid="share-pr">
              <button type="button" className="ip-live-pop-item" data-testid="share-copy-pr" onClick={() => copy(pr.url, "pr")}>
                <Icon name="share" />
                <span>{copied === "pr" ? "Pull request link copied" : `Copy the link to pull request #${pr.number}`}</span>
              </button>
              <a className="ip-live-pop-item" data-testid="share-open-pr" href={pr.url} target="_blank" rel="noreferrer">
                <Icon name="people" />
                <span>Open the pull request on GitHub</span>
              </a>
              <button type="button" className="ip-live-pop-item" data-testid="share-copy-open" onClick={() => copy(openCommand(pr.url), "open")}>
                <Icon name="command" />
                <span>{copied === "open" ? `Copied: ${openCommand(pr.url)}` : "Copy the command to open it in Inspa"}</span>
              </button>
            </div>
          )}
        </div>
      </Menu>
    </>
  );
}
