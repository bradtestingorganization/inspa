/**
 * What the Share button opens: the project's links on Inspa Cloud. Making one, keeping it up to date, and reading and
 * answering what people wrote on it, which can go into the chat as the next thing to do.
 */
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { LINK_PASSWORD_MIN, type LinkComment, type SharedLink, type SharedLinkDetail, type ShareState } from "@inspa/protocol";
import { useStore } from "zustand";
import { compose } from "../composer/compose.js";
import { Seg } from "../designs/Seg.js";
import { relativeTime } from "../history/turns.js";
import { openOutside } from "../openOutside.js";
import { goToPage } from "../runs/RunBlast.js";
import { useCommands, useDoc, useSession, useViewApi, type LinkChange, type ShareCommands } from "../stores.js";
import { toast } from "../surfaces/toasts.js";
import { copyLink, keep, loadShare, makeLink, pageOf, sharePages, shareStore, show, whyNot } from "./store.js";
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
            {l.changes ? <span className="sh-count">Needs changes</span> : null}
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
  const short = who === "password" && password.trim().length < LINK_PASSWORD_MIN;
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
              placeholder={`A password, ${LINK_PASSWORD_MIN} characters or more`}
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

type Act = (work: Promise<SharedLinkDetail>) => Promise<void>;

function OneLink({ cmd, id }: { cmd: ShareCommands; id: string }) {
  const { link, error, leftOut } = useStore(shareStore);
  const [failed, setFailed] = useState<string | null>(null);
  const [tab, setTab] = useState<"comments" | "versions" | "settings">("comments");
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
  const act: Act = (work) =>
    work.then(
      (l) => {
        keep(l);
        setFailed(null);
      },
      (e: unknown) => setFailed(whyNot(e)),
    );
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
          <a href={link.url} target="_blank" rel="noreferrer" title="Open it in your browser" data-testid="share-url">
            {link.url.replace(/^https?:\/\//, "")}
          </a>
          <button type="button" className="ip-kit-btn ip-kit-btn--primary" onClick={() => void copyLink(link.url)} data-testid="share-copy">
            Copy link
          </button>
        </div>
        <p className="ds-quiet">{about(link)}</p>
        <Verdicts link={link} />
        <Update cmd={cmd} link={link} />
        <Seg
          label="About this link"
          value={tab}
          onPick={setTab}
          options={[
            ["comments", link.openComments ? `Comments ${link.openComments}` : "Comments"],
            ["versions", "Versions"],
            ["settings", "Settings"],
          ]}
          testId="share-tabs"
        />
      </div>
      {tab === "comments" ? (
        <Comments link={link} act={act} cmd={cmd} />
      ) : tab === "versions" ? (
        <Versions link={link} act={act} cmd={cmd} />
      ) : (
        <Settings link={link} act={act} cmd={cmd} setFailed={setFailed} />
      )}
    </>
  );
}

function Verdicts({ link }: { link: SharedLinkDetail }) {
  if (!link.verdicts.length) return null;
  return (
    <ul className="sh-verdicts" data-testid="share-verdicts">
      {[true, false].map((good) => {
        const who = link.verdicts.filter((v) => v.good === good);
        if (!who.length) return null;
        const names = who.map((v) => (v.version === link.version ? v.name : `${v.name} (version ${v.version})`)).join(", ");
        return (
          <li key={String(good)} data-good={good ? "" : undefined}>
            <b>{good ? "Looks good" : "Needs changes"}</b>
            {names}
          </li>
        );
      })}
    </ul>
  );
}

function Update({ cmd, link }: { cmd: ShareCommands; link: SharedLinkDetail }) {
  const view = useViewApi();
  const pages = sharePages(useDoc((s) => s.frames));
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const note = String(new FormData(e.currentTarget).get("note")).trim();
    void makeLink(cmd, { link: link.id, pages: pages.map(({ id: _, ...p }) => p), ...(note ? { note } : {}) }, () => view.getState().popover === "share");
  };
  return (
    <form className="sh-line" onSubmit={submit}>
      <input className="ds-in" name="note" aria-label="What changed" placeholder="What changed? (optional)" autoComplete="off" maxLength={300} />
      <button type="submit" className="ip-kit-btn" disabled={!pages.length} title="Put the design as it is now at the same link" data-testid="share-update">
        Update link
      </button>
    </form>
  );
}

function Comments({ link, act, cmd }: { link: SharedLinkDetail; act: Act; cmd: ShareCommands }) {
  const threads = link.thread.filter((c) => !c.parent);
  const open = threads.filter((c) => !c.resolved);
  const done = threads.filter((c) => c.resolved);
  const row = (c: LinkComment) => <Comment key={c.id} comment={c} answers={link.thread.filter((a) => a.parent === c.id)} link={link} act={act} cmd={cmd} />;
  return (
    <section className="sh-talk" aria-label="Comments" data-testid="share-comments">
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
  );
}

function Versions({ link, act, cmd }: { link: SharedLinkDetail; act: Act; cmd: ShareCommands }) {
  return (
    <ul className="sh-talk sh-rows" aria-label="Versions" data-testid="share-versions">
      {link.versions.map((v) => (
        <li key={v.number}>
          <div>
            <a href={`${link.url}?v=${v.number}`} target="_blank" rel="noreferrer" title="Open it in your browser">
              {`Version ${v.number}`}
            </a>
            <span className="ds-quiet">{[v.note, relativeTime(v.at)].filter(Boolean).join(" · ")}</span>
          </div>
          {v.number === link.version ? (
            <span className="sh-now">What people see</span>
          ) : (
            <button type="button" className="ip-kit-btn" onClick={() => void act(cmd.change(link.id, { version: v.number }))}>
              Show this one
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
function dayOf(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function Settings({ link, act, cmd, setFailed }: { link: SharedLinkDetail; act: Act; cmd: ShareCommands; setFailed: (why: string) => void }) {
  const [asking, setAsking] = useState<"password" | "delete" | null>(null);
  const change = (to: LinkChange) => void act(cmd.change(link.id, to));
  const remove = () =>
    cmd.remove(link.id).then(
      () => {
        const { state } = shareStore.getState();
        if (state) shareStore.setState({ state: { ...state, links: state.links.filter((l) => l.id !== link.id) } });
        show({ is: "links" });
        toast(`Deleted the link to ${link.title}`);
      },
      (e: unknown) => setFailed(whyNot(e)),
    );
  const setPassword = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get("password")).trim();
    if (password.length < LINK_PASSWORD_MIN) return setFailed(`A password needs ${LINK_PASSWORD_MIN} characters or more.`);
    setAsking(null);
    change({ password });
  };
  const rename = (title: string) => {
    if (title.trim() && title.trim() !== link.title) change({ title: title.trim() });
  };
  return (
    <div className="sh-body sh-settings" data-testid="share-settings">
      <label className="ds-lab">
        Name
        <input
          className="ds-in"
          defaultValue={link.title}
          maxLength={100}
          autoComplete="off"
          onBlur={(e) => rename(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") rename(e.currentTarget.value);
          }}
        />
      </label>
      <label className="ds-lab">
        Works until (empty: always)
        <input
          className="ds-in"
          type="date"
          min={dayOf(Date.now())}
          defaultValue={link.expiresAt ? dayOf(link.expiresAt) : ""}
          onBlur={(e) => {
            const day = e.target.value;
            if (day !== (link.expiresAt ? dayOf(link.expiresAt) : "")) change({ expiresAt: day ? new Date(`${day}T23:59:59`).getTime() : null });
          }}
        />
      </label>
      <label className="sh-tick">
        <input type="checkbox" checked={link.comments} onChange={(e) => change({ comments: e.target.checked })} />
        Let them comment
      </label>
      <label className="sh-tick">
        <input type="checkbox" checked={link.history} onChange={(e) => change({ history: e.target.checked })} />
        Let them look at earlier versions
      </label>
      <label className="sh-tick">
        <input
          type="checkbox"
          checked={link.password || asking === "password"}
          onChange={(e) => {
            if (e.target.checked) setAsking("password");
            else {
              setAsking(null);
              if (link.password) change({ password: null });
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
            placeholder={`${LINK_PASSWORD_MIN} characters or more`}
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
      {asking === "delete" ? (
        <div className="sh-line">
          <span className="ds-quiet">The link stops working and its comments go.</span>
          <button type="button" className="ds-ghost" onClick={() => setAsking(null)}>
            Keep it
          </button>
          <button type="button" className="ds-ghost" data-danger="" onClick={() => void remove()} data-testid="share-delete-yes">
            Delete
          </button>
        </div>
      ) : (
        <div className="sh-line">
          <button type="button" className="ip-kit-btn" onClick={() => change({ off: !link.off })} data-testid="share-off">
            {link.off ? "Turn the link on" : "Turn the link off"}
          </button>
          <button type="button" className="ds-ghost" data-danger="" onClick={() => setAsking("delete")} data-testid="share-delete">
            Delete link
          </button>
        </div>
      )}
    </div>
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
  act: Act;
  cmd: ShareCommands;
}) {
  const view = useViewApi();
  const about = pageOf(
    useDoc((s) => s.frames),
    c.page,
  );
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
          <input className="ds-in" name="body" aria-label={`Answer ${c.author}`} placeholder="Your answer" autoComplete="off" maxLength={2000} autoFocus />
          <button type="submit" className="ip-kit-btn ip-kit-btn--primary">
            Send
          </button>
        </form>
      ) : (
        <div className="sh-do">
          {c.resolved ? null : (
            <button type="button" className="ds-ghost" onClick={ask} data-testid="share-ask">
              Ask Inspa
            </button>
          )}
          {about ? (
            <button
              type="button"
              className="ds-ghost"
              title={`Go to ${about.name} on the canvas`}
              onClick={(e) => goToPage(view, about, e.currentTarget)}
              data-testid="share-show"
            >
              Show
            </button>
          ) : null}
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
