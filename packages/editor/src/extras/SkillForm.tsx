/** A skill of the project, to read, change or remove; or a new one of the person's own. */
import { useEffect, useState } from "react";
import { CloseIcon, Dialog } from "../settings/Dialog.js";
import type { ExtrasApi, Skill } from "./extrasApi.js";
import "./extras.css";

export function SkillForm({ api, skill, onClose, onChanged }: { api: ExtrasApi; skill?: Skill; onClose: () => void; onChanged: (message: string) => void }) {
  const [text, setText] = useState<string | null>(skill ? null : "");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const fail = (e: unknown) => setFailed(e instanceof Error ? e.message : String(e));
  useEffect(() => {
    if (skill) api.skillText(skill.dir).then(setText, fail);
  }, [api, skill]);
  const work = (what: Promise<{ message: string }>) => {
    setBusy(true);
    setFailed(null);
    what
      .then((r) => {
        onChanged(`${r.message}. You can undo this in History.`);
        onClose();
      }, fail)
      .finally(() => setBusy(false));
  };
  return (
    <Dialog label={skill ? skill.name : "Write a skill"} top={92} width={620} onClose={() => !busy && onClose()} testId="skill-form">
      <div className="st-line">
        <h2 className="grow">{skill ? skill.name : "Write a skill"}</h2>
        <button type="button" className="st-ib" aria-label="Close" title="Close" onClick={onClose} disabled={busy}>
          <CloseIcon />
        </button>
      </div>
      <form
        className="st-groups"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          work(
            api.saveSkill({
              ...(skill ? { dir: skill.dir } : {}),
              name: String(f.get("name")),
              description: String(f.get("description")),
              text: String(f.get("text")),
            }),
          );
        }}
      >
        <label className="st-lab">
          Name
          <input className="st-in" name="name" required maxLength={80} defaultValue={skill?.name} placeholder="Our voice" autoComplete="off" />
        </label>
        <label className="st-lab">
          When to use it
          <input
            className="st-in"
            name="description"
            required
            defaultValue={skill?.description}
            placeholder="When you write or change words on a page"
            autoComplete="off"
          />
        </label>
        <label className="st-lab">
          What your agent should do
          <textarea
            key={text === null ? "reading" : "read"}
            className="st-in ed-x-area"
            name="text"
            required
            disabled={text === null}
            defaultValue={text ?? ""}
            placeholder={text === null ? "Reading it…" : "Write like a friendly neighbour. Short sentences. Never use the word “solution”."}
          />
        </label>
        {failed && (
          <p className="st-bad" role="alert">
            {failed}
          </p>
        )}
        <div className="st-line">
          <span className="grow st-muted st-small">
            {skill ? `In ${skill.dir}` : "Kept in your project's .claude/skills folder, so your team gets it too."}
          </span>
          {skill && (
            <button type="button" className="st-btn st-btn--ghost st-bad" disabled={busy} onClick={() => work(api.removeSkill(skill.dir))}>
              Remove
            </button>
          )}
          <button type="submit" className="st-btn st-btn--primary" disabled={busy || text === null}>
            {busy ? "Saving…" : skill ? "Save" : "Add skill"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
