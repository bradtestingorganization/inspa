/**
 * "Pin this state" (#234): asks the screen's live frame for a recipe of what is open in it (./stateRecipe.ts),
 * then asks for a name, the screen's title and the open dialog's by default ("Invoices · New invoice"). The same
 * sheet renames a pinned state. Nothing is saved until Pin (or Rename): the canvas's `change` does that, undoable.
 */
import { useEffect, useRef, useState } from "react";
import { defaultPinnedName, pinnedName, type Screen } from "./canvasModel.js";
import { Button, Dialog, Field } from "./kit/index.js";
import { captureState, routeOf, type StateRecipe } from "./stateRecipe.js";

export type PinStateRequest =
  | { kind: "pin"; screen: Screen; frame: () => Window | null; route: string }
  | { kind: "rename"; screen: Screen; pinId: string; name: string };

export interface PinStateDialogProps {
  request: PinStateRequest;
  onPin: (screen: Screen, pin: { name: string; route: string; recipe: StateRecipe }) => void;
  onRename: (screen: Screen, pinId: string, name: string) => void;
  onClose: () => void;
}

type Captured = { status: "capturing" } | { status: "ready"; recipe: StateRecipe; route: string } | { status: "failed"; reason: string };

const actions = { display: "flex", justifyContent: "flex-end", gap: "var(--space-8)" } as const;

export function PinStateDialog({ request, onPin, onRename, onClose }: PinStateDialogProps) {
  const pin = request.kind === "pin";
  const [captured, setCaptured] = useState<Captured>(pin ? { status: "capturing" } : { status: "ready", recipe: null, route: "/" });
  const [name, setName] = useState(pin ? "" : request.name);
  const field = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (request.kind !== "pin") return;
    let live = true;
    const win = request.frame();
    if (!win) {
      setCaptured({ status: "failed", reason: "This screen isn't live yet: wait for it to load, then pin again." });
      return;
    }
    void captureState(win).then((r) => {
      if (!live) return;
      if (!r.ok) return setCaptured({ status: "failed", reason: r.reason });
      setCaptured({ status: "ready", recipe: r.recipe, route: routeOf(r.url) ?? request.route });
      setName(defaultPinnedName(request.screen, r.title));
    });
    return () => {
      live = false;
    };
  }, [request]);
  useEffect(() => {
    if (captured.status !== "ready") return;
    const el = field.current?.querySelector("input");
    el?.focus();
    el?.select();
  }, [captured.status]);

  const ok = captured.status === "ready" && !!pinnedName(name);
  const submit = () => {
    if (!ok) return;
    if (request.kind === "pin") onPin(request.screen, { name, route: captured.route, recipe: captured.recipe });
    else onRename(request.screen, request.pinId, name);
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={pin ? "Pin this state" : "Rename pinned state"}
      description={pin ? "Keeps what is open on this screen (a modal, a drawer, a wizard step) as a named frame beside it, live like the screen." : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      data-testid="pin-state"
    >
      {captured.status === "capturing" && (
        <p className="ip-kit-dialog-desc" data-testid="pin-state-capturing">
          Asking the app what is open…
        </p>
      )}
      {captured.status === "failed" && (
        <p className="ip-kit-field-error" role="alert" data-testid="pin-state-error">
          {captured.reason}
        </p>
      )}
      {captured.status === "ready" && (
        <div ref={field}>
          <Field label="Name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} data-testid="pin-state-name" />
        </div>
      )}
      <div style={actions}>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        {captured.status !== "failed" && (
          <Button type="submit" variant="primary" disabled={!ok} data-testid="pin-state-submit">
            {pin ? "Pin" : "Rename"}
          </Button>
        )}
      </div>
    </Dialog>
  );
}
