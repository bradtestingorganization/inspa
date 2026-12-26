/** A project's context, from Home: what every design's agent reads. The editor has the same in its left panel. */
import { type ContextItem, ContextPiece, ContextView, Dialog, useContextOf } from "@inspa/editor/settings";
import { useMemo, useState } from "react";
import { contextCommands } from "../editor2/contextHost.js";
import type { HomeProject } from "./projects.js";

export function ProjectContext({ project, onClose }: { project: HomeProject; onClose: () => void }) {
  const cmd = useMemo(() => contextCommands({ folder: project.path }), [project.path]);
  const list = useContextOf(cmd);
  const [shown, setShown] = useState<{ item: ContextItem; edit: boolean } | null>(null);
  const [said, setSaid] = useState("");
  const back = () => setShown(null);
  return (
    <Dialog
      label={`Context for ${project.name}`}
      top={90}
      width={640}
      testId="project-context"
      onClose={() => (shown?.edit ? setShown({ ...shown, edit: false }) : shown ? back() : onClose())}
    >
      {shown ? (
        <ContextPiece
          key={shown.item.name}
          cmd={cmd}
          item={shown.item}
          editing={shown.edit}
          onEdit={(edit) => setShown({ ...shown, edit })}
          onSaved={(item) => {
            setSaid(`Saved ${item.title}`);
            back();
          }}
          onClose={back}
          close="Back"
        />
      ) : (
        <>
          <div>
            <h2>Context for {project.name}</h2>
            <p className="st-muted">What your agent should know in every design of it: calls, references, notes, pictures and videos.</p>
          </div>
          <ContextView cmd={cmd} list={list} tell={setSaid} onOpen={(item, edit) => setShown({ item, edit })} />
          <div className="st-line hm-foot">
            <p className="st-muted st-small grow" role="status">
              {said}
            </p>
            <button type="button" className="st-btn st-btn--primary" onClick={onClose}>
              Done
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
