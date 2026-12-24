/**
 * Find a skill: what people use most on skills.sh, or any skill on GitHub by its link. Its instructions are shown before
 * it is added, and adding copies that version into the project.
 */
import { useEffect, useRef, useState } from "react";
import { PanelSearch } from "../panels/PanelParts.js";
import { PickDialog } from "../system/PickDialog.js";
import type { ExtrasApi, FoundSkill, Skill, SkillLook } from "./extrasApi.js";
import "./extras.css";

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
const keyOf = (s: FoundSkill) => `${s.from}/${s.path ?? s.name}`;
const count = new Intl.NumberFormat("en", { notation: "compact" });

export function AddSkill({ api, have, onClose, onAdded }: { api: ExtrasApi; have: readonly Skill[]; onClose: () => void; onAdded: () => void }) {
  const [query, setQuery] = useState("");
  const [list, setList] = useState<FoundSkill[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [picked, setPicked] = useState<FoundSkill | null>(null);
  const [look, setLook] = useState<SkillLook | null>(null);
  const [lookFailed, setLookFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; err?: boolean } | null>(null);
  const first = useRef(true);

  useEffect(() => {
    const abort = new AbortController();
    const wait = setTimeout(
      () => {
        first.current = false;
        setList(null);
        setFailed(null);
        api.findSkills(query, abort.signal).then(
          (found) => {
            setList(found);
            // A link to one skill is that skill.
            if (found.length === 1) setPicked(found[0]!);
          },
          (e: unknown) => abort.signal.aborted || (setList([]), setFailed(said(e))),
        );
      },
      first.current ? 0 : 350,
    );
    return () => {
      clearTimeout(wait);
      abort.abort();
    };
  }, [api, query]);

  useEffect(() => {
    if (!picked) return;
    const abort = new AbortController();
    setLook(null);
    setLookFailed(null);
    setNote(null);
    api.lookAtSkill(picked, abort.signal).then(setLook, (e: unknown) => abort.signal.aborted || setLookFailed(said(e)));
    return () => abort.abort();
  }, [api, picked]);

  const has = (name: string) => have.some((s) => s.name === name);
  const added = !!look && has(look.name);
  const add = () => {
    setBusy(true);
    setNote(null);
    api
      .addSkill(picked!, look!)
      .then(
        (r) => {
          setNote({ text: `${r.message}. You can undo this in History.` });
          onAdded();
        },
        (e: unknown) => setNote({ text: said(e), err: true }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <PickDialog
      title="Find a skill"
      line="Search skills.sh, or paste a link from GitHub."
      busy={busy}
      onClose={onClose}
      testId="skill-add-dialog"
      list={
        <>
          <PanelSearch value={query} onChange={setQuery} label="Search or paste a link" testid="skill-search" />
          <div className="ed-add-rows ed-x-rows" aria-busy={!list}>
            {list?.map((s) => (
              <button key={keyOf(s)} type="button" aria-pressed={!!picked && keyOf(picked) === keyOf(s)} disabled={busy} onClick={() => setPicked(s)}>
                <b>{s.name}</b>
                <small>{s.from}</small>
                {has(s.name) ? (
                  <em>Added</em>
                ) : s.installs ? (
                  <span title={`Added ${s.installs.toLocaleString()} times`}>{count.format(s.installs)}</span>
                ) : null}
              </button>
            ))}
            {!list && <p role="status">Searching…</p>}
            {failed ? (
              <p className="ed-lib-err" role="alert">
                {failed}
              </p>
            ) : (
              list?.length === 0 && <p>Nothing found for "{query.trim()}".</p>
            )}
          </div>
        </>
      }
    >
      {!picked ? (
        <p>A skill is a page of instructions your agent follows, like how to pick colors or how a form should behave. Pick one to read it.</p>
      ) : (
        <>
          <h3>{look?.name ?? picked.name}</h3>
          <p>{look?.description ?? (lookFailed ? "" : "Reading it…")}</p>
          {lookFailed && (
            <p className="ed-add-no" role="alert">
              {lookFailed}
            </p>
          )}
          {look && (
            <>
              <h4>What it tells your agent</h4>
              <pre className="ed-x-text" tabIndex={0}>
                {look.text}
              </pre>
              <p>
                {look.files > 0 && `It comes with ${look.files} more ${look.files === 1 ? "file" : "files"}. `}
                Anyone can publish a skill, so read it first. It is copied into your project's .claude/skills folder, and can't give the chat any new powers.
              </p>
            </>
          )}
          <a href={`https://github.com/${picked.from}`} target="_blank" rel="noreferrer">
            {picked.from} on GitHub
          </a>
        </>
      )}
      <footer>
        {note && (
          <p role={note.err ? "alert" : "status"} className={note.err ? "ed-lib-err" : undefined}>
            {note.text}
          </p>
        )}
        <button type="button" className="ed-lib-btn" onClick={onClose} disabled={busy}>
          {added ? "Done" : "Cancel"}
        </button>
        {look && !added && (
          <button type="button" className="ed-lib-btn ed-lib-btn--ink" disabled={busy} onClick={add} data-testid="skill-add">
            {busy ? "Adding…" : "Add skill"}
          </button>
        )}
      </footer>
    </PickDialog>
  );
}
