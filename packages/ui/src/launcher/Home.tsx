/** Home: the projects with their designs, and the ways to get another one. Everything shown is what is on disk. */
import { ConfirmDialog, RowMenu, toasts, type RowMenuItem } from "@inspa/editor/settings";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { LauncherApi } from "./api.js";
import { designLine, ORIGINAL, pictureUrl, readPages, type HomeDesign, type HomePage, type HomeProject, type Target } from "./projects.js";

const mac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform);

export const SearchIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <circle cx="7" cy="7" r="4.2" />
    <path d="M10.2 10.2L13.5 13.5" />
  </svg>
);

/** Keep the end of a long path, which tells folders apart. */
const Path = ({ path }: { path: string }) => (
  <span className="st-mono st-muted hm-path" title={path}>
    <bdi>{path}</bdi>
  </span>
);

/** What just happened, with its Undo. */
function Toasts() {
  const list = useSyncExternalStore(toasts.subscribe, toasts.list);
  return (
    <div className="v-toasts hm-toasts" onPointerEnter={toasts.pause} onPointerLeave={toasts.resume}>
      {list.map((t) => (
        <div key={t.id} className="v-toast" role="status">
          {t.text}
          {t.undo ? (
            <button type="button" onClick={() => toasts.undo(t.id)}>
              Undo
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function Card({
  name,
  picture,
  line,
  tone,
  testId,
  onOpen,
  menu = [],
}: {
  name: string;
  picture: string | null;
  line: ReactNode;
  tone?: string;
  testId: string;
  onOpen: () => void;
  menu?: RowMenuItem[];
}) {
  return (
    <div className="hm-item">
      <button type="button" className="hm-card" data-testid={testId} onClick={onOpen}>
        <span className="hm-pic">{picture ? <img src={picture} alt="" loading="lazy" /> : <span className="st-muted st-small">No picture yet</span>}</span>
        <span className="hm-name">{name}</span>
        <span className="hm-line">
          {tone ? <i className="hm-dot" data-tone={tone} /> : null}
          {line}
        </span>
      </button>
      <RowMenu label={`More for ${name}`} testId="home-design-more" className="ed-more--quiet" items={menu} />
    </div>
  );
}

export interface HomeProps {
  api: LauncherApi;
  /** Null until the first answer. */
  projects: HomeProject[] | null;
  error: string | null;
  /** The project that is being opened out of sight. */
  opening: string | null;
  /** The projects something is being deleted from. */
  deleting: readonly string[];
  /** The projects that are being closed. */
  closing: readonly string[];
  onOpen: (project: HomeProject, target: Target) => void;
  onShowOpening: () => void;
  onOpenPage: (project: HomeProject) => void;
  onContext: (project: HomeProject) => void;
  onClose: (project: HomeProject, opener: HTMLElement | null) => void;
  onForget: (project: HomeProject) => void;
  onTrash: (project: HomeProject, opener: HTMLElement | null) => void;
  onDeleteDesign: (project: HomeProject, design: HomeDesign, opener: HTMLElement | null) => void;
  onRetry: () => void;
  onClone: () => void;
  onNew: () => void;
  onOpenFolder: () => void;
  onSettings: () => void;
  onHelp: () => void;
  /** Neither agent is ready: the way to sign in. */
  onSignIn: (() => void) | null;
}

export function Home({
  api,
  projects,
  error,
  opening,
  deleting,
  closing,
  onOpen,
  onShowOpening,
  onOpenPage,
  onContext,
  onClose,
  onForget,
  onTrash,
  onDeleteDesign,
  onRetry,
  onClone,
  onNew,
  onOpenFolder,
  onSettings,
  onHelp,
  onSignIn,
}: HomeProps) {
  const [typed, setTyped] = useState("");
  const [pages, setPages] = useState<Record<string, HomePage[]>>({});
  const search = useRef<HTMLInputElement>(null);
  const q = typed.trim().toLowerCase();
  const searching = q !== "";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(mac ? e.metaKey : e.ctrlKey) || e.key.toLowerCase() !== "p" || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      search.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Pages are read from the code of every project, so only for someone who searches.
  useEffect(() => {
    if (!searching || !projects) return;
    let live = true;
    for (const { path, missing } of projects)
      if (!missing)
        void readPages(api, path).then(
          (r) => live && setPages((old) => ({ ...old, [path]: r.pages })),
          () => {}, // its designs are still found
        );
    return () => {
      live = false;
    };
  }, [searching, projects, api]);

  const shown = useMemo(() => {
    const has = (...words: string[]) => words.some((w) => w.toLowerCase().includes(q));
    return (projects ?? []).flatMap((p) => {
      if (!q || has(p.name)) return [{ project: p, designs: p.designs, original: !p.missing, pages: [] as HomePage[] }];
      const designs = p.designs.filter((d) => has(d.name));
      const found = (pages[p.path] ?? []).filter((page) => has(page.label, page.path)).slice(0, 8);
      const original = !p.missing && has(p.direct ? "Main" : "Original app");
      return designs.length || found.length || original ? [{ project: p, designs, original, pages: found }] : [];
    });
  }, [projects, pages, q]);

  const ways = (
    <>
      <button type="button" className="st-btn" onClick={onClone}>
        Clone from GitHub
      </button>
      <button type="button" className="st-btn" onClick={onNew}>
        New project
      </button>
      <button type="button" className="st-btn st-btn--primary" onClick={onOpenFolder}>
        Open a project
      </button>
    </>
  );
  const empty = projects?.length === 0;

  return (
    <div className="st-home" data-testid="launcher-home">
      <header>
        <nav className="hm-isl hm-isl--start" aria-label="Inspa">
          <svg className="hm-mark" viewBox="14.5 14.5 75 75" fill="none" aria-hidden="true">
            <path d="M78 30H86V86H30V78" stroke="currentColor" strokeWidth="5" strokeLinecap="square" />
            <rect x="22" y="22" width="56" height="56" stroke="var(--sel)" strokeWidth="5" />
            {[17.3, 73.3].flatMap((x) =>
              [17.3, 73.3].map((y) => (
                <rect key={`${x}-${y}`} x={x} y={y} width="9.4" height="9.4" rx="1.2" fill="var(--on-ink)" stroke="var(--sel)" strokeWidth="3.6" />
              )),
            )}
            <path d="M34.5 53.3A15.5 15.5 0 0 1 65.5 53.3A8.9 8.9 0 0 1 47.7 53.3" stroke="currentColor" strokeWidth="6.2" strokeLinecap="round" />
          </svg>
          <span className="hm-tab" aria-current="page">
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
              <rect x="2.5" y="2.5" width="4.4" height="4.4" rx="1.2" />
              <rect x="9.1" y="2.5" width="4.4" height="4.4" rx="1.2" />
              <rect x="2.5" y="9.1" width="4.4" height="4.4" rx="1.2" />
              <rect x="9.1" y="9.1" width="4.4" height="4.4" rx="1.2" />
            </svg>
            Home
          </span>
        </nav>
        <div className="hm-isl hm-isl--end">
          <button type="button" className="st-ib" aria-label="Help" title="Help" data-testid="home-help" onClick={onHelp}>
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="8" cy="8" r="6" />
              <path d="M6.3 6.4a1.8 1.8 0 1 1 2.6 1.6c-.6.3-.9.6-.9 1.2M8 11.4v.01" />
            </svg>
          </button>
          <button type="button" className="st-ib" aria-label="Settings" title="Settings" data-testid="home-settings" onClick={onSettings}>
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
              <circle cx="8" cy="8" r="2.2" />
              <path d="M8 2v1.8M8 12.2V14M2 8h1.8M12.2 8H14M3.8 3.8L5 5M11 11l1.2 1.2M3.8 12.2L5 11M11 5l1.2-1.2" />
            </svg>
          </button>
        </div>
      </header>
      <main>
        <div className="hm-top st-ground">
          <h1>Projects</h1>
          {empty ? null : (
            <>
              <label className="hm-search">
                <SearchIcon />
                <input
                  ref={search}
                  type="search"
                  value={typed}
                  placeholder="Find a design or page"
                  aria-label="Find a design or page"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setTyped(e.target.value)}
                />
                <kbd className="st-mono st-muted">{mac ? "⌘P" : "Ctrl P"}</kbd>
              </label>
              {ways}
            </>
          )}
        </div>
        {error ? (
          <div className="st-line hm-error st-ground">
            <p className="st-bad" role="alert">
              {error}
            </p>
            <button type="button" className="st-btn st-btn--sm" onClick={onRetry}>
              Try again
            </button>
          </div>
        ) : null}
        {onSignIn ? (
          <div className="hm-signin st-ground" data-testid="home-sign-in">
            <p>
              <b>Sign in to change your app by chatting.</b>{" "}
              <span className="st-muted">Use Claude Code or Codex on your own plan, or another AI with your own key. Looking at an app works without it.</span>
            </p>
            <button type="button" className="st-btn" onClick={onSignIn}>
              Sign in
            </button>
          </div>
        ) : null}
        {empty ? (
          <div className="hm-empty st-ground" data-testid="home-empty">
            <h2>No projects yet</h2>
            <p className="st-muted">Open the folder of an app you have on this computer, and it shows here with its designs.</p>
            <div className="st-line">{ways}</div>
          </div>
        ) : null}
        {searching && projects?.length && !shown.length ? (
          <p className="st-muted" role="status">
            No design or page is called “{typed.trim()}”.
          </p>
        ) : null}
        {shown.map(({ project: p, designs, original, pages: found }) => (
          <section key={p.path} aria-label={p.name} data-testid="home-project" aria-busy={deleting.includes(p.path) || closing.includes(p.path)}>
            <div className="hm-head">
              <h2>{p.name}</h2>
              <Path path={p.path} />
              {opening === p.path ? (
                <button type="button" className="st-btn st-btn--sm" onClick={onShowOpening}>
                  Opening…
                </button>
              ) : p.running ? (
                <>
                  <span className="st-pill">
                    <i className="st-dot" />
                    {closing.includes(p.path) ? "Closing…" : "Running"}
                  </span>
                  <button
                    type="button"
                    className="st-btn st-btn--ghost st-btn--sm"
                    aria-label={`Close ${p.name}`}
                    data-testid="home-close"
                    onClick={(e) => onClose(p, e.currentTarget)}
                  >
                    Close
                  </button>
                </>
              ) : null}
              <span className="grow" />
              {p.missing ? (
                <button type="button" className="st-btn st-btn--ghost st-btn--sm" onClick={() => onForget(p)}>
                  Remove from Home
                </button>
              ) : (
                <>
                  <button type="button" className="st-btn st-btn--ghost st-btn--sm" onClick={() => onOpenPage(p)}>
                    Open a page
                  </button>
                  <button
                    type="button"
                    className="st-btn st-btn--ghost st-btn--sm"
                    title="Calls, references, notes, pictures and videos your agent should know"
                    data-testid="home-context"
                    onClick={() => onContext(p)}
                  >
                    Context
                  </button>
                  {p.noDesigns ? null : (
                    <button type="button" className="st-btn st-btn--ghost st-btn--sm" onClick={() => onOpen(p, { design: null })}>
                      New design
                    </button>
                  )}
                  {opening === p.path ? null : (
                    <RowMenu
                      label={`More for ${p.name}`}
                      testId="home-project-more"
                      items={[
                        { id: "remove", label: "Remove from Home", run: () => onForget(p) },
                        { id: "trash", label: "Delete the folder…", danger: true, run: (opener) => onTrash(p, opener) },
                      ]}
                    />
                  )}
                </>
              )}
            </div>
            {p.missing ? <p className="st-muted">This folder was moved or deleted. If you moved it, open it from where it is now.</p> : null}
            {designs.length || original ? (
              <div className="hm-grid">
                {designs.map((d) => {
                  const line = designLine(d);
                  return (
                    <Card
                      key={d.slug}
                      testId="home-design"
                      name={d.name}
                      picture={d.picture === null ? null : pictureUrl(p.path, d.slug, d.picture)}
                      line={line.text}
                      tone={line.tone}
                      onOpen={() => onOpen(p, { design: d.slug })}
                      menu={[{ id: "delete", label: "Delete design", danger: true, run: (opener) => onDeleteDesign(p, d, opener) }]}
                    />
                  );
                })}
                {original ? (
                  <Card
                    testId="home-original"
                    name={p.direct ? "Main" : "Original app"}
                    picture={p.picture === null ? null : pictureUrl(p.path, ORIGINAL, p.picture)}
                    line={p.direct ? "The project itself" : p.branch ? `As it is on ${p.branch}` : "As it is in the folder"}
                    onOpen={() => onOpen(p, p.noDesigns ? {} : { design: ORIGINAL })}
                  />
                ) : null}
              </div>
            ) : null}
            {found.length ? (
              <ul className="hm-found" aria-label={`Pages in ${p.name}`}>
                {found.map((page) => (
                  <li key={page.path}>
                    <button type="button" className="hm-page" onClick={() => onOpen(p, { page: page.path })}>
                      <b>{page.label}</b>
                      <span className="st-mono st-muted">{page.path}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        ))}
      </main>
      <Toasts />
      <ConfirmDialog />
    </div>
  );
}
