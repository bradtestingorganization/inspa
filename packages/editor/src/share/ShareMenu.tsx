/**
 * What the Share button opens: the project's links on Inspa Cloud. Making one, keeping it up to date, and reading and
 * answering what people wrote on it, which can go into the chat as the next thing to do.
 */
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { LinkComment, SharedLink, SharedLinkDetail, ShareState } from "@inspa/protocol";
import { useStore } from "zustand";
import { compose } from "../composer/compose.js";
import { Seg } from "../designs/Seg.js";
import { relativeTime } from "../history/turns.js";
import { openOutside } from "../openOutside.js";
import { useCommands, useDoc, useSession, useViewApi, type ShareCommands } from "../stores.js";
import { toast } from "../surfaces/toasts.js";
import { copyLink, keep, loadShare, makeLink, sharePages, shareStore, show, whyNot } from "./store.js";
import "./share.css";

const SIGN_IN_MS = 1500;
const COMMENTS_MS = 15_000;
const plural = (n: number, one: string) => (n === 1 ? `1 ${one}` : `${n} ${one}s`);

export function ShareMenu() {
  const { share: cmd } = useCommands();
  const { state, view, busy } = useStore(shareStore);
  useEffect(() => {
    if (cmd) void loadShare(cmd);
  }, [cmd]);
  if (!cmd || !state) return <p className="ds-quiet">Looking for your links…</p>;
  if (busy)
    return (
      <div className="ex-state" role="status" data-testid="share-busy">
        <i className="ex-spin" aria-hidden="true" />
        <b>{busy}…</b>
        <p className="ds-quiet">This can take a minute. You can close this, it keeps going.</p>
      </div>
    );
  if (!state.account) return <SignIn cmd={cmd} state={state} />;
  if (view.is === "link") return <OneLink key={view.id} cmd={cmd} id={view.id} />;
  if (view.is === "new" || !state.links.length) return <NewLink cmd={cmd} state={state} />;
  return <Links cmd={cmd} state={state} />;
}

function Head({ title, back }: { title: string; back?: boolean }) {
  return (
    <div className="ds-head sh-head">
      {back ? (
        <button type="button" className="ds-ghost sh-back" aria-label="Back to your links" onClick={() => show({ is: "links" })} data-testid="share-back">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9.5 3.5L5 8l4.500 4.500" />
          </svg>
        </button>
      ) : null}
      <b>{title}</b>
    </div>
  );
}

const Problem = ({ children }: { children: ReactNode }) =>
  children ? (
    <p className="ex-error sh-error" role="alert">
      {children}
    </p>
  ) : null;

function SignIn({ cmd, state }: { cmd: ShareCommands; state: ShareState }) {
  const [failed, setFailed] = useState<string | null>(null);
  const { waiting } = state;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void loadShare(cmd), SIGN_IN_MS);
    return () => clearInterval(timer);
  }, [waiting, cmd]);
  const act = async (action: "start" | "cancel") => {
    setFailed(null);
    try {
      const next = await cmd.signIn(action);
      shareStore.setState({ state: next });
      if (next.waiting) openOutside(next.waiting.url);
    } catch (e) {
      setFailed(whyNot(e));
    }
  };
  return (
    <>
      <Head title="Share" />
      <Problem>{failed ?? state.problem}</Problem>
      {waiting ? (
        <div className="sh-body" role="status">
          <p>Say yes on the page that opened in your browser. This then goes on by itself.</p>
          <div className="ex-acts">
            <button type="button" className="ip-kit-btn" onClick={() => void act("cancel")}>
              Cancel
            </button>
            <a className="ip-kit-btn ip-kit-btn--primary" href={waiting.url} target="_blank" rel="noreferrer" data-testid="share-sign-in-page">
              Open the page again
            </a>
          </div>
        </div>
      ) : (
        <div className="sh-body">
          <p>Send people a link to your design. They click through it in their browser and leave comments, and need no account.</p>
          <p className="ds-quiet">Links live on Inspa Cloud, so you sign in once.</p>
          <button type="button" className="ip-kit-btn ip-kit-btn--primary sh-wide" onClick={() => void act("start")} data-testid="share-sign-in">
            Sign in to Inspa Cloud
          </button>
        </div>
      )}
    </>
  );
}

function Links({ cmd, state }: { cmd: ShareCommands; state: ShareState }) {
  const { account, links, problem } = state;
  const signOut = () =>
    cmd.signIn("sign-out").then(
      (next) => shareStore.setState({ state: next }),
      (e: unknown) => toast(whyNot(e)),
    );
  return (
    <>
      <Head title="Your links" />
      <Problem>{problem}</Problem>
      <div className="ds-list">
        {links.map((l) => (
          <button key={l.id} type="button" className="ex-row" onClick={() => show({ is: "link", id: l.id })} data-testid="share-link-row">
            <span>
              <b>{l.title}</b>
              <span className="ex-why">{about(l)}</span>
            </span>
            {l.openComments ? <span className="sh-count">{plural(l.openComments, "comment")}</span> : null}
          </button>
        ))}
      </div>
      <div className="ds-foot sh-foot">
        <button type="button" className="ds-ghost" onClick={() => void signOut()} title={account?.email ?? undefined}>
          Sign out
        </button>
        <button type="button" className="ip-kit-btn ip-kit-btn--primary" onClick={() => show({ is: "new" })} data-testid="share-new">
          New link
        </button>
      </div>
    </>
  );
}

const about = (l: SharedLink) =>
  [
    l.off ? "Off" : l.password ? "With a password" : "Anyone with the link",
    l.views ? `opened by ${plural(l.views, "person").replace("persons", "people")}` : "not opened yet",
    `updated ${relativeTime(l.updatedAt)}`,
  ].join(" · ");

function NewLink({ cmd, state }: { cmd: ShareCommands; state: ShareState }) {
  const view = useViewApi();
  const pages = sharePages(useDoc((s) => s.frames));
  const design = useSession((s) => s.designs?.designs.find((d) => d.slug === s.designs?.open)?.name);
  const error = useStore(shareStore, (s) => s.error);
  const [who, setWho] = useState<"anyone" | "password">("anyone");
  const [password, setPassword] = useState("");
  const [comments, setComments] = useState(true);
  const [which, setWhich] = useState<"all" | "some">("all");
  const [left, setLeft] = useState<readonly string[]>([]);
  const chosen = which === "all" ? pages : pages.filter((p) => !left.includes(p.id));
  const short = who === "password" && password.trim().length < 4;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (short || !chosen.length) return;
    void makeLink(
      cmd,
      {
        pages: chosen.map(({ id: _, ...p }) => p),
        title: (design ?? state.project).slice(0, 100),
        comments,
        ...(who === "password" ? { password: password.trim() } : {}),
      },
      () => view.getState().popover === "share",
    );
  };
  return (
    <form onSubmit={submit}>
      <Head title={`Share ${design ?? state.project}`} back={state.links.length > 0} />
      <Problem>{error ?? state.problem}</Problem>
      <div className="sh-body">
        <div className="ds-lab">
          Who can open it
          <Seg
            label="Who can open it"
            value={who}
            onPick={setWho}
            options={[
              ["anyone", "Anyone with the link"],
              ["password", "With a password"],
            ]}
          />
          {who === "password" ? (
            <input
              className="ds-in"
              aria-label="Password"
              placeholder="A password, 4 characters or more"
              autoComplete="off"
              spellCheck={false}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              data-testid="share-password"
            />
          ) : null}
        </div>
        {pages.length > 1 ? (
          <div className="ds-lab">
            Pages in it
            <Seg
              label="Pages in it"
              value={which}
              onPick={setWhich}
              options={[
                ["all", `All ${pages.length} pages`],
                ["some", "Pick some"],
              ]}
            />
            {which === "some" ? (
              <div className="ds-pages">
                {pages.map((p) => (
                  <label key={p.id}>
                    <input
                      type="checkbox"
                      checked={!left.includes(p.id)}
                      onChange={(e) => setLeft((l) => (e.target.checked ? l.filter((x) => x !== p.id) : [...l, p.id]))}
                    />
                    {p.name}
                    <span className="ed-mono">{p.route}</span>
                  </label>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        <label className="sh-tick">
          <input type="checkbox" checked={comments} onChange={(e) => setComments(e.target.checked)} />
          Let them comment
        </label>
        <div className="sh-note">
          <b>What they see</b>
          {state.buildsWithData
            ? "Your app as it looks now, with the data its pages load when they are built. Check that nothing private is on them."
            : "Your app as it looks now. It can't reach your server, so its pages show sample data or stay empty."}
        </div>
        <button type="submit" className="ip-kit-btn ip-kit-btn--primary sh-wide" disabled={short || !chosen.length} data-testid="share-create">
          Create link
        </button>
        {pages.length ? null : <p className="ds-quiet">There are no pages to share yet.</p>}
      </div>
    </form>
  );
}

function OneLink({ cmd, id }: { cmd: ShareCommands; id: string }) {
  const view = useViewApi();
  const pages = sharePages(useDoc((s) => s.frames));
  const { link, error, leftOut } = useStore(shareStore);
  const [failed, setFailed] = useState<string | null>(null);
  const [asking, setAsking] = useState<"password" | "delete" | null>(null);
  useEffect(() => {
    const read = () =>
      cmd.read(id).then(
        (l) => {
          keep(l);
          setFailed(null);
        },
        (e: unknown) => setFailed(whyNot(e)),
      );
    void read();
    const timer = setInterval(() => void (document.hidden || read()), COMMENTS_MS);
    return () => clearInterval(timer);
  }, [cmd, id]);
  if (!link)
    return (
      <>
        <Head title="Link" back />
        {failed ? <Problem>{failed}</Problem> : <p className="ds-quiet">Opening the link…</p>}
      </>
    );
  const act = (work: Promise<SharedLinkDetail>) =>
    work.then(
      (l) => {
        keep(l);
        setFailed(null);
      },
      (e: unknown) => setFailed(whyNot(e)),
    );
  const update = () => void makeLink(cmd, { link: id, pages: pages.map(({ id: _, ...p }) => p) }, () => view.getState().popover === "share");
  const remove = () =>
    cmd.remove(id).then(
      () => {
        const { state } = shareStore.getState();
        if (state) shareStore.setState({ state: { ...state, links: state.links.filter((l) => l.id !== id) } });
        show({ is: "links" });
        toast(`Deleted the link to ${link.title}`);
      },
      (e: unknown) => setFailed(whyNot(e)),
    );
  const setPassword = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get("password")).trim();
    if (password.length < 4) return setFailed("A password needs 4 characters or more.");
    setAsking(null);
    void act(cmd.change(id, { password }));
  };
  const threads = link.thread.filter((c) => !c.parent);
  const open = threads.filter((c) => !c.resolved);
  const done = threads.filter((c) => c.resolved);
  const row = (c: LinkComment) => <Comment key={c.id} comment={c} answers={link.thread.filter((a) => a.parent === c.id)} link={link} act={act} cmd={cmd} />;
  return (
    <>
      <Head title={link.title} back />
      <Problem>{failed ?? error}</Problem>
      {leftOut.length ? (
        <p className="sh-note sh-left" role="status">
          {`Not in the link: ${leftOut.join(", ")}. Only your app's own server can make ${leftOut.length === 1 ? "that page" : "those pages"}.`}
        </p>
      ) : null}
      <div className="sh-body">
        <div className="sh-url" data-off={link.off ? "" : undefined}>
          <a href={link.url} target="_blank" rel="noreferrer" data-testid="share-url">
            {link.url.replace(/^https?:\/\//, "")}
          </a>
          <button type="button" className="ip-kit-btn ip-kit-btn--primary" onClick={() => void copyLink(link.url)} data-testid="share-copy">
            Copy link
          </button>
        </div>
        <p className="ds-quiet">{about(link)}</p>
        <div className="sh-acts">
          <button type="button" className="ip-kit-btn" disabled={!pages.length} onClick={update} data-testid="share-update">
            Update it to the design now
          </button>
          <button type="button" className="ip-kit-btn" onClick={() => void act(cmd.change(id, { off: !link.off }))} data-testid="share-off">
            {link.off ? "Turn on" : "Turn off"}
          </button>
        </div>
        <label className="sh-tick">
          <input type="checkbox" checked={link.comments} onChange={(e) => void act(cmd.change(id, { comments: e.target.checked }))} />
          Let them comment
        </label>
        <label className="sh-tick">
          <input
            type="checkbox"
            checked={link.password || asking === "password"}
            onChange={(e) => {
              if (e.target.checked) setAsking("password");
              else {
                setAsking(null);
                if (link.password) void act(cmd.change(id, { password: null }));
              }
            }}
          />
          Ask for a password
        </label>
        {asking === "password" ? (
          <form className="sh-line" onSubmit={setPassword}>
            <input
              className="ds-in"
              name="password"
              aria-label="Password"
              placeholder="4 characters or more"
              autoComplete="off"
              spellCheck={false}
              // biome-ignore lint/a11y/noAutofocus: the box above was just ticked
              autoFocus
            />
            <button type="submit" className="ip-kit-btn">
              Save
            </button>
          </form>
        ) : null}
      </div>
      <section className="sh-talk" aria-label="Comments" data-testid="share-comments">
        <h3>Comments</h3>
        {open.map(row)}
        {open.length ? null : (
          <p className="ds-quiet">{!link.comments ? "Comments are off." : done.length ? "Every comment is done." : "No comments yet. They show up here."}</p>
        )}
        {done.length ? (
          <details>
            <summary>{`${done.length} done`}</summary>
            {done.map(row)}
          </details>
        ) : null}
      </section>
      <div className="ds-foot sh-foot">
        {asking === "delete" ? (
          <>
            <span className="ds-quiet">The link stops working and its comments go.</span>
            <button type="button" className="ds-ghost" onClick={() => setAsking(null)}>
              Keep it
            </button>
            <button type="button" className="ds-ghost" data-danger="" onClick={() => void remove()} data-testid="share-delete-yes">
              Delete
            </button>
          </>
        ) : (
          <button type="button" className="ds-ghost" data-danger="" onClick={() => setAsking("delete")} data-testid="share-delete">
            Delete link
          </button>
        )}
      </div>
    </>
  );
}

const placeOf = (c: LinkComment) => [c.place?.what, c.page].filter(Boolean).join(" on ");

function Comment({
  comment: c,
  answers,
  link,
  act,
  cmd,
}: {
  comment: LinkComment;
  answers: LinkComment[];
  link: SharedLinkDetail;
  act: (work: Promise<SharedLinkDetail>) => Promise<void>;
  cmd: ShareCommands;
}) {
  const view = useViewApi();
  const [answering, setAnswering] = useState(false);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = String(new FormData(e.currentTarget).get("body")).trim();
    if (!body) return;
    setAnswering(false);
    void act(cmd.answer(link.id, c.id, body));
  };
  const ask = () => {
    view.getState().open(null);
    compose({ text: `${c.author} commented on ${placeOf(c)}: “${c.body}”\n` });
  };
  return (
    <article className="sh-comment" data-testid="share-comment">
      <Said c={c} />
      {answers.map((a) => (
        <div key={a.id} className="sh-answer">
          <Said c={a} />
        </div>
      ))}
      {answering ? (
        <form className="sh-line" onSubmit={submit}>
          {/* biome-ignore lint/a11y/noAutofocus: Answer was just pressed */}
          <input className="ds-in" name="body" aria-label={`Answer ${c.author}`} placeholder="Your answer" autoComplete="off" maxLength={4000} autoFocus />
          <button type="submit" className="ip-kit-btn ip-kit-btn--primary">
            Send
          </button>
        </form>
      ) : (
        <div className="sh-do">
          {c.resolved ? null : (
            <button type="button" className="ds-ghost" onClick={ask} data-testid="share-ask">
              Ask Inspa to do it
            </button>
          )}
          <button type="button" className="ds-ghost" onClick={() => setAnswering(true)} data-testid="share-answer">
            Answer
          </button>
          <button type="button" className="ds-ghost" onClick={() => void act(cmd.resolve(link.id, c.id, !c.resolved))} data-testid="share-done">
            {c.resolved ? "Open again" : "Done"}
          </button>
        </div>
      )}
    </article>
  );
}

const Said = ({ c }: { c: LinkComment }) => (
  <>
    <header>
      <b>{c.author}</b>
      <span className="ds-quiet">{relativeTime(c.at)}</span>
    </header>
    <p>{c.body}</p>
    {c.parent ? null : <p className="ds-quiet">{placeOf(c)}</p>}
  </>
);
