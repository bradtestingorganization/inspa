/**
 * Send to engineers (the HTML/CSS workflow docs page): the top bar's hand-off for an HTML/CSS project. Shown only when the
 * server says the project is HTML/CSS (`GET /api/static/handoff`). The designer names the hand-off, adds notes, picks
 * the engineers' repository once (saved in the project) and how to tell them: an issue that links the design commit,
 * or a draft pull request from a fork that adds the package under `design/handoffs/`. Nothing is hosted: the package
 * is committed to git and GitHub is reached with the designer's own `gh`.
 */
import "./send-to-engineers.css";
import { useEffect, useState, type FormEvent } from "react";
import type { InspaApi, StaticHandoffInfo, StaticHandoffMode, StaticHandoffResult } from "../api.js";
import { Icon } from "../Icon.js";
import { Menu } from "./Menu.js";

export function SendToEngineers({ api }: { api: InspaApi }) {
  const [info, setInfo] = useState<StaticHandoffInfo | null>(null);
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [repo, setRepo] = useState("");
  const [mode, setMode] = useState<StaticHandoffMode>("issue");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<StaticHandoffResult | null>(null);
  useEffect(() => {
    let live = true;
    api.getStaticHandoff?.().then(
      (i) => {
        if (!live) return;
        setInfo(i);
        setRepo(i.engineersRepo ?? "");
        setMode(i.mode ?? "issue");
      },
      () => live && setInfo({ static: false }),
    );
    return () => {
      live = false;
    };
  }, [api]);
  if (!api.sendStaticHandoff || !info?.static) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    setError(null);
    setSent(null);
    try {
      setSent(await api.sendStaticHandoff!({ title: title.trim(), notes, mode, ...(repo.trim() ? { to: repo.trim() } : { noSend: true }) }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Menu
      label="Send to engineers"
      testId="send-to-engineers"
      align="end"
      triggerClass="ip-share-btn"
      plain
      value={
        <>
          <Icon name="share" />
          Send to engineers
        </>
      }
    >
      <form className="ip-share-pop ip-eng-send" onSubmit={(e) => void submit(e)} data-testid="send-pop">
        <p>Writes a hand-off (spec, screenshots, token changes, components) into this project, commits it, and tells your engineers on GitHub. Nothing is hosted.</p>
        <label className="ip-field">
          <span className="ip-field-label">Title</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New pricing page" aria-label="Hand-off title" />
        </label>
        <textarea className="ip-eng-notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What should the engineers know?" aria-label="Notes for the engineers" />
        <label className="ip-field ip-field--mono">
          <span className="ip-field-label">Repo</span>
          <input value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/name" aria-label="Engineers' repository" />
        </label>
        <span className="ip-seg" role="group" aria-label="How to tell them">
          <button type="button" aria-pressed={mode === "issue"} className="ip-toggle" onClick={() => setMode("issue")} title="An issue in their repository that links this design's commit">
            Issue
          </button>
          <button type="button" aria-pressed={mode === "draft-pr"} className="ip-toggle" onClick={() => setMode("draft-pr")} title="A draft pull request from your fork that adds the package under design/handoffs/">
            Draft PR
          </button>
        </span>
        <button type="submit" className="ip-submit" disabled={!title.trim() || busy}>
          {busy ? "Sending…" : repo.trim() ? "Send" : "Write the hand-off only"}
        </button>
        {error && (
          <p className="ip-share-error" role="alert">
            {error}
          </p>
        )}
        {sent && (
          <p className="ip-share-dim" role="status">
            Wrote <code>{sent.rel}</code>
            {sent.commit ? ` and committed it (${sent.commit.slice(0, 7)})` : ""}.{" "}
            {sent.url && (
              <a href={sent.url} target="_blank" rel="noreferrer">
                Open it on GitHub
              </a>
            )}
            {sent.screenshotsSkipped ? ` No screenshots: ${sent.screenshotsSkipped}.` : ""}
          </p>
        )}
      </form>
    </Menu>
  );
}
