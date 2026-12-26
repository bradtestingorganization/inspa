/**
 * What the design crumb opens: the designs, last used first, and the original app. Picking one opens it. The row at the
 * bottom acts on the open design, and says when the branch it started from has moved on.
 */
import { useEffect, useState, type FormEvent } from "react";
import { ORIGINAL_APP, type Design, type DesignUpdates } from "@inspa/protocol";
import { useCommands, useDoc, useSession, useSessionApi, useViewApi } from "../stores.js";
import { confirm } from "../surfaces/Overlays.js";
import { RowMenu } from "../surfaces/RowMenu.js";
import { toast } from "../surfaces/toasts.js";
import { capital, deleteWords, designLine, inApp, originalName, pagesOf, plural, when, why } from "./model.js";
import "./designs.css";

const crumb = () => document.querySelector<HTMLElement>('[data-testid="editor-session"]');

export function DesignsMenu() {
  const project = useSession((s) => s.project);
  const list = useSession((s) => s.designs);
  const frames = useDoc((s) => s.frames);
  const { designs: cmd } = useCommands();
  const view = useViewApi();
  const [busy, setBusy] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const current = list?.designs.find((d) => d.slug === list.open);

  if (!list || !cmd) return <p className="ds-quiet">Designs aren't ready yet.</p>;

  /** Runs one action: the row waits, and a failure is said. */
  const run = async (slug: string, what: () => Promise<unknown>, failed: string) => {
    setBusy(slug);
    try {
      await what();
    } catch (e) {
      toast(why(e, failed));
    } finally {
      setBusy(null);
    }
  };
  /** It opened in a tab of its own, and this page stays. */
  const shut = () => view.getState().open(null);
  const open = (slug: string) =>
    slug === (current?.slug ?? ORIGINAL_APP) ? view.getState().open(null) : void run(slug, () => cmd.open(slug).then(shut), "That design didn't open");
  const rename = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get("name")).trim();
    setRenaming(false);
    if (current && name && name !== current.name) void run(current.slug, () => cmd.rename(current.slug, name), "It wasn't renamed");
  };
  const remove = async (d: Design) => {
    view.getState().open(null);
    const ask = { action: "Delete design", danger: true, opener: crumb() };
    if (!(await confirm({ ...ask, title: `Delete ${d.name}?`, body: deleteWords(d, d === current) }))) return;
    const failed = (e: unknown) => toast(why(e, "It wasn't deleted"));
    const done = () => toast(`Deleted ${d.name}`);
    await cmd.remove(d.slug).then(done, async (e: unknown) => {
      if ((e as { reason?: string }).reason !== "busy") return failed(e);
      const body = "Claude is still working in this design. Deleting it stops that first.";
      if (await confirm({ ...ask, title: `Stop and delete ${d.name}?`, body, action: "Stop and delete" })) await cmd.remove(d.slug, true).then(done, failed);
    });
  };
  const { original, unavailable } = list;
  const home = pagesOf(frames)[0]?.route;
  return (
    <>
      <div className="ds-head">
        <b>{project ? `Designs in ${project}` : "Designs"}</b>
        {unavailable ? null : (
          <button type="button" className="ip-kit-btn ip-kit-btn--sm" onClick={() => view.getState().openSheet("new-design")} data-testid="designs-new">
            New design
          </button>
        )}
      </div>
      {unavailable ? <p className="ds-quiet">{unavailable.error}</p> : null}
      <div className="ds-list">
        {list.designs.map((d) => {
          const line = designLine(d, frames);
          return (
            <Row
              key={d.slug}
              slug={d.slug}
              name={d.name}
              on={d.slug === list.open}
              busy={busy === d.slug}
              disabled={busy !== null}
              onOpen={open}
              {...(d === current ? {} : { onDelete: () => void remove(d) })}
              page={d.changedPages[0] ?? d.pages?.[0] ?? home}
            >
              {line.tone ? <i className="ds-dot" data-tone={line.tone} aria-hidden="true" /> : null}
              <span className="ds-line">{line.text}</span>
              <span className="ds-when">{when(d)}</span>
            </Row>
          );
        })}
        {list.designs.length ? <hr className="ds-hr" /> : null}
        <Row slug={ORIGINAL_APP} name={originalName(list)} on={!current} busy={busy === ORIGINAL_APP} disabled={busy !== null} onOpen={open} page={home}>
          <span className="ds-line">{original.direct ? "The project itself" : original.baseRef ? `As it is on ${original.baseRef}` : "Your app as it is"}</span>
        </Row>
      </div>
      {original.uncommitted.length > 0 && (
        <p className="ds-quiet" data-testid="designs-uncommitted">
          {plural(original.uncommitted.length, "file")} in your folder {original.uncommitted.length === 1 ? "isn't" : "aren't"} committed, so new designs start
          without {original.uncommitted.length === 1 ? "it" : "them"}.
        </p>
      )}
      {current ? (
        <>
          {current.changes ? (
            <div className="ds-update" data-testid="designs-put-in">
              <span>
                <b>{current.inApp ? `It's in ${inApp(list)}` : `Finished with ${current.name}?`}</b>
                <span>
                  {current.inApp
                    ? "You can still undo that."
                    : `Put ${current.changes === 1 ? "its change" : `its ${current.changes} changes`} in ${original.direct ? "Main" : "your own files"}.`}
                </span>
              </span>
              <button
                type="button"
                className="ip-kit-btn ip-kit-btn--sm"
                disabled={busy !== null}
                onClick={() => {
                  // Focus comes back to the crumb when the sheet closes.
                  crumb()?.focus();
                  view.getState().openSheet("put-in");
                }}
              >
                {current.inApp ? "Show" : `Put in ${original.direct ? "Main" : "app"}`}
              </button>
            </div>
          ) : null}
          <Update slug={current.slug} busy={busy !== null} />
          {renaming ? (
            <form className="ds-foot" onSubmit={rename}>
              {/* biome-ignore lint/a11y/noAutofocus: Rename was just pressed */}
              <input
                className="ds-in"
                name="name"
                defaultValue={current.name}
                aria-label="Design name"
                maxLength={120}
                autoFocus
                onKeyDown={(e) => {
                  if (e.key !== "Escape") return;
                  e.stopPropagation();
                  setRenaming(false);
                }}
              />
              <button type="submit" className="ip-kit-btn ip-kit-btn--primary">
                Rename
              </button>
            </form>
          ) : (
            <div className="ds-foot">
              <button type="button" className="ds-ghost" disabled={busy !== null} onClick={() => setRenaming(true)}>
                Rename
              </button>
              <button
                type="button"
                className="ds-ghost"
                disabled={busy !== null}
                onClick={() =>
                  void run(current.slug, () => cmd.create({ name: `${current.name} copy`, from: current.slug }).then(shut), "It wasn't duplicated")
                }
              >
                Duplicate
              </button>
              <button type="button" className="ds-ghost" onClick={() => view.getState().openSheet("compare")}>
                Compare
              </button>
              <button
                type="button"
                className="ds-ghost"
                data-danger=""
                disabled={busy !== null}
                onClick={() => void remove(current)}
                data-testid="designs-delete"
              >
                Delete
              </button>
            </div>
          )}
        </>
      ) : null}
    </>
  );
}

function Row({
  slug,
  name,
  on,
  busy,
  disabled,
  page,
  onOpen,
  onDelete,
  children,
}: {
  slug: string;
  name: string;
  on: boolean;
  busy: boolean;
  disabled: boolean;
  /** The page its picture shows. */
  page: string | undefined;
  onOpen: (slug: string) => void;
  onDelete?: () => void;
  children: React.ReactNode;
}) {
  const row = (
    <button
      type="button"
      className="ds-row"
      aria-current={on ? "true" : undefined}
      disabled={disabled}
      onClick={() => onOpen(slug)}
      data-testid="design-row"
      data-design={slug}
    >
      <span className="ds-thumb" aria-hidden="true">
        {page ? <img src={`/api/designs/shot?${new URLSearchParams({ slug, route: page })}`} alt="" onError={(e) => (e.currentTarget.hidden = true)} /> : null}
      </span>
      <span className="ds-text">
        <b>{name}</b>
        <span className="ds-sub">{busy ? <span className="ds-line">Opening…</span> : children}</span>
      </span>
      {on ? (
        <svg
          className="ds-check"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3.5 8.5l3 3 6-7" />
        </svg>
      ) : null}
    </button>
  );
  if (!onDelete) return row;
  return (
    <div className="ds-item">
      {row}
      <RowMenu
        label={`More for ${name}`}
        testId="design-more"
        className="ed-more--quiet"
        items={[{ id: "delete", label: "Delete design", danger: true, run: onDelete }]}
      />
    </div>
  );
}

/** "Main has 4 new commits": what the design doesn't have yet, and Update. */
function Update({ slug, busy }: { slug: string; busy: boolean }) {
  const { designs: cmd } = useCommands();
  const session = useSessionApi();
  const frames = useDoc((s) => s.frames);
  const [news, setNews] = useState<DesignUpdates | null>(null);
  const [updating, setUpdating] = useState(false);
  useEffect(() => {
    let live = true;
    cmd?.updates(slug).then(
      (u) => live && setNews(u),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [cmd, slug]);
  if (!news?.commits) return null;
  const names = news.pages.map((p) => frames.find((f) => f.route === p)?.name ?? p);
  const update = async () => {
    setUpdating(true);
    try {
      await cmd!.update(slug);
      setNews(null);
      toast(`Updated from ${news.baseRef}`);
    } catch (e) {
      const { name } = session.getState().designs?.designs.find((d) => d.slug === slug) ?? { name: "this design" };
      toast(why(e, `Couldn't update ${name}`));
    } finally {
      setUpdating(false);
    }
  };
  return (
    <div className="ds-update" data-testid="designs-update">
      <span>
        <b>{`${capital(news.baseRef)} has ${plural(news.commits, "new commit")}`}</b>
        <span>{names.length ? `They touch ${names.join(", ")}.` : `${news.commits === 1 ? "It doesn't" : "They don't"} touch your pages.`}</span>
      </span>
      <button type="button" className="ip-kit-btn ip-kit-btn--sm" disabled={busy || updating} onClick={() => void update()}>
        {updating ? "Updating…" : "Update"}
      </button>
    </div>
  );
}
