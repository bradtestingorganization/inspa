/** Context in the left panel: what the agent should know while it builds, of this design and of the whole project. */
import { useState } from "react";
import { PanelHeader } from "../panels/PanelHeader.js";
import { Dialog } from "../settings/Dialog.js";
import { useCommands, useSession } from "../stores.js";
import { toast } from "../surfaces/toasts.js";
import type { ContextCommands, ContextItem } from "./context.js";
import { ContextPiece, ContextView } from "./ContextView.js";
import { mentionContext, useContextList } from "./editorContext.js";

export function ContextPanel() {
  const { context } = useCommands();
  return context ? <Panel cmd={context} /> : null;
}

function Panel({ cmd }: { cmd: ContextCommands }) {
  const list = useContextList();
  const name = useSession((s) => s.designs?.designs.find((d) => d.slug === s.designs?.open)?.name);
  const [shown, setShown] = useState<{ item: ContextItem; edit: boolean } | null>(null);
  const close = () => setShown(null);
  const mention = (i: ContextItem) => {
    close();
    mentionContext(i);
  };
  return (
    <>
      <PanelHeader title="Context" {...(list.items.length ? { count: list.items.length } : {})} />
      <ContextView cmd={cmd} list={list} design={name} tell={toast} onMention={mention} onOpen={(item, edit) => setShown({ item, edit })} />
      {shown && (
        <Dialog
          label={shown.item.title}
          top={90}
          width={640}
          testId="context-dialog"
          onClose={() => (shown.edit ? setShown({ ...shown, edit: false }) : close())}
        >
          <ContextPiece
            key={shown.item.name}
            cmd={cmd}
            item={shown.item}
            editing={shown.edit}
            onEdit={(edit) => setShown({ ...shown, edit })}
            onSaved={(item) => {
              toast(`Saved ${item.title}`);
              close();
            }}
            onClose={close}
            close="Close"
          >
            <button type="button" className="st-btn" onClick={() => mention(shown.item)}>
              Mention in chat
            </button>
          </ContextPiece>
        </Dialog>
      )}
    </>
  );
}

/** In the message box: how much the next message can draw on. Nothing until something is saved. */
export function ContextChip({ onOpen }: { onOpen: () => void }) {
  const { items } = useContextList();
  if (!items.length) return null;
  return (
    <button
      type="button"
      className="v-chip2 cx-chip"
      data-testid="composer-context"
      title={`Your agent can read: ${items.map((i) => i.title).join(", ")}`}
      onClick={onOpen}
    >
      Context · {items.length}
    </button>
  );
}
