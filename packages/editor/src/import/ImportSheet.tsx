/**
 * Import (master doc > Product features > Open anything, PF-Explore > The Figma on-ramp, C10; Decisions > Figma): a Medium
 * sheet with two ways in. An AI-built app (v0, Lovable, Bolt, Replit, Figma Make) becomes a real project through inspa
 * home. Figma comes in one way and never goes back: frames land as lo-fi explore drafts mapped to the repo's components
 * (unmapped layers are listed, never hidden), and variables land as token proposals you accept or skip one by one.
 * Without a Figma token it says "Connect Figma" and takes the token here. Classes are the kit's (@inspa/kit/import.css).
 */
import { useEffect, useState } from "react";
import "@inspa/kit/import.css";
import "@inspa/kit/runs.css";
import "@inspa/kit/sheets.css";
import { Sheet } from "../sheets/Sheet.js";
import { useCommands, type FigmaFileFrames, type FigmaImported, type TokenProposalRow } from "../stores.js";

const BUILDERS = [
  { id: "v0", name: "v0", how: "Publish the chat to GitHub (Git menu, Create repo)." },
  { id: "lovable", name: "Lovable", how: "Connect GitHub in Settings, then Sync the project to a repo." },
  { id: "bolt", name: "Bolt", how: "Export to GitHub from the project menu." },
  { id: "replit", name: "Replit", how: "Push the Repl to GitHub from the Git tab, or download it as a zip." },
  { id: "figma-make", name: "Figma Make", how: "Download the code, or publish it to a GitHub repo." },
] as const;

const why = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
const TICK = (
  <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <path d="M2.5 6.5l2.2 2.2L9.5 3.5" />
  </svg>
);
const VIA = {
  "code-connect": ["cc", "Code Connect"],
  component: ["name", "By name"],
  "component-set": ["name", "By name"],
  "layer-name": ["name", "By name"],
} as const;

type Tab = "builder" | "figma";

export function ImportSheet({ onClose, closing }: { onClose: () => void; closing: boolean }) {
  const c = useCommands();
  const [tab, setTab] = useState<Tab>("figma");
  const [builder, setBuilder] = useState<string | null>(null);
  const [where, setWhere] = useState("");
  const [connected, setConnected] = useState<boolean | null>(null);
  const [token, setToken] = useState("");
  const [link, setLink] = useState("");
  const [file, setFile] = useState<FigmaFileFrames | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<null | "connect" | "frames" | "import" | "tokens">(null);
  const [error, setError] = useState<string | null>(null);
  const [imported, setImported] = useState<FigmaImported[]>([]);
  const [props, setProps] = useState<TokenProposalRow[] | null>(null);
  const [handled, setHandled] = useState<Record<string, "accepted" | "skipped">>({});

  useEffect(() => {
    if (!c.figmaStatus) return setConnected(false);
    void c.figmaStatus().then(
      (r) => setConnected(r.connected),
      () => setConnected(false),
    );
  }, []);

  const run = async (what: NonNullable<typeof busy>, f: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(why(e, "That didn't work. Try again."));
    } finally {
      setBusy(null);
    }
  };
  const connect = () =>
    run("connect", async () => {
      await c.figmaConnect?.(token.trim());
      setToken("");
      setConnected(true);
    });
  const look = () =>
    run("frames", async () => {
      setImported([]);
      setProps(null);
      const f = await c.figmaFrames!(link.trim());
      setFile(f);
      setPicked(new Set(f.frames.length === 1 ? [f.frames[0]!.id] : []));
    });
  const bring = () =>
    run("import", async () => {
      const done = await c.figmaImportFrames!(file!.fileKey, [...picked]);
      setImported(done);
      setPicked(new Set());
    });
  const variables = () =>
    run("tokens", async () => {
      setProps(await c.figmaTokens!(link.trim()));
      setHandled({});
    });
  const accept = (names: string[]) =>
    run("tokens", async () => {
      await c.figmaAcceptTokens!(link.trim(), names);
      setHandled((h) => ({ ...h, ...Object.fromEntries(names.map((n) => [n, "accepted" as const])) }));
    });

  const open = (props ?? []).filter((p) => p.status !== "same" && !handled[p.name]);
  const fresh = open.filter((p) => p.status === "new");
  const pages = file ? [...new Set(file.frames.map((f) => f.page))] : [];
  const linkOk = /^https?:\/\/(www\.)?figma\.com\//i.test(link.trim());

  return (
    <Sheet
      size="md"
      title="Import"
      subtitle="Bring work in. Nothing goes back out"
      onClose={onClose}
      closing={closing}
      testId="import-sheet"
      footer={
        tab === "figma" && file && picked.size > 0 ? (
          <button type="button" className="v-sb p" disabled={busy !== null} onClick={() => void bring()} data-testid="import-bring">
            {busy === "import" ? "Bringing in…" : `Bring in ${picked.size} ${picked.size === 1 ? "frame" : "frames"}`}
          </button>
        ) : undefined
      }
    >
      <div className="v-imp" data-testid="import-body">
        <div className="ed-home-modes" role="tablist" aria-label="Import from">
          {(["figma", "builder"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              aria-pressed={tab === t}
              className="ed-home-chip ed-press"
              onClick={() => setTab(t)}
              data-testid={`import-tab-${t}`}
            >
              {t === "figma" ? "From Figma" : "An AI-built app"}
            </button>
          ))}
        </div>

        {tab === "builder" ? (
          <>
            <div className="ed-home-start">
              {BUILDERS.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className="ed-home-card ed-press"
                  aria-pressed={builder === b.id}
                  onClick={() => setBuilder(b.id)}
                  data-testid={`import-builder-${b.id}`}
                >
                  <b>{b.name}</b>
                  <span className="ed-home-card-d">{b.how}</span>
                </button>
              ))}
            </div>
            {builder ? (
              <div className="v-imp-hint v-card" data-testid="import-builder-steps">
                <p>
                  <b>{BUILDERS.find((b) => b.id === builder)!.name}</b> exports to a GitHub repo. Paste its address and inspa downloads it, installs it, finds
                  the app and opens it as a real project. Or give the folder or .zip if it is already on this computer.
                </p>
                <form
                  className="ed-home-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!where.trim() || !c.importProject) return;
                    setBusy("import");
                    setError(null);
                    c.importProject({ builder, location: where.trim() })
                      .catch((err) => setError(why(err, "That couldn't be brought in")))
                      .finally(() => setBusy(null));
                  }}
                >
                  <input
                    aria-label="Repository address or folder"
                    placeholder="https://github.com/you/your-app, or a folder or .zip on this computer"
                    value={where}
                    onChange={(e) => setWhere(e.target.value)}
                    data-testid="import-where"
                  />
                  <button type="submit" className="v-sb p" disabled={!where.trim() || !c.importProject || busy !== null} data-testid="import-bring-project">
                    {busy === "import" ? "Bringing it in…" : "Bring it in"}
                  </button>
                </form>
                {busy === "import" ? <p className="v-imp-never">Downloading, installing and starting it. This can take a few minutes.</p> : null}
                {error ? (
                  <p className="v-imp-err" role="alert" data-testid="import-project-error">
                    <span className="m">{error}</span>
                  </p>
                ) : null}
              </div>
            ) : null}
          </>
        ) : connected === false ? (
          <div className="v-imp-hint v-card" data-testid="import-connect">
            <p>
              <b>Connect Figma in Settings › Connections.</b> Paste a personal access token (Figma › Settings › Security). It stays on this computer and is only
              used to read.
            </p>
            <form
              className="ed-home-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (token.trim()) void connect();
              }}
            >
              <input
                type="password"
                autoComplete="off"
                aria-label="Figma token"
                placeholder="Figma personal access token"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                data-testid="import-token"
              />
              <button type="submit" className="v-sb p" disabled={!c.figmaConnect || !token.trim() || busy === "connect"}>
                Connect
              </button>
            </form>
          </div>
        ) : (
          <>
            <form
              className="ed-home-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (linkOk && c.figmaFrames) void look();
              }}
            >
              <label className="v-imp-link" style={{ flex: 1 }}>
                <input
                  type="url"
                  aria-label="Figma link"
                  placeholder="Paste a Figma frame or file link"
                  value={link}
                  onChange={(e) => setLink(e.target.value)}
                  data-testid="import-link"
                />
              </label>
              <button type="submit" className="v-sb" disabled={!linkOk || busy !== null || !c.figmaFrames} data-testid="import-look">
                Look
              </button>
              <button
                type="button"
                className="v-sb"
                disabled={!linkOk || busy !== null || !c.figmaTokens}
                onClick={() => void variables()}
                data-testid="import-variables"
              >
                Bring in variables
              </button>
            </form>

            {busy === "frames" || busy === "tokens" ? (
              <div className="v-imp-grid" aria-busy="true">
                {[0, 1, 2].map((i) => (
                  <span key={i} className="v-imp-thumb v-imp-thumb--skel" style={{ ["--i" as string]: i }}>
                    <span className="v-thumb k-skel" />
                    <span className="n k-skel" />
                  </span>
                ))}
              </div>
            ) : null}

            {error ? (
              <div className="v-imp-err" role="alert" data-testid="import-error">
                <span className="m">{error}</span>
                <button type="button" className="v-sb" onClick={() => void (props ? variables() : look())}>
                  Retry
                </button>
              </div>
            ) : null}

            {file && !imported.length && busy !== "frames" ? (
              file.frames.length === 0 ? (
                <p className="v-imp-empty">That file has no frames to bring in.</p>
              ) : (
                pages.map((page) => (
                  <section key={page}>
                    <div className="v-imp-sec">
                      {page}
                      <span className="c">
                        {file.frames.filter((f) => f.page === page && picked.has(f.id)).length} of {file.frames.filter((f) => f.page === page).length}
                      </span>
                    </div>
                    <div className="v-imp-grid">
                      {file.frames
                        .filter((f) => f.page === page)
                        .map((f, i) => (
                          <button
                            key={f.id}
                            type="button"
                            role="checkbox"
                            aria-checked={picked.has(f.id)}
                            className="v-imp-thumb"
                            style={{ ["--i" as string]: i }}
                            onClick={() => setPicked((p) => (p.has(f.id) ? new Set([...p].filter((x) => x !== f.id)) : new Set(p).add(f.id)))}
                            data-testid={`import-frame-${f.id}`}
                          >
                            <span className="v-thumb">{f.thumb ? <img src={f.thumb} alt="" /> : null}</span>
                            <span className="n">{f.name}</span>
                            <span className="tick" aria-hidden="true">
                              {TICK}
                            </span>
                          </button>
                        ))}
                    </div>
                  </section>
                ))
              )
            ) : null}

            {imported.map((r) => (
              <section key={r.draft} data-testid="import-report">
                <div className="v-imp-sum">
                  <b>{r.name}</b> is an explore draft now.
                  <span className="n">{Math.round(r.score * 100)}% on your components</span>
                  <span className="n">
                    {r.mapped.length} mapped, {r.unmapped.length} plain markup
                  </span>
                </div>
                <div className="v-imp-map">
                  {r.mapped.map((m, i) => (
                    <div key={`m${i}`} className="v-imp-map-row" style={{ ["--i" as string]: i }}>
                      <span className="l">{m.name}</span>
                      <span className="ar" aria-hidden="true">
                        →
                      </span>
                      <span className="v-imp-comp">◇ {m.component}</span>
                      <span className={`v-imp-chip v-imp-chip--${VIA[m.via][0]}`}>{VIA[m.via][1]}</span>
                    </div>
                  ))}
                  {r.unmapped.map((m, i) => (
                    <div key={`u${i}`} className="v-imp-map-row v-imp-map-row--unmapped" style={{ ["--i" as string]: r.mapped.length + i }}>
                      <span className="l">{m.name}</span>
                      <span className="ar" aria-hidden="true">
                        →
                      </span>
                      <span className="v-imp-comp">plain markup</span>
                      <span className="v-imp-chip v-imp-chip--unmapped">Unmapped</span>
                    </div>
                  ))}
                </div>
              </section>
            ))}

            {props ? (
              props.every((p) => p.status === "same") || (!open.length && Object.keys(handled).length === 0) ? (
                <p className="v-imp-empty">Every variable in that file is already a token.</p>
              ) : (
                <div className="v-tokprop" data-testid="import-tokens">
                  <div className="v-tokprop-h">
                    Token proposals <span className="c">{open.length} left</span>
                    {fresh.length ? (
                      <button
                        type="button"
                        className="v-sb"
                        disabled={busy !== null}
                        onClick={() => void accept(fresh.map((p) => p.name))}
                        data-testid="import-accept-new"
                      >
                        Accept all new
                      </button>
                    ) : null}
                  </div>
                  {props
                    .filter((p) => p.status !== "same")
                    .map((p, i) => {
                      const h = handled[p.name];
                      const color = /^(#|rgb|hsl)/i.test(p.value);
                      return (
                        <div
                          key={p.name}
                          className={`v-tokprop-row${h ? ` v-tokprop-row--done${h === "skipped" ? " v-tokprop-row--skip" : ""}` : ""}`}
                          style={{ ["--i" as string]: i }}
                        >
                          <span
                            className={`v-tokprop-sw ${color ? "v-tokprop-sw--color" : "v-tokprop-sw--space"}`}
                            style={color ? { ["--v-sw" as string]: p.value } : undefined}
                          />
                          <span className="fn">{p.figma}</span>
                          <span className="tk">{p.name}</span>
                          <span className="v">
                            {p.current ? (
                              <>
                                <span className="old">{p.current}</span>
                                <span className="to">→</span>
                              </>
                            ) : null}
                            {p.value}
                          </span>
                          <span className={`v-imp-chip v-imp-chip--${p.status}`} title={p.reason}>
                            {p.status === "new" ? "New" : p.status === "changed" ? "Changed" : "Conflict"}
                          </span>
                          <span className="a">
                            {p.status !== "conflict" ? (
                              <button
                                type="button"
                                className="v-sb"
                                disabled={busy !== null}
                                onClick={() => void accept([p.name])}
                                data-testid={`import-accept-${p.name}`}
                              >
                                Accept
                              </button>
                            ) : null}
                            <button type="button" className="v-sb" onClick={() => setHandled((x) => ({ ...x, [p.name]: "skipped" }))}>
                              Skip
                            </button>
                          </span>
                          <span className="done">
                            {TICK}
                            <span className="tk">{p.name}</span> {h === "skipped" ? "skipped" : "accepted"}
                          </span>
                        </div>
                      );
                    })}
                  {!open.length ? <p className="v-tokprop-ok">{TICK} All handled</p> : null}
                </div>
              )
            ) : null}
            <p className="v-imp-never">inspa never writes back to Figma.</p>
          </>
        )}
      </div>
    </Sheet>
  );
}
