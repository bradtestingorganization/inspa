/**
 * Start from zero (Ink v8, ui-revamp §12.13): describe what you are making; the launcher writes a new React + Vite
 * project from its starter (`POST /api/launcher/new`), opens it like any folder, and the editor asks your agent for
 * the first screen from the description. The first screen is already a route in a real repo.
 *
 * **HTML/CSS** (the HTML/CSS workflow docs page) starts a project of plain pages, `styles/tokens.css` and `components/`
 * partials instead: no build step, no framework. Inspa serves it itself, and "Send to engineers" hands it off.
 */
import "./new-project.css";
import { useState, type FormEvent } from "react";
import { useLauncher } from "../../context.js";
import type { LauncherScreen } from "../index.js";

/** The starter kits (change list C2), as the launcher's POST /api/launcher/new takes them. */
const KITS = [
  { id: "kit", label: "Starter kit", title: "Tokens, a Button and a Card" },
  { id: "shell", label: "App shell", title: "The kit plus a side navigation, for a product with several screens" },
  { id: "blank", label: "Blank", title: "Just the tokens: your agent writes every component" },
  { id: "html", label: "HTML/CSS", title: "Plain HTML pages, tokens.css and partials: no build step, no framework" },
] as const;
type Kit = (typeof KITS)[number]["id"];

interface Made {
  path: string;
  name: string;
  prompt: string;
}

/** `?draft=blank` (the editor's Home: Blank draft): a new standalone project with an empty canvas, named, no prompt. */
export const isBlankDraft = (search: string): boolean => new URLSearchParams(search).get("draft") === "blank";

/** Where a draft lands when no folder is chosen. */
export const draftHome = (name: string): string => `~/Inspa/${name.trim().replace(/[\\/]+/g, "-") || "<name>"}`;

function NewProject() {
  const { api, open, opening, pickFolder } = useLauncher();
  // Where to save it: empty is the projects folder; the desktop app has a folder dialog, a browser a typed path.
  const [location, setLocation] = useState("");
  const [prompt, setPrompt] = useState("");
  const blankDraft = isBlankDraft(window.location.search);
  const [kit, setKit] = useState<Kit>(blankDraft ? "blank" : "kit");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = prompt.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      const made = await api.post<Made>("/api/launcher/new", {
        ...(blankDraft ? { name: text } : { prompt: text }),
        kit,
        ...(location.trim() ? { location: location.trim() } : {}),
      });
      open(made.path, { build: made.prompt });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="ipl-new" onSubmit={(e) => void submit(e)} data-testid="launcher-new">
      <div className="ipl-new-head">
        <h2 className="ipl-section-title">{blankDraft ? "New draft" : "Starting from zero?"}</h2>
        <p className="ipl-new-line">
          {blankDraft
            ? `A draft is a canvas not linked to a repo, saved in ${draftHome(prompt)} with a fresh session. Make it real later links it to your repository.`
            : kit === "html"
              ? "Describe it. inspa starts a folder of HTML pages, tokens.css and partials, with no build step, and your agent designs the first page. Send to engineers hands it to their repository."
              : "Describe it and pick a starter kit. inspa starts a React + Vite project from it, and your agent writes the first screen as a route in a new repo, so nothing gets rebuilt later."}
        </p>
      </div>
      <div className="ipl-new-composer">
        <textarea
          className="ipl-new-text"
          aria-label={blankDraft ? "Name this draft" : "Describe what you are making"}
          rows={blankDraft ? 1 : 2}
          placeholder={blankDraft ? "Untitled draft" : "A habit tracker for small teams, with a daily view and team streaks"}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void submit(e);
            }
          }}
          disabled={busy || opening !== null}
        />
        <div className="ipl-new-bar">
          <span className="ipl-new-hint">{kit === "html" ? "HTML + CSS ·" : "React + Vite ·"}</span>
          <span className="ip-seg ipl-new-kits" role="radiogroup" aria-label="Starter kit">
            {KITS.map((k) => (
              <button
                key={k.id}
                type="button"
                role="radio"
                aria-checked={kit === k.id}
                className="ip-toggle"
                title={k.title}
                onClick={() => setKit(k.id)}
                disabled={busy || opening !== null}
              >
                {k.label}
              </button>
            ))}
          </span>
          <button type="submit" className="ip-submit" disabled={!prompt.trim() || busy || opening !== null}>
            {busy ? "Starting…" : "Start"}
          </button>
        </div>
      </div>
      <div className="ipl-new-where">
        <label className="ip-t-label" htmlFor="ipl-new-where">
          Save in
        </label>
        <input
          id="ipl-new-where"
          className="ip-input ipl-new-path"
          autoComplete="off"
          spellCheck={false}
          value={location}
          placeholder={blankDraft ? `Default: ${draftHome(prompt)}` : "Default: your Inspa folder"}
          onChange={(e) => setLocation(e.target.value)}
          disabled={busy || opening !== null}
          data-testid="launcher-new-where"
        />
        {pickFolder && (
          <button type="button" className="ip-toggle" disabled={busy || opening !== null} onClick={() => void pickFolder().then((f) => f && setLocation(f))}>
            Browse…
          </button>
        )}
      </div>
      {error && (
        <p className="ipl-failure" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

export const screen: LauncherScreen = { id: "new-project", order: 30, Component: NewProject };
